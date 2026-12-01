// Builds AI Studio into one npm package: the launcher as its `bin`, the backend and the worker as
// bundles, the editor as static files and the compose file for Postgres and Temporal.
//   node tools/build-studio-package.mjs [--name @scope/name] [--version 1.2.3]
// The result is dist/studio-package, ready for `npm publish`. See the README, "Run from another repo".
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'dist/studio-package');
const WORKER = path.join(ROOT, 'apps/execution-worker');
const BACKEND = path.join(ROOT, 'apps/backend');

// Left to npm: the Temporal SDK loads a native binary, so it cannot live inside a bundle.
const EXTERNAL = [
  '@temporalio/activity',
  '@temporalio/client',
  '@temporalio/common',
  '@temporalio/plugin',
  '@temporalio/worker',
  '@temporalio/workflow',
];
const SHIPPED_TOOLS = ['studio.mjs', 'wait-for-temporal.mjs'];

const { values } = parseArgs({
  options: { name: { type: 'string', default: '@lowgular/workflowbuilder-ai-studio' }, version: { type: 'string' } },
});

// tools/ is outside the pnpm workspace, so what it needs is borrowed from the worker's dependencies.
const requireFromWorker = createRequire(path.join(WORKER, 'package.json'));
const esbuild = createRequire(requireFromWorker.resolve('tsx/package.json'))('esbuild');
const { bundleWorkflowCode } = requireFromWorker('@temporalio/worker');

function log(message) {
  process.stdout.write(`[studio-package] ${message}\n`);
}

function run(command, commandArguments) {
  const result = spawnSync(command, commandArguments, { cwd: ROOT, stdio: 'inherit' });
  if (result.status !== 0) throw new Error(`${command} ${commandArguments.join(' ')} failed`);
}

function pnpmCommand() {
  return spawnSync('pnpm', ['--version'], { stdio: 'ignore' }).status === 0 ? ['pnpm'] : ['corepack', 'pnpm'];
}

async function bundleApp(directory, entry, outfile) {
  await esbuild.build({
    absWorkingDir: directory,
    entryPoints: [entry],
    outfile,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    external: EXTERNAL,
    logLevel: 'warning',
    // Bundled CommonJS dependencies still call require and read __dirname.
    banner: {
      js: [
        "import { createRequire as __createRequire } from 'node:module';",
        "import { fileURLToPath as __fileURLToPath } from 'node:url';",
        "import { dirname as __pathDirname } from 'node:path';",
        'const require = __createRequire(import.meta.url);',
        'const __filename = __fileURLToPath(import.meta.url);',
        'const __dirname = __pathDirname(__filename);',
      ].join('\n'),
    },
  });
}

// Every @temporalio/* package is released together under one version.
const temporalVersion = requireFromWorker('@temporalio/worker/package.json').version;

rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });

const [pnpm, ...pnpmPrefix] = pnpmCommand();
log('building the Temporal package and the editor');
run(pnpm, [...pnpmPrefix, 'build:temporal']);
run(pnpm, [...pnpmPrefix, '--filter', '@workflow-builder/ai-studio', 'build']);
cpSync(path.join(ROOT, 'dist/apps/ai-studio'), path.join(OUT, 'dist/editor'), { recursive: true });

log('bundling the backend and the worker');
// Two folders deep: the backend looks for its migrations at ../../drizzle from where it runs.
await bundleApp(BACKEND, 'src/server.ts', path.join(OUT, 'dist/backend/server.mjs'));
cpSync(path.join(BACKEND, 'drizzle'), path.join(OUT, 'drizzle'), { recursive: true });
await bundleApp(WORKER, 'src/engines/temporal/worker.ts', path.join(OUT, 'dist/worker/worker.mjs'));

log('bundling the workflow');
const { code } = await bundleWorkflowCode({ workflowsPath: path.join(WORKER, 'src/engines/temporal/workflows.ts') });
writeFileSync(path.join(OUT, 'dist/worker/workflow-bundle.js'), code);

for (const tool of SHIPPED_TOOLS) cpSync(path.join(ROOT, 'tools', tool), path.join(OUT, 'tools', tool));
// Where the launcher expects it, as in the repository.
cpSync(path.join(BACKEND, 'docker-compose.yml'), path.join(OUT, 'apps/backend/docker-compose.yml'));
cpSync(path.join(ROOT, 'LICENSE'), path.join(OUT, 'LICENSE'));

const root = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
writeFileSync(
  path.join(OUT, 'package.json'),
  `${JSON.stringify(
    {
      name: values.name,
      version: values.version ?? root.version,
      description: 'Workflow Builder AI Studio as one command: backend, worker and editor, with a workflow file loaded',
      license: 'Apache-2.0',
      type: 'module',
      bin: { 'ai-studio': 'tools/studio.mjs' },
      files: ['tools', 'dist', 'drizzle', 'apps', 'LICENSE', 'README.md'],
      engines: { node: '>=22' },
      dependencies: Object.fromEntries(EXTERNAL.map((name) => [name, temporalVersion])),
    },
    null,
    2,
  )}\n`,
);
writeFileSync(
  path.join(OUT, 'README.md'),
  [
    `# ${values.name}`,
    '',
    'Workflow Builder AI Studio as one command. Needs Docker (Postgres and Temporal run in it) and Node 22+.',
    '',
    '```',
    'npx ai-studio up my.workflow.json    # start everything and open the workflow',
    'npx ai-studio down                   # stop the Docker containers',
    '```',
    '',
    'Started from a repository of agents, that folder is where CLI Agent workspaces resolve from.',
    'Built from https://github.com/Lowgular/workflowbuilder, a fork of https://github.com/synergycodes/workflowbuilder.',
    '',
  ].join('\n'),
);

log(`built ${path.relative(ROOT, OUT)} as ${values.name}@${values.version ?? root.version}`);
