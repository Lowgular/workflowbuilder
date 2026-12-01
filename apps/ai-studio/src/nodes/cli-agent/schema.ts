import { sharedProperties } from '@workflowbuilder/sdk';
import type { NodeSchema } from '@workflowbuilder/sdk';

export const PROMPT_VIA_OPTIONS = [
  { label: 'Standard input', value: 'stdin' },
  { label: 'Last argument', value: 'argument' },
];

// All text: the worker reads the numbers itself (apps/execution-worker/src/executors/cli-agent.ts).
export const schema = {
  type: 'object',
  properties: {
    ...sharedProperties,
    command: { type: 'string' },
    resumeCommand: { type: 'string' },
    workspace: { type: 'string' },
    prompt: { type: 'string' },
    promptVia: { type: 'string', options: PROMPT_VIA_OPTIONS },
    model: { type: 'string' },
    mcpServers: { type: 'string' },
    checkCommand: { type: 'string' },
    maxAttempts: { type: 'string' },
    timeoutMinutes: { type: 'string' },
  },
} satisfies NodeSchema;

export type CliAgentSchema = typeof schema;
