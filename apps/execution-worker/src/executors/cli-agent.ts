// CLI Agent executor — runs a command in a workspace and reads the agent's answer off stdout.
// The contract with the command (WB_* variables, exit codes, output) is in apps/execution-worker/README.md.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  type ExecutionContext,
  type LoggerPort,
  type NodeExecutor,
  PermanentNodeExecutionError,
  resolveTemplate,
} from '@workflow-builder/execution-core';

import { withRunCancellation } from '../activities/run-cancellation';
import { type CommandResult, type RunCommandOptions, runCommand } from '../activities/run-command';
import type { CliAgentNode } from '../domain/ai-studio-nodes';

const DEFAULT_TIMEOUT_MINUTES = 30;
// Below the node type's activity profile (node-activity-profiles.ts), so the command is killed before Temporal gives up.
export const MAX_TIMEOUT_MINUTES = 55;
const MAX_ATTEMPTS = 10;
const FATAL_EXIT_CODE = 2;
const DETAIL_LINES = 25;

type CliAgentExecutorOptions = {
  // Workspaces resolve against it and may not leave it. Unset: a node must give an absolute path.
  agentsRoot?: string;
  // Program names a node may run. Unset: any program the worker can execute.
  allowedCommands?: string[];
  logger?: LoggerPort;
  // Told when an MCP Server node connected to the agent starts and stops being called.
  reportActivity?: (executionId: string, nodeId: string, status: 'running' | 'completed') => Promise<void>;
  run?: (argv: string[], options: RunCommandOptions) => Promise<CommandResult>;
};

type McpServer = { name: string; url: string };

/** Splits a command line into arguments. Quotes group, a backslash escapes; nothing else is interpreted. */
export function splitCommand(command: string): string[] {
  const tokens: string[] = [];
  let current = '';
  let quote: string | undefined;
  let hasToken = false;

  for (let index = 0; index < command.length; index++) {
    const character = command[index]!;
    if (quote !== undefined) {
      if (character === quote) quote = undefined;
      else current += character;
    } else if (character === '"' || character === "'") {
      quote = character;
      hasToken = true;
    } else if (character === '\\' && index + 1 < command.length) {
      current += command[++index];
      hasToken = true;
    } else if (/\s/.test(character)) {
      if (hasToken) tokens.push(current);
      current = '';
      hasToken = false;
    } else {
      current += character;
      hasToken = true;
    }
  }
  if (quote !== undefined) {
    throw new PermanentNodeExecutionError('cli_agent_command_malformed', `Unclosed ${quote} in: ${command}`);
  }
  if (hasToken) tokens.push(current);
  return tokens;
}

// `$WB_NAME` and `${WB_NAME}` only; any other `$` is the command's own business.
function expandVariables(token: string, variables: Record<string, string>): string {
  return token.replaceAll(/\$\{(WB_[A-Z_]+)\}|\$(WB_[A-Z_]+)/g, (match, braced?: string, bare?: string) => {
    const name = braced ?? bare ?? '';
    return Object.hasOwn(variables, name) ? variables[name]! : match;
  });
}

