import { getScope } from '@workflowbuilder/sdk';
import type { UISchema } from '@workflowbuilder/sdk';

import type { McpServerSchema } from './schema';

const scope = getScope<McpServerSchema>;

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
      type: 'Text',
      scope: scope('properties.name'),
      label: 'Server name',
      placeholder: 'dev-browser, as the agent names it',
    },
    {
      type: 'Text',
      scope: scope('properties.url'),
      label: 'URL',
      placeholder: 'http://127.0.0.1:9334/mcp',
    },
  ],
};
