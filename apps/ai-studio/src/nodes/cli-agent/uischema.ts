import { getScope } from '@workflowbuilder/sdk';
import type { UISchema } from '@workflowbuilder/sdk';

import type { CliAgentSchema } from './schema';

const scope = getScope<CliAgentSchema>;

export const uischema: UISchema = {
  type: 'VerticalLayout',
  elements: [
    {
      type: 'Text',
      scope: scope('properties.label'),
      label: 'Title',
      placeholder: 'Node Title...',
    },
    {
      type: 'Group',
      label: 'Agent',
      elements: [
        {
          type: 'Text',
          scope: scope('properties.workspace'),
          label: 'Workspace',
          placeholder: 'Folder of the built agent, relative to AGENTS_ROOT',
        },
        {
          type: 'TextArea',
          scope: scope('properties.prompt'),
          label: 'Prompt',
          placeholder: 'What the agent should do. {{nodes.<id>.response}} passes on an earlier step.',
          minRows: 5,
          maxRows: 14,
        },
        {
          type: 'Text',
          scope: scope('properties.model'),
          label: 'Model',
          placeholder: "Empty: the agent's own default",
        },
      ],
    },
    {
      type: 'Group',
      label: 'Tools',
      elements: [
        {
          type: 'TextArea',
          scope: scope('properties.mcpServers'),
          label: 'MCP servers',
          placeholder: 'One per line: name=http://127.0.0.1:9336/mcp',
          minRows: 2,
          maxRows: 8,
        },
      ],
    },
    {
      type: 'Group',
      label: 'Check loop (optional)',
      elements: [
        {
          type: 'Text',
          scope: scope('properties.checkCommand'),
          label: 'Check command',
          placeholder: 'Exit 0 passes, 1 sends its output back to the agent',
        },
        {
          type: 'Text',
          scope: scope('properties.resumeCommand'),
          label: 'Resume command',
          placeholder: 'claude -p --output-format json --resume $WB_SESSION_ID',
        },
        {
          type: 'Text',
          scope: scope('properties.maxAttempts'),
          label: 'Max attempts',
          inputType: 'number',
        },
      ],
    },
    {
      type: 'Group',
      label: 'Own command (optional)',
      elements: [
        {
          type: 'Text',
          scope: scope('properties.command'),
          label: 'Command',
          placeholder: 'Empty: the harness the agent was built for',
        },
        {
          type: 'Select',
          scope: scope('properties.promptVia'),
          label: 'Pass the prompt as',
        },
      ],
    },
    {
      type: 'Group',
      label: 'Limits',
      elements: [
        {
          type: 'Text',
          scope: scope('properties.timeoutMinutes'),
          label: 'Timeout (minutes)',
          inputType: 'number',
        },
      ],
    },
  ],
};
