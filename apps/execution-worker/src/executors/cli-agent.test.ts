import { mkdirSync, mkdtempSync, readFileSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { type ExecutionContext, PermanentNodeExecutionError } from '@workflow-builder/execution-core';

import type { CommandResult, RunCommandOptions } from '../activities/run-command';
import type { CliAgentNode } from '../domain/ai-studio-nodes';
import {
  createCliAgentExecutor,
  createMcpCallTracker,
  parseMcpServers,
  readAgentOutput,
  sessionIdOf,
  splitCommand,
} from './cli-agent';

function context(nodeOutputs: Record<string, unknown> = {}): ExecutionContext {
  return { workflowId: 'wf', executionId: 'exec', triggerPayload: {}, nodeOutputs, variables: {}, global: {} };
}

const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'cli-agent-test-')));

function cliAgentNode(config: Partial<CliAgentNode['config']>): CliAgentNode {
  return { id: 'agent-1', type: 'ai-studio/cli-agent', config: { command: 'agent', prompt: 'Do it', ...config } };
}

type Call = { argv: string[]; options: RunCommandOptions };

function scripted(results: Partial<CommandResult>[]) {
  const calls: Call[] = [];
  const run = (argv: string[], options: RunCommandOptions): Promise<CommandResult> => {
    const result = results[calls.length] ?? {};
    calls.push({ argv, options });
    return Promise.resolve({ exitCode: 0, stdout: '', stderr: '', ...result });
  };
  return { calls, run };
}

describe('splitCommand', () => {
  it('groups quoted text and keeps an escaped space', () => {
    expect(splitCommand(`node main.js --name "two words" 'a b' c\\ d ""`)).toStrictEqual([
      'node',
      'main.js',
      '--name',
      'two words',
      'a b',
      'c d',
      '',
    ]);
  });

  it('refuses an unclosed quote', () => {
    expect(() => splitCommand('claude "oops')).toThrow(PermanentNodeExecutionError);
  });
});

describe('sessionIdOf', () => {
  it('is a UUID, the same for the same node of the same run', () => {
    const id = sessionIdOf('exec', 'agent-1');
    expect(id).toMatch(/^[\da-f]{8}-[\da-f]{4}-5[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/);
    expect(sessionIdOf('exec', 'agent-1')).toBe(id);
    expect(sessionIdOf('exec', 'agent-2')).not.toBe(id);
  });
});

describe('parseMcpServers', () => {
  it('reads one name=url per line', () => {
    expect(parseMcpServers('cms=http://127.0.0.1:9336/mcp\n\n browser = http://127.0.0.1:9334/mcp?a=b ')).toStrictEqual(
      [
        { name: 'cms', url: 'http://127.0.0.1:9336/mcp' },
        { name: 'browser', url: 'http://127.0.0.1:9334/mcp?a=b' },
      ],
    );
  });

  it('refuses a line that is not name=url', () => {
    expect(() => parseMcpServers('http://127.0.0.1:9336/mcp')).toThrow(PermanentNodeExecutionError);
    expect(() => parseMcpServers('cms=not a url')).toThrow(PermanentNodeExecutionError);
  });
});

describe('readAgentOutput', () => {
  it('takes plain text as the response', () => {
    expect(readAgentOutput('  done\n')).toStrictEqual({ response: 'done', fields: {}, isError: false });
  });

  it("reads Claude Code's JSON result", () => {
    const output = readAgentOutput(JSON.stringify({ result: 'done', is_error: false, num_turns: 3 }));
    expect(output.response).toBe('done');
    expect(output.fields['num_turns']).toBe(3);
  });

  it('reads the last line of a stream', () => {
    const output = readAgentOutput('{"type":"assistant"}\n{"type":"result","result":"done","is_error":true}\n');
    expect(output).toMatchObject({ response: 'done', isError: true });
  });
});

const toolUse = (id: string, name: string) =>
  JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name }] } });
const toolResult = (id: string) =>
  JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id }] } });

describe('createMcpCallTracker', () => {
  it('says when a server starts and stops being called, across chunks and overlapping calls', () => {
    const changes: string[] = [];
    const tracker = createMcpCallTracker((server, status) => changes.push(`${server} ${status}`));
    const stream = [
      toolUse('a', 'mcp__dev-browser__navigate'),
      toolUse('b', 'mcp__dev-browser__capture'),
      toolUse('c', 'Read'),
      toolResult('a'),
      toolResult('c'),
      toolResult('b'),
      'not json',
    ].join('\n');

    tracker.onStdout(stream.slice(0, 70));
    tracker.onStdout(`${stream.slice(70)}\n`);

    expect(changes).toStrictEqual(['dev-browser running', 'dev-browser completed']);
    expect(tracker.calls).toStrictEqual({ 'dev-browser': 2 });
  });

  it('settles a call the command never answered', () => {
    const changes: string[] = [];
    const tracker = createMcpCallTracker((server, status) => changes.push(`${server} ${status}`));
    tracker.onStdout(`${toolUse('a', 'mcp__cms__read')}\n`);
    tracker.settle();

    expect(changes).toStrictEqual(['cms running', 'cms completed']);
  });
});

