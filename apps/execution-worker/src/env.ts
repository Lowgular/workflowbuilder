function envOr(name: string, defaultValue: string): string {
  return process.env[name] ?? defaultValue;
}

function commandList(raw?: string): string[] | undefined {
  const names = (raw ?? '')
    .split(',')
    .map((name) => name.trim())
    .filter((name) => name !== '');
  return names.length > 0 ? names : undefined;
}

// Defaults use 127.0.0.1 (not `localhost`) to match the loopback-only docker
// bindings; see apps/backend/src/env.ts for the full reason.
export const env = {
  DATABASE_URL: envOr('DATABASE_URL', 'postgresql://wb:wb@127.0.0.1:5432/workflow_builder'),
  // TEMPORAL_*: read at startup by @workflow-builder/temporal-connection.
  // AI_API_KEY / AI_BASE_URL / AI_MODEL: read at startup by @workflow-builder/ai-config.
  // Optional. Enables the AI Agent's web-search tool; agents run without it when unset.
  // Empty counts as unset: compose passes it through as `${TAVILY_API_KEY:-}`.
  TAVILY_API_KEY: process.env['TAVILY_API_KEY'] || undefined,
  // Optional. A prebuilt workflow bundle to run instead of bundling workflows.ts at start.
  WORKFLOW_BUNDLE_PATH: process.env['WORKFLOW_BUNDLE_PATH'] || undefined,
  // Optional. The folder CLI Agent workspaces resolve against and may not leave.
  AGENTS_ROOT: process.env['AGENTS_ROOT'] || undefined,
  // Optional. Comma-separated program names a CLI Agent node may run; unset allows any.
  CLI_AGENT_COMMANDS: commandList(process.env['CLI_AGENT_COMMANDS']),
};
