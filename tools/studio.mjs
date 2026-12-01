#!/usr/bin/env node
// One command for the whole AI Studio stack, meant to be started from another repo:
// infra, backend, worker and the editor, with a workflow file loaded and optionally run.
// Usage and the workflow file's shape are in the README, "Run from another repo".
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BACKEND_URL = 'http://127.0.0.1:3001';
const STUDIO_URL = 'http://127.0.0.1:4201';
const COMPOSE_FILE = 'apps/backend/docker-compose.yml';
const READY_TIMEOUT_MS = 120_000;
// Built by tools/build-studio-package.mjs. When they are beside this file it runs as the published
// package: prebuilt apps started with node, and no pnpm, sources or .env files anywhere.
const PACKAGED = {
  backend: path.join(ROOT, 'dist/backend/server.mjs'),
  worker: path.join(ROOT, 'dist/worker/worker.mjs'),
  workflowBundle: path.join(ROOT, 'dist/worker/workflow-bundle.js'),
  editor: path.join(ROOT, 'dist/editor'),
};
const IS_PACKAGED = existsSync(PACKAGED.backend);
const CONTENT_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};
const WORKER_READY = 'execution worker started';

const USAGE = `Usage: ai-studio <command> [options]   (in the repository: node tools/studio.mjs)

  up [workflow.json]     Start infra, backend, worker and the editor; Ctrl+C stops them
  load <workflow.json>   Load a workflow into a stack that is already up
  down                   Stop the Docker infra

Options:
  --agents-root <dir>    Folder CLI Agent workspaces resolve against
                         (default: AGENTS_ROOT, else the folder this was started from)
  --run                  Run the workflow once it is loaded
  --no-open              Do not open the browser
  --no-infra             Postgres and Temporal are already running

Environment:
  WB_DB_PORT             Host port of the app database when 5432 is taken
`;

export function parseArguments(argv) {
  const options = { command: argv[0], workflow: undefined, agentsRoot: undefined, run: false, open: true, infra: true };
  for (let index = 1; index < argv.length; index++) {
    const argument = argv[index];
    switch (argument) {
      case '--run': {
        options.run = true;
        break;
      }
      case '--no-open': {
        options.open = false;
        break;
      }
      case '--no-infra': {
        options.infra = false;
        break;
      }
      case '--agents-root': {
        options.agentsRoot = argv[++index];
        break;
      }
      default: {
        if (argument.startsWith('--')) throw new Error(`Unknown option ${argument}`);
        else if (options.workflow === undefined) options.workflow = argument;
        else throw new Error(`Unexpected argument ${argument}`);
      }
    }
  }
  if (!['up', 'load', 'down'].includes(options.command ?? '')) throw new Error('Expected a command: up, load or down');
  if (options.command === 'load' && options.workflow === undefined) throw new Error('load needs a workflow file');
  if (options.run && options.workflow === undefined) throw new Error('--run needs a workflow file');
  return options;
}

// Started from another repo, that repo is where the agents are.
export function agentsRootOf(options, environment, cwd, root = ROOT) {
  if (options.agentsRoot) return path.resolve(cwd, options.agentsRoot);
  if (environment['AGENTS_ROOT']) return environment['AGENTS_ROOT'];
  const relative = path.relative(root, cwd);
  const isInsideRoot = relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
  return isInsideRoot ? undefined : cwd;
}

// WB_DB_PORT moves the app database off 5432, for a machine where another Postgres already has it.
export function databaseUrlOf(environment) {
  const port = environment['WB_DB_PORT'];
  if (!port || environment['DATABASE_URL']) return {};
  return { DATABASE_URL: `postgresql://wb:wb@127.0.0.1:${port}/workflow_builder` };
}

