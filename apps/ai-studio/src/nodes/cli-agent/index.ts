import { NodeType, type PaletteItem } from '@workflowbuilder/sdk';

import { defaultPropertiesData } from './default-properties-data';
import { type CliAgentSchema, schema } from './schema';
import { uischema } from './uischema';

export const cliAgentPaletteItem: PaletteItem<CliAgentSchema> = {
  label: 'CLI Agent',
  description: 'Run an agent as a command',
  type: 'ai-studio/cli-agent',
  icon: 'TerminalWindow',
  accent: 'violet',
  templateType: NodeType.Node,
  defaultPropertiesData,
  schema,
  uischema,
  // The fields every run has; whatever else the command prints as JSON is in the output too, unlisted.
  outputSchema: {
    type: 'default',
    properties: {
      response: { type: 'string', label: 'Response', description: "The agent's answer" },
      status: { type: 'string', label: 'Status', description: 'pass or fail' },
      sessionId: { type: 'string', label: 'Session', description: "The id of the agent's conversation in this run" },
    },
  },
};