describe('createCliAgentExecutor', () => {
  it('gives the agent its connected MCP Server nodes and reports when it calls one', async () => {
    const reported: string[] = [];
    const calls: Call[] = [];
    const run = (argv: string[], options: RunCommandOptions): Promise<CommandResult> => {
      calls.push({ argv, options });
      const stdout = `${toolUse('a', 'mcp__dev-browser__navigate')}\n${toolResult('a')}\n{"result":"done"}\n`;
      options.onStdout?.(stdout);
      return Promise.resolve({ exitCode: 0, stdout, stderr: '' });
    };
    const execute = createCliAgentExecutor({
      agentsRoot: root,
      run,
      reportActivity: (executionId, nodeId, status) => {
        reported.push(`${executionId} ${nodeId} ${status}`);
        return Promise.resolve();
      },
    });

    const result = await execute(
      cliAgentNode({
        mcpNodes: [{ nodeId: 'browser-1', name: 'dev-browser', url: 'http://127.0.0.1:9334/mcp', behind: ['agent-2'] }],
      }),
      context(),
    );

    expect(JSON.parse(readFileSync(calls[0]!.options.env['WB_MCP_CONFIG']!, 'utf8'))).toStrictEqual({
      mcpServers: { 'dev-browser': { type: 'http', url: 'http://127.0.0.1:9334/mcp' } },
    });
    expect(reported).toStrictEqual([
      'exec browser-1 running',
      'exec agent-2 running',
      'exec browser-1 completed',
      'exec agent-2 completed',
    ]);
    expect(result).toMatchObject({ output: { response: 'done', mcpCalls: { 'dev-browser': 1 } } });
  });

  it('runs the command in the workspace with the resolved prompt on stdin', async () => {
    const { calls, run } = scripted([{ stdout: '{"result":"hello","traceUrl":"https://trace"}' }]);
    const execute = createCliAgentExecutor({ agentsRoot: root, run });

    const result = await execute(
      cliAgentNode({
        command: 'claude -p --session-id $WB_SESSION_ID --model ${WB_MODEL} $HOME',
        workspace: 'agents/tester',
        prompt: 'Story: {{nodes.trigger.input}}',
        model: 'sonnet',
      }),
      context({ trigger: { input: 'a story' } }),
    );

    const sessionId = sessionIdOf('exec', 'agent-1');
    expect(calls[0]!.argv).toStrictEqual(['claude', '-p', '--session-id', sessionId, '--model', 'sonnet', '$HOME']);
    expect(calls[0]!.options.cwd).toBe(path.join(root, 'agents/tester'));
    expect(calls[0]!.options.stdin).toBe('Story: a story');
    expect(calls[0]!.options.env['WB_ATTEMPT']).toBe('1');
    expect(result).toMatchObject({
      output: { response: 'hello', status: 'pass', attempts: 1, sessionId, traceUrl: 'https://trace' },
    });
  });

  it('runs the harness the agent was built for when the node has no command', async () => {
    mkdirSync(path.join(root, 'built/claude/.claude'), { recursive: true });
    const { calls, run } = scripted([{ stdout: '{"result":"hello"}' }]);
    await createCliAgentExecutor({ agentsRoot: root, run })(
      cliAgentNode({ command: '', workspace: 'built', model: 'sonnet' }),
      context(),
    );

    const sessionId = sessionIdOf('exec', 'agent-1');
    expect(calls[0]!.argv).toStrictEqual([
      'claude',
      '-p',
      '--output-format',
      'stream-json',
      '--verbose',
      '--session-id',
      sessionId,
      '--strict-mcp-config',
      '--model',
      'sonnet',
    ]);
    expect(calls[0]!.options.cwd).toBe(path.join(root, 'built/claude'));
  });

  it('refuses a workspace no harness was built in when the node has no command', async () => {
    const { run } = scripted([]);
    await expect(
      createCliAgentExecutor({ agentsRoot: root, run })(cliAgentNode({ command: '', workspace: '.' }), context()),
    ).rejects.toMatchObject({ code: 'cli_agent_harness_unknown' });
  });

  it('passes the prompt as the last argument when asked', async () => {
    const { calls, run } = scripted([{}]);
    await createCliAgentExecutor({ agentsRoot: root, run })(cliAgentNode({ promptVia: 'argument' }), context());

    expect(calls[0]!.argv).toStrictEqual(['agent', 'Do it']);
    expect(calls[0]!.options.stdin).toBeUndefined();
  });

  it("writes the node's MCP servers where WB_MCP_CONFIG points", async () => {
    const { calls, run } = scripted([{}]);
    await createCliAgentExecutor({ agentsRoot: root, run })(
      cliAgentNode({ mcpServers: 'cms=http://127.0.0.1:9336/mcp' }),
      context(),
    );

    const file = calls[0]!.options.env['WB_MCP_CONFIG']!;
    expect(JSON.parse(readFileSync(file, 'utf8'))).toStrictEqual({
      mcpServers: { cms: { type: 'http', url: 'http://127.0.0.1:9336/mcp' } },
    });
  });

  it('reports exit 1 as a failed status, not a failed node', async () => {
    const { run } = scripted([{ exitCode: 1, stdout: 'could not' }]);
    const result = await createCliAgentExecutor({ agentsRoot: root, run })(cliAgentNode({}), context());

    expect(result).toMatchObject({ output: { status: 'fail', exitCode: 1, response: 'could not' } });
  });

  it('fails the node on exit 2 or more', async () => {
    const { run } = scripted([{ exitCode: 2, stderr: 'boom' }]);
    await expect(createCliAgentExecutor({ agentsRoot: root, run })(cliAgentNode({}), context())).rejects.toMatchObject({
      code: 'cli_agent_failed',
    });
  });

  it('sends a failed check back to the same session until it passes', async () => {
    const { calls, run } = scripted([
      { stdout: 'first' },
      { exitCode: 1, stdout: 'missing title' },
      { stdout: 'second' },
      { exitCode: 0, stdout: 'ok' },
    ]);
    const result = await createCliAgentExecutor({ agentsRoot: root, run })(
      cliAgentNode({
        resumeCommand: 'agent --resume $WB_SESSION_ID',
        checkCommand: 'node check.js',
        maxAttempts: '3',
      }),
      context(),
    );

    expect(calls.map((call) => call.argv[0])).toStrictEqual(['agent', 'node', 'agent', 'node']);
    expect(calls[1]!.argv).toStrictEqual(['node', 'check.js', 'first']);
    expect(calls[2]!.argv).toStrictEqual(['agent', '--resume', sessionIdOf('exec', 'agent-1')]);
    expect(calls[2]!.options.stdin).toContain('missing title');
    expect(calls[2]!.options.env['WB_ATTEMPT']).toBe('2');
    expect(result).toMatchObject({ output: { response: 'second', status: 'pass', attempts: 2, check: 'ok' } });
  });

  it('stops at Max attempts with a failed status', async () => {
    const { calls, run } = scripted([{ stdout: 'a' }, { exitCode: 1 }, { stdout: 'b' }, { exitCode: 1 }]);
    const result = await createCliAgentExecutor({ agentsRoot: root, run })(
      cliAgentNode({ checkCommand: 'check', maxAttempts: '2' }),
      context(),
    );

    expect(calls).toHaveLength(4);
    expect(result).toMatchObject({ output: { status: 'fail', attempts: 2 } });
  });

  it('refuses a workspace outside AGENTS_ROOT', async () => {
    const { run } = scripted([]);
    await expect(
      createCliAgentExecutor({ agentsRoot: root, run })(cliAgentNode({ workspace: '../elsewhere' }), context()),
    ).rejects.toMatchObject({ code: 'cli_agent_workspace_outside_root' });
  });

  it('refuses a relative workspace when the worker has no AGENTS_ROOT', async () => {
    const { run } = scripted([]);
    await expect(
      createCliAgentExecutor({ run })(cliAgentNode({ workspace: 'agents' }), context()),
    ).rejects.toMatchObject({ code: 'cli_agent_root_not_configured' });
  });

  it('refuses a program that is not in the allowlist', async () => {
    const { calls, run } = scripted([]);
    await expect(
      createCliAgentExecutor({ agentsRoot: root, allowedCommands: ['claude'], run })(
        cliAgentNode({ command: '/bin/sh -c "rm -rf /"' }),
        context(),
      ),
    ).rejects.toMatchObject({ code: 'cli_agent_command_not_allowed' });
    expect(calls).toHaveLength(0);
  });

  it('runs a real command', async () => {
    const execute = createCliAgentExecutor({ agentsRoot: root });
    const script =
      'let input = ""; process.stdin.on("data", (chunk) => (input += chunk)).on("end", () => ' +
      'console.log(JSON.stringify({ result: input.toUpperCase(), session: process.env.WB_SESSION_ID })))';
    const result = await execute(
      cliAgentNode({ command: `node -e '${script}'`, prompt: 'hello', workspace: '.' }),
      context(),
    );

    expect(result).toMatchObject({
      output: { response: 'HELLO', status: 'pass', session: sessionIdOf('exec', 'agent-1') },
    });
  });
});