/** Accepts the editor's export (`{ name, diagram }`), a bare `{ nodes, edges }` or a backend record (`{ draftJson }`). */
export function workflowOf(json, fileName) {
  const diagram = json?.diagram ?? json?.draftJson ?? json;
  if (!Array.isArray(diagram?.nodes) || !Array.isArray(diagram?.edges)) {
    throw new TypeError(`${fileName} has no nodes and edges`);
  }
  const name = typeof json.name === 'string' && json.name !== '' ? json.name : path.basename(fileName, '.json');
  return { name, draftJson: { nodes: diagram.nodes, edges: diagram.edges } };
}

// What the editor's Run button sends: the start node's input.
export function triggerPayloadOf(draftJson) {
  const start = draftJson.nodes.find((node) => node?.data?.isStartNode === true);
  const input = start?.data?.properties?.inputPrompt;
  return typeof input === 'string' ? { input } : {};
}

function log(message) {
  process.stdout.write(`[studio] ${message}\n`);
}

function pnpmCommand() {
  const found = spawnSync('pnpm', ['--version'], { stdio: 'ignore' });
  return found.status === 0 ? ['pnpm'] : ['corepack', 'pnpm'];
}

function runToEnd(command, commandArguments) {
  const result = spawnSync(command, commandArguments, { cwd: ROOT, stdio: 'inherit' });
  if (result.status !== 0) throw new Error(`${command} ${commandArguments.join(' ')} failed`);
}

async function answers(url) {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(2000) });
    return response.ok;
  } catch {
    return false;
  }
}

async function until(what, isReady) {
  const deadline = Date.now() + READY_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (await isReady()) return;
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  throw new Error(`${what} was not ready after ${READY_TIMEOUT_MS / 1000}s`);
}

