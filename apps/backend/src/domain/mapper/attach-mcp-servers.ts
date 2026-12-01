import type { BaseNode, WorkflowDefinition } from '@workflow-builder/types/workflow-execution/execution-model';

export const MCP_SERVER_NODE_TYPE = 'ai-studio/mcp-server';

/**
 * One MCP Server node as the node that uses it reads it, under `mcpNodes` in its config. `behind` are
 * the nodes drawn after the server: what answers its calls, and so works whenever it is called.
 */
type AttachedMcpServer = { nodeId: string; name: string; url: string; behind: string[] };

function textOf(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

// An MCP Server node is not a step: it is something the node pointing at it may call while it runs,
// and what the server points at in turn (the agent behind it, that agent's own servers) is how the
// server does its work, not a step either. Left in the graph the runner would execute all of them.
export function attachMcpServers(definition: WorkflowDefinition<BaseNode>): WorkflowDefinition<BaseNode> {
  const byId = new Map(definition.nodes.map((node) => [node.id, node]));
  const isServer = (nodeId: string) => byId.get(nodeId)?.type === MCP_SERVER_NODE_TYPE;
  if (!definition.nodes.some((node) => isServer(node.id))) return definition;

  const targetsOf = (nodeId: string) =>
    definition.edges.filter((edge) => edge.sourceNodeId === nodeId).map((edge) => edge.targetNodeId);

  // Everything drawn after a server, however far.
  const behindOf = (serverId: string): string[] => {
    const found = new Set<string>();
    const walk = (nodeId: string) => {
      for (const next of targetsOf(nodeId)) {
        if (next === serverId || found.has(next)) continue;
        found.add(next);
        walk(next);
      }
    };
    walk(serverId);
    return [...found];
  };

  const servers = definition.nodes.filter((node) => isServer(node.id));
  const notSteps = new Set(servers.flatMap((server) => [server.id, ...behindOf(server.id)]));

  return {
    ...definition,
    nodes: definition.nodes
      .filter((node) => !notSteps.has(node.id))
      .map((node) => {
        const mcpNodes: AttachedMcpServer[] = targetsOf(node.id)
          .filter(isServer)
          .map((serverId) => {
            const config = byId.get(serverId)!.config as Record<string, unknown>;
            return {
              nodeId: serverId,
              name: textOf(config['name']),
              url: textOf(config['url']),
              behind: behindOf(serverId),
            };
          });
        return mcpNodes.length === 0 ? node : { ...node, config: { ...(node.config as object), mcpNodes } };
      }),
    edges: definition.edges.filter((edge) => !notSteps.has(edge.sourceNodeId) && !notSteps.has(edge.targetNodeId)),
  };
}
