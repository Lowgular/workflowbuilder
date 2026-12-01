import { NativeConnection, Worker } from '@temporalio/worker';
import { WorkflowBuilderPlugin } from '@workflowbuilder/temporal';
import 'dotenv/config';
import { fileURLToPath } from 'node:url';

import { aiConfig, retiredAiVariables } from '@workflow-builder/ai-config';
import { temporalConfig } from '@workflow-builder/temporal-connection';

import { CANCELLATION_HEARTBEAT_MS } from '../../activities/run-cancellation';
import { database } from '../../database';
import type { AiStudioNode } from '../../domain/ai-studio-nodes';
import { env } from '../../env';
import { createAiAgentExecutor } from '../../executors/ai-agent';
import { createCliAgentExecutor } from '../../executors/cli-agent';
import { executeDecision } from '../../executors/decision';
import { executeHumanDecision } from '../../executors/human-decision';
import { executeTrigger } from '../../executors/trigger';
import { executeVisualize } from '../../executors/visualize';
import { logger } from '../../logger';
import { withPayloadSizeWarning } from '../../store-payload-warning';
import { nodeActivityProfiles } from './node-activity-profiles';

const ai = aiConfig();
if (!ai.available) {
  // `retired` names a variable that is set and no longer read — the reason a key that
  // used to work is now ignored. Only the name is logged, never the value.
  const retired = retiredAiVariables();
  logger.warn('AI not configured — AI Agent nodes will fail; every other node type runs as usual', {
    missing: ai.missing,
    ...(retired.length > 0 ? { retired } : {}),
  });
}

const executeAIAgent = createAiAgentExecutor({
  ai,
  logger: logger.child({ component: 'ai-agent' }),
  tavilyApiKey: env.TAVILY_API_KEY,
});

const executeCliAgent = createCliAgentExecutor({
  agentsRoot: env.AGENTS_ROOT,
  allowedCommands: env.CLI_AGENT_COMMANDS,
  logger: logger.child({ component: 'cli-agent' }),
  reportActivity: database.reportNodeActivity,
});

// The plugin contributes the three activities that execute a graph. What each node
// type actually does stays here, and so does where events are persisted.
const plugin = new WorkflowBuilderPlugin<AiStudioNode>({
  executors: {
    'ai-studio/trigger': executeTrigger,
    'ai-studio/decision': executeDecision,
    'ai-studio/ai-agent': executeAIAgent,
    'ai-studio/cli-agent': executeCliAgent,
    'ai-studio/visualize': executeVisualize,
    'ai-studio/human-decision': executeHumanDecision,
    'ai-studio/review': executeHumanDecision,
  },
  store: withPayloadSizeWarning(database, logger),
  // The same constant workflows.ts hands to createRunWorkflow; the plugin validates it at Worker.create.
  nodeActivityProfiles,
});

// without an explicit connection, Worker.create dials 127.0.0.1:7233 and ignores TEMPORAL_ADDRESS.
// Contradictory TEMPORAL_* values throw here, before the worker starts polling.
const temporal = temporalConfig();
const connection = await NativeConnection.connect(temporal.connection);

const worker = await Worker.create({
  connection,
  namespace: temporal.namespace,
  taskQueue: plugin.taskQueue,
  // A packaged worker has no workflows.ts beside it: it ships the bundle built from it.
  ...(env.WORKFLOW_BUNDLE_PATH
    ? { workflowBundle: { codePath: env.WORKFLOW_BUNDLE_PATH } }
    : { workflowsPath: fileURLToPath(new URL('workflows.ts', import.meta.url)) }),
  plugins: [plugin],
  // An activity learns its run was cancelled in answer to a heartbeat; unthrottled this far, a command stops this soon.
  defaultHeartbeatThrottleInterval: CANCELLATION_HEARTBEAT_MS,
  maxHeartbeatThrottleInterval: CANCELLATION_HEARTBEAT_MS,
});

logger.info('execution worker started', { taskQueue: plugin.taskQueue, namespace: temporal.namespace });
await worker.run();