/** The same node of the same run always gets the same id, so a retry or a loop lands in the same conversation. */
export function sessionIdOf(executionId: string, nodeId: string): string {
  const hex = createHash('sha1').update(`${executionId}:${nodeId}`).digest('hex');
  // Shaped as a version 5 UUID: Claude Code refuses a session id that is not a UUID.
  const variant = ((Number.parseInt(hex[16]!, 16) & 0x3) | 0x8).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/** One server per line, `name=url`. */
export function parseMcpServers(text?: string): McpServer[] {
  const servers: McpServer[] = [];
  for (const line of (text ?? '').split('\n')) {
    const entry = line.trim();
    if (entry === '') continue;
    const separator = entry.indexOf('=');
    const name = entry.slice(0, Math.max(separator, 0)).trim();
    const url = entry.slice(separator + 1).trim();
    if (separator === -1 || name === '' || !URL.canParse(url)) {
      throw new PermanentNodeExecutionError(
        'cli_agent_mcp_malformed',
        `MCP servers: expected name=url, got "${entry}"`,
      );
    }
    servers.push({ name, url });
  }
  return servers;
}

function jsonObject(text: string): Record<string, unknown> | undefined {
  if (!text.startsWith('{')) return undefined;
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === 'object' && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

type AgentOutput = { response: string; fields: Record<string, unknown>; isError: boolean };

/** A JSON object, alone or as the last line of a stream, is the output; anything else is the response as text. */
export function readAgentOutput(stdout: string): AgentOutput {
  const text = stdout.trim();
  const fields = jsonObject(text) ?? jsonObject(text.slice(text.lastIndexOf('\n') + 1).trim());
  if (!fields) {
    return { response: text, fields: {}, isError: false };
  }
  // `result` is where `claude -p --output-format json` puts its answer, `answer` where pzu-agent's commands do.
  const response = [fields['response'], fields['result'], fields['answer']].find((value) => typeof value === 'string');
  return { response: response ?? text, fields, isError: fields['is_error'] === true };
}

function tail(text: string): string {
  return text.trim().split('\n').slice(-DETAIL_LINES).join('\n');
}

function boundedInteger(raw: unknown, fallback: number, max: number): number {
  const value = Number.parseInt(String(raw ?? ''), 10);
  return Number.isFinite(value) && value >= 1 ? Math.min(value, max) : fallback;
}

function workspaceOf(workspace: string | undefined, agentsRoot: string | undefined): string {
  const given = workspace?.trim() ?? '';
  if (agentsRoot === undefined) {
    if (!path.isAbsolute(given)) {
      throw new PermanentNodeExecutionError(
        'cli_agent_root_not_configured',
        'The workspace is a relative path and AGENTS_ROOT is not set on the worker (see apps/execution-worker/.env.example)',
      );
    }
    return given;
  }
  const root = path.resolve(agentsRoot);
  const resolved = path.resolve(root, given);
  if (resolved !== root && !resolved.startsWith(root + path.sep)) {
    throw new PermanentNodeExecutionError(
      'cli_agent_workspace_outside_root',
      `Workspace ${given} is outside AGENTS_ROOT`,
    );
  }
  return resolved;
}

function writeMcpConfig(sessionId: string, servers: McpServer[]): string {
  const directory = path.join(os.tmpdir(), 'wb-cli-agent');
  mkdirSync(directory, { recursive: true });
  const file = path.join(directory, `${sessionId}.mcp.json`);
  const mcpServers = Object.fromEntries(servers.map(({ name, url }) => [name, { type: 'http', url }]));
  writeFileSync(file, JSON.stringify({ mcpServers }, null, 2));
  return file;
}

type Harness = { cwd: string; command: string; resumeCommand: string };

// How each harness is started without a terminal. A folder is a harness's when it holds that harness's config.
const HARNESSES: { name: string; marker: string; command: string; resumeCommand: string }[] = [
  {
    name: 'claude',
    marker: '.claude',
    // A stream, so its tool calls can be followed while it runs; the last line is the same result object.
    command: 'claude -p --output-format stream-json --verbose --session-id $WB_SESSION_ID',
    resumeCommand: 'claude -p --output-format stream-json --verbose --resume $WB_SESSION_ID',
  },
];

/** The harness an agent was built for: the workspace itself, or its one folder named after a harness. */
export function harnessOf(workspace: string, options: { model: boolean; mcp: boolean }): Harness {
  for (const { name, marker, command, resumeCommand } of HARNESSES) {
    const cwd = [workspace, path.join(workspace, name)].find((folder) => existsSync(path.join(folder, marker)));
    if (cwd === undefined) continue;
    // Strict: only the agent's own servers and the node's, never those of a folder above the workspace.
    const extras = [
      '--strict-mcp-config',
      ...(existsSync(path.join(cwd, '.mcp.json')) ? ['--mcp-config .mcp.json'] : []),
      ...(options.mcp ? ['--mcp-config $WB_MCP_CONFIG'] : []),
      // Without a model the agent's own default applies.
      ...(options.model ? ['--model $WB_MODEL'] : []),
    ]
      .map((extra) => ` ${extra}`)
      .join('');
    return { cwd, command: command + extras, resumeCommand: resumeCommand + extras };
  }
  throw new PermanentNodeExecutionError(
    'cli_agent_harness_unknown',
    `No built agent in ${workspace}: expected ${HARNESSES.map(({ marker }) => marker).join(' or ')}. Build the agent, or give the node a command.`,
  );
}

type StreamBlock = { type?: unknown; id?: unknown; name?: unknown; tool_use_id?: unknown };

// Claude Code names an MCP tool `mcp__<server>__<tool>`, the server's name with anything unusual as `_`.
function serverOfTool(tool: unknown): string | undefined {
  return typeof tool === 'string' && tool.startsWith('mcp__') ? tool.split('__')[1] : undefined;
}

/**
 * Follows a Claude Code stream and says when each MCP server starts and stops being called.
 * A command that prints anything else is simply never heard from.
 */
export function createMcpCallTracker(onChange: (server: string, status: 'running' | 'completed') => void) {
  const serverOfCall = new Map<string, string>();
  const inFlight = new Map<string, number>();
  const calls: Record<string, number> = {};
  let pending = '';

  const finish = (server: string) => {
    const left = (inFlight.get(server) ?? 0) - 1;
    inFlight.set(server, left);
    if (left === 0) onChange(server, 'completed');
  };

  const readLine = (line: string) => {
    const event = jsonObject(line.trim()) as { type?: unknown; message?: { content?: unknown } } | undefined;
    const blocks = event?.message?.content;
    if (!Array.isArray(blocks)) return;
    for (const block of blocks as StreamBlock[]) {
      if (event?.type === 'assistant' && block?.type === 'tool_use' && typeof block.id === 'string') {
        const server = serverOfTool(block.name);
        if (server === undefined) continue;
        serverOfCall.set(block.id, server);
        calls[server] = (calls[server] ?? 0) + 1;
        inFlight.set(server, (inFlight.get(server) ?? 0) + 1);
        if (inFlight.get(server) === 1) onChange(server, 'running');
      } else if (event?.type === 'user' && block?.type === 'tool_result' && typeof block.tool_use_id === 'string') {
        const server = serverOfCall.get(block.tool_use_id);
        if (server === undefined) continue;
        serverOfCall.delete(block.tool_use_id);
        finish(server);
      }
    }
  };

  return {
    calls,
    onStdout(chunk: string) {
      const lines = (pending + chunk).split('\n');
      pending = lines.pop() ?? '';
      for (const line of lines) readLine(line);
    },
    // A command that stopped mid-call never prints the result.
    settle() {
      for (const server of serverOfCall.values()) finish(server);
      serverOfCall.clear();
    },
  };
}

function rejection(detail: string): string {
  return `The check did not pass:\n\n${detail}\n\nFix it and answer again.`;
}

export function createCliAgentExecutor(options: CliAgentExecutorOptions = {}): NodeExecutor<CliAgentNode> {
  const { agentsRoot, allowedCommands, logger, reportActivity, run = runCommand } = options;

  const argumentsOf = (command: string, variables: Record<string, string>): string[] => {
    const argv = splitCommand(command).map((token) => expandVariables(token, variables));
    const program = argv[0];
    if (program !== undefined && allowedCommands !== undefined && !allowedCommands.includes(path.basename(program))) {
      throw new PermanentNodeExecutionError(
        'cli_agent_command_not_allowed',
        `${path.basename(program)} is not in CLI_AGENT_COMMANDS on the worker`,
      );
    }
    return argv;
  };

  return async (node, context: ExecutionContext) => {
    const { config } = node;
    const prompt = resolveTemplate(config.prompt ?? '', context);
    if (prompt.trim() === '') {
      throw new PermanentNodeExecutionError('cli_agent_prompt_empty', 'The node has no prompt for its agent');
    }

    const workspace = workspaceOf(config.workspace, agentsRoot);
    const model = config.model?.trim() ?? '';
    const mcpNodes = config.mcpNodes ?? [];
    const mcpServers = [
      ...parseMcpServers(config.mcpServers),
      ...parseMcpServers(mcpNodes.map(({ name, url }) => `${name}=${url}`).join('\n')),
    ];
    const ownCommand = config.command?.trim() ?? '';
    // A node with its own command runs it as written; one without runs what the agent was built for.
    const harness =
      ownCommand === ''
        ? harnessOf(workspace, { model: model !== '', mcp: mcpServers.length > 0 })
        : { cwd: workspace, command: ownCommand, resumeCommand: ownCommand };
    const { cwd, command } = harness;
    const sessionId = sessionIdOf(context.executionId, node.id);
    const resumeCommand = config.resumeCommand?.trim() || harness.resumeCommand;
    const checkCommand = config.checkCommand?.trim() ?? '';
    const maxAttempts = checkCommand === '' ? 1 : boundedInteger(config.maxAttempts, 1, MAX_ATTEMPTS);
    const timeoutMs = boundedInteger(config.timeoutMinutes, DEFAULT_TIMEOUT_MINUTES, MAX_TIMEOUT_MINUTES) * 60_000;
    const promptAsArgument = config.promptVia === 'argument';

    const variables: Record<string, string> = {
      WB_SESSION_ID: sessionId,
      WB_ATTEMPT: '1',
      WB_MODEL: model,
      WB_MCP_CONFIG: writeMcpConfig(sessionId, mcpServers),
      WB_EXECUTION_ID: context.executionId,
      WB_NODE_ID: node.id,
      WB_WORKSPACE: cwd,
    };

    const startedAt = Date.now();
    const environment = (): NodeJS.ProcessEnv => {
      const result: NodeJS.ProcessEnv = { ...process.env, ...variables };
      // Set when the worker itself was started from a Claude Code session; the CLI then refuses to start.
      delete result['CLAUDECODE'];
      delete result['CLAUDE_CODE_ENTRYPOINT'];
      return result;
    };
    // One budget for the whole node, however many attempts it takes.
    const remainingMs = () => Math.max(timeoutMs - (Date.now() - startedAt), 1000);

    logger?.info('cli agent started', { executionId: context.executionId, nodeId: node.id, sessionId });

    const nodesOfServer = new Map(
      mcpNodes.map(({ name, nodeId, behind = [] }) => [name.replaceAll(/[^\w-]/g, '_'), [nodeId, ...behind]]),
    );
    const tracker = createMcpCallTracker((server, status) => {
      if (reportActivity === undefined) return;
      for (const serverNodeId of nodesOfServer.get(server) ?? []) {
        // What the editor shows while the agent works, nothing the run depends on.
        reportActivity(context.executionId, serverNodeId, status).catch((error: unknown) => {
          logger?.warn('cli agent activity not reported', { nodeId: node.id, error: String(error) });
        });
      }
    });

    return withRunCancellation(async (signal) => {
      let carried = prompt;

      for (let attempt = 1; ; attempt++) {
        variables['WB_ATTEMPT'] = String(attempt);
        const argv = argumentsOf(attempt === 1 ? command : resumeCommand, variables);
        const agentRun = await run(promptAsArgument ? [...argv, carried] : argv, {
          cwd,
          env: environment(),
          stdin: promptAsArgument ? undefined : carried,
          timeoutMs: remainingMs(),
          signal,
          onStdout: tracker.onStdout,
        }).finally(tracker.settle);
        if (agentRun.exitCode >= FATAL_EXIT_CODE) {
          throw new PermanentNodeExecutionError(
            'cli_agent_failed',
            `The command exited with ${agentRun.exitCode}: ${tail(agentRun.stderr || agentRun.stdout)}`,
          );
        }

        const agent = readAgentOutput(agentRun.stdout);
        let passed = agentRun.exitCode === 0 && !agent.isError;
        let check: string | undefined;

        if (passed && checkCommand !== '') {
          const checkRun = await run([...argumentsOf(checkCommand, variables), agent.response], {
            cwd,
            env: environment(),
            timeoutMs: remainingMs(),
            signal,
          });
          check = tail(checkRun.stdout || checkRun.stderr);
          if (checkRun.exitCode >= FATAL_EXIT_CODE) {
            throw new PermanentNodeExecutionError(
              'cli_agent_check_failed',
              `The check exited with ${checkRun.exitCode}: ${check}`,
            );
          }
          passed = checkRun.exitCode === 0;
        }

        if (passed || check === undefined || attempt >= maxAttempts) {
          const durationMs = Date.now() - startedAt;
          logger?.info('cli agent finished', { executionId: context.executionId, nodeId: node.id, passed, attempt });
          return {
            output: {
              ...agent.fields,
              response: agent.response,
              status: passed ? 'pass' : 'fail',
              exitCode: agentRun.exitCode,
              attempts: attempt,
              sessionId,
              durationMs,
              ...(check === undefined ? {} : { check }),
              ...(Object.keys(tracker.calls).length === 0 ? {} : { mcpCalls: { ...tracker.calls } }),
            },
          };
        }
        carried = rejection(check);
      }
    });
  };
}
