// Concrete node vocabulary for the AI Studio product. Owned by the worker,
// not by execution-core or @workflow-builder/types — those layers only know
// the generic BaseNode shape. A different product would define its own union
// here and register matching executors.
import type { BaseNode } from '@workflowbuilder/temporal';
import type { JSONSchema7 } from 'ai';

// Intersected with BaseNode so the runner-level fields it carries stay declared here,
// rather than arriving at runtime on a type that does not mention them.
type ProductNode<TType extends string, TConfig> = BaseNode & { type: TType; config: TConfig };

type TriggerNodeConfig = Record<string, never>;

type AiAgentNodeConfig = {
  systemPrompt: string; // supports {{namespace.path}} template references
  webSearch?: boolean; // needs TAVILY_API_KEY to take effect
  outputSchema?: JSONSchema7 | null; // asked of the model, answer unchecked; absent or null means text in `response`
};

export type DecisionBranchCondition = {
  x: string;
  y: string;
  comparisonOperator: string;
  logicalOperator?: 'AND' | 'OR';
};

type DecisionBranch = {
  id?: string;
  sourceHandle: string;
  label?: string;
  conditions: DecisionBranchCondition[];
};

type DecisionNodeConfig = {
  decisionBranches: DecisionBranch[];
};

// Every field is text, as the editor's form stores it. The contract with the command is in the README.
type CliAgentNodeConfig = {
  command: string; // run without a shell; $WB_* variables are expanded
  resumeCommand?: string; // from the second attempt on; `command` again when empty
  workspace?: string; // relative to AGENTS_ROOT on the worker
  prompt: string; // supports {{namespace.path}} template references
  promptVia?: 'stdin' | 'argument';
  model?: string;
  mcpServers?: string; // one `name=url` per line
  // The MCP Server nodes connected to this one, put here by the backend (attach-mcp-servers.ts).
  // `behind`: the nodes drawn after the server, which work whenever it is called.
  mcpNodes?: { nodeId: string; name: string; url: string; behind?: string[] }[];
  checkCommand?: string; // gets the agent's answer as its last argument
  maxAttempts?: string;
  timeoutMinutes?: string;
};

// Display-only node; the UI reads the upstream output directly, so no runtime config.
type VisualizeNodeConfig = Record<string, never>;

// What to ask a person travels on BaseNode.decisionRequest, lifted off config by the backend.
type HumanDecisionNodeConfig = Record<string, never>;

export type TriggerNode = ProductNode<'ai-studio/trigger', TriggerNodeConfig>;

export type AiAgentNode = ProductNode<'ai-studio/ai-agent', AiAgentNodeConfig>;

export type CliAgentNode = ProductNode<'ai-studio/cli-agent', CliAgentNodeConfig>;

export type DecisionNode = ProductNode<'ai-studio/decision', DecisionNodeConfig>;

type VisualizeNode = ProductNode<'ai-studio/visualize', VisualizeNodeConfig>;

export type HumanDecisionNode = ProductNode<'ai-studio/human-decision', HumanDecisionNodeConfig>;

export type ReviewNode = ProductNode<'ai-studio/review', HumanDecisionNodeConfig>;

export type AiStudioNode =
  | TriggerNode
  | AiAgentNode
  | CliAgentNode
  | DecisionNode
  | VisualizeNode
  | HumanDecisionNode
  | ReviewNode;
