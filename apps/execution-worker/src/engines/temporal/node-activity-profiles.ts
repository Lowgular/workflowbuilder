import type { NodeActivityProfiles } from '@workflowbuilder/temporal/workflow';

// Longer than MAX_TIMEOUT_MINUTES in src/executors/cli-agent.ts. One attempt: a rerun would repeat
// whatever the agent already wrote.
export const nodeActivityProfiles: NodeActivityProfiles = {
  'ai-studio/cli-agent': { startToCloseTimeout: '60m', retry: { maximumAttempts: 1 } },
};
