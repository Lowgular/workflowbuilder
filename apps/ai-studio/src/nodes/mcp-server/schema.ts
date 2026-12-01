import { sharedProperties } from '@workflowbuilder/sdk';
import type { NodeSchema } from '@workflowbuilder/sdk';

export const schema = {
  type: 'object',
  properties: {
    ...sharedProperties,
    name: { type: 'string' },
    url: { type: 'string' },
  },
} satisfies NodeSchema;

export type McpServerSchema = typeof schema;
