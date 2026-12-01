import type { NodeDataProperties } from '@workflowbuilder/sdk';

import type { CliAgentSchema } from './schema';

export const defaultPropertiesData: NodeDataProperties<CliAgentSchema> = {
  label: 'CLI Agent',
  description: '',
  command: '',
  resumeCommand: '',
  workspace: '',
  prompt: '',
  promptVia: 'stdin',
  model: '',
  mcpServers: '',
  checkCommand: '',
  maxAttempts: '1',
  timeoutMinutes: '30',
};
