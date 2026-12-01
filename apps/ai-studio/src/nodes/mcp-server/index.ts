import { NodeType, type PaletteItem } from '@workflowbuilder/sdk';

import { defaultPropertiesData } from './default-properties-data';
import { type McpServerSchema, schema } from './schema';
import { uischema } from './uischema';

// Not a step: connected to a CLI Agent it is a server that agent may call, and it shows as running
// while the agent calls it (apps/backend/src/domain/mapper/attach-mcp-servers.ts).
export const mcpServerPaletteItem: PaletteItem<McpServerSchema> = {
  label: 'MCP Server',
  description: 'Tools an agent can call',
  type: 'ai-studio/mcp-server',
  icon: 'PlugsConnected',
  accent: 'blue',
  templateType: NodeType.Node,
  defaultPropertiesData,
  schema,
  uischema,
};
