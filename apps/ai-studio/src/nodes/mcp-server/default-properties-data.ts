import type { NodeDataProperties } from '@workflowbuilder/sdk';

import type { McpServerSchema } from './schema';

export const defaultPropertiesData: NodeDataProperties<McpServerSchema> = {
  label: 'MCP Server',
  description: '',
  name: '',
  url: '',
};