async function post(pathname, body) {
  const response = await fetch(`${BACKEND_URL}${pathname}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`POST ${pathname} answered ${response.status}: ${await response.text()}`);
  return response.json();
}

async function loadWorkflow(file, { run }) {
  const { name, draftJson } = workflowOf(JSON.parse(readFileSync(file, 'utf8')), file);
  const workflow = await post('/api/workflows', { name, draftJson });
  if (!run) return `${STUDIO_URL}/?workflowId=${workflow.id}`;

  const execution = await post(`/api/workflows/${workflow.id}/execute`, {
    sourceVersion: 'draft',
    triggerPayload: triggerPayloadOf(draftJson),
  });
  return `${STUDIO_URL}/?executionId=${execution.executionId}`;
}

function openInBrowser(url) {
  const opener = { darwin: 'open', win32: 'explorer' }[process.platform] ?? 'xdg-open';
  spawn(opener, [url], { stdio: 'ignore', detached: true }).unref();
}

// The built editor, as a single-page app: a path that is no file is the app's own route.
function serveEditor(directory) {
  const server = createServer((request, response) => {
    const pathname = decodeURIComponent(new URL(request.url ?? '/', STUDIO_URL).pathname);
    const requested = path.join(directory, path.normalize(pathname));
    const isFile = requested.startsWith(directory) && path.extname(requested) !== '' && existsSync(requested);
    const file = isFile ? requested : path.join(directory, 'index.html');
    response.writeHead(200, { 'content-type': CONTENT_TYPES[path.extname(file)] ?? 'application/octet-stream' });
    response.end(readFileSync(file));
  });
  const { hostname, port } = new URL(STUDIO_URL);
  server.listen(Number(port), hostname);
  return server;
}

function startService(name, [command, ...commandArguments], environment, onLine) {
  const child = spawn(command, commandArguments, {
    cwd: ROOT,
    env: environment,
    stdio: ['ignore', 'pipe', 'pipe'],
    // Its own process group, so stopping it also stops what pnpm started.
    detached: true,
  });
  for (const stream of [child.stdout, child.stderr]) {
    let pending = '';
    stream.on('data', (chunk) => {
      const lines = (pending + chunk.toString()).split('\n');
      pending = lines.pop() ?? '';
      for (const line of lines) {
        process.stdout.write(`[${name}] ${line}\n`);
        onLine?.(line);
      }
    });
  }
  return child;
}

async function up(options) {
  const pnpm = IS_PACKAGED ? undefined : pnpmCommand();
  if (!IS_PACKAGED) runToEnd('node', ['tools/setup-env.mjs']);
  if (options.infra) {
    runToEnd('docker', ['compose', '-f', COMPOSE_FILE, 'up', '-d']);
    runToEnd('node', ['tools/wait-for-temporal.mjs']);
  }

  const agentsRoot = agentsRootOf(options, process.env, process.cwd());
  if (agentsRoot) log(`CLI Agent workspaces resolve against ${agentsRoot}`);
  // The apps load their .env with --env-file, which leaves a variable already set alone.
  const environment = {
    // What apps/backend/.env sets in the repository: a backend on loopback, open to its own editor.
    ...(IS_PACKAGED ? { WB_AUTH_PORT: 'allow-all', ENABLE_WB_LISTING: 'true' } : {}),
    ...process.env,
    ...(agentsRoot ? { AGENTS_ROOT: agentsRoot } : {}),
    ...databaseUrlOf(process.env),
    ...(IS_PACKAGED ? { WORKFLOW_BUNDLE_PATH: PACKAGED.workflowBundle } : {}),
  };

  let isWorkerReady = false;
  const onWorkerLine = (line) => {
    if (line.includes(WORKER_READY)) isWorkerReady = true;
  };
  const editor = IS_PACKAGED ? serveEditor(PACKAGED.editor) : undefined;
  const services = IS_PACKAGED
    ? [
        startService('backend', ['node', PACKAGED.backend], environment),
        startService('worker', ['node', PACKAGED.worker], environment, onWorkerLine),
      ]
    : [
        startService('backend', [...pnpm, '--filter', 'backend', 'start'], environment),
        startService('worker', [...pnpm, '--filter', 'execution-worker', 'start'], environment, onWorkerLine),
        startService('ai-studio', [...pnpm, '--filter', '@workflow-builder/ai-studio', 'exec', 'vite'], environment),
      ];

  let isStopping = false;
  const stop = (exitCode) => {
    if (isStopping) return;
    isStopping = true;
    for (const service of services) {
      try {
        if (service.pid !== undefined) process.kill(-service.pid, 'SIGTERM');
      } catch {
        // already gone
      }
    }
    editor?.close();
    editor?.closeAllConnections();
    process.exitCode = exitCode;
  };
  process.on('SIGINT', () => stop(0));
  process.on('SIGTERM', () => stop(0));
  for (const service of services) {
    service.on('exit', (code) => {
      if (!isStopping) {
        log(`a service exited with ${code}; stopping the rest`);
        stop(1);
      }
    });
  }

  try {
    await until('The backend', () => answers(`${BACKEND_URL}/api/health`));
    await until('The worker', () => isWorkerReady);
    await until('The editor', () => answers(STUDIO_URL));
    const url = options.workflow ? await loadWorkflow(options.workflow, options) : STUDIO_URL;
    log(`ready: ${url}`);
    if (options.open) openInBrowser(url);
  } catch (error) {
    log(error instanceof Error ? error.message : String(error));
    stop(1);
  }
}

async function main() {
  let options;
  try {
    options = parseArguments(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`${error.message}\n\n${USAGE}`);
    process.exitCode = 2;
    return;
  }
  // Resolved before anything changes directory: the file is named relative to the caller.
  if (options.workflow) {
    options.workflow = path.resolve(process.cwd(), options.workflow);
    if (!existsSync(options.workflow)) {
      process.stderr.write(`No such file: ${options.workflow}\n`);
      process.exitCode = 2;
      return;
    }
  }

  if (options.command === 'down') {
    runToEnd('docker', ['compose', '-f', COMPOSE_FILE, 'down']);
  } else if (options.command === 'load') {
    const url = await loadWorkflow(options.workflow, options);
    log(`ready: ${url}`);
    if (options.open) openInBrowser(url);
  } else {
    await up(options);
  }
}

// Installed as a package's bin it is started through a symlink.
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}
