import { describe, expect, it } from 'vitest';

import { attachMcpServers } from './attach-mcp-servers';

const agent = (id: string) => ({ id, type: 'ai-studio/cli-agent', config: { workspace: `agents/${id}` } });
const server = (id: string, name: string) => ({
  id,
  type: 'ai-studio/mcp-server',
  config: { name, url: ` http://127.0.0.1/${name} ` },
});
const edge = (sourceNodeId: string, targetNodeId: string) => ({
  id: `${sourceNodeId}-${targetNodeId}`,
  sourceNodeId,
  targetNodeId,
});
const trigger = { id: 'trigger', type: 'ai-studio/trigger', config: {} };

describe('attachMcpServers', () => {
  it('leaves a workflow without MCP Server nodes as it is', () => {
    const definition = { workflowId: 'wf', nodes: [trigger, agent('tester')], edges: [edge('trigger', 'tester')] };
    expect(attachMcpServers(definition)).toBe(definition);
  });

  it('moves a server into the config of the node pointing at it', () => {
    const result = attachMcpServers({
      workflowId: 'wf',
      nodes: [trigger, agent('tester'), server('rest', 'magnolia-rest')],
      edges: [edge('trigger', 'tester'), edge('tester', 'rest')],
    });

    expect(result.nodes).toStrictEqual([
      trigger,
      {
        ...agent('tester'),
        config: {
          workspace: 'agents/tester',
          mcpNodes: [{ nodeId: 'rest', name: 'magnolia-rest', url: 'http://127.0.0.1/magnolia-rest', behind: [] }],
        },
      },
    ]);
    expect(result.edges).toStrictEqual([edge('trigger', 'tester')]);
  });

  it('takes what a server points at out of the run and names it as behind the server', () => {
    const result = attachMcpServers({
      workflowId: 'wf',
      nodes: [
        trigger,
        agent('tester'),
        server('web', 'magnolia-web'),
        agent('web-agent'),
        server('browser', 'dev-browser'),
      ],
      edges: [edge('trigger', 'tester'), edge('tester', 'web'), edge('web', 'web-agent'), edge('web-agent', 'browser')],
    });

    expect(result.nodes.map((node) => node.id)).toStrictEqual(['trigger', 'tester']);
    expect((result.nodes[1]!.config as { mcpNodes: unknown }).mcpNodes).toStrictEqual([
      { nodeId: 'web', name: 'magnolia-web', url: 'http://127.0.0.1/magnolia-web', behind: ['web-agent', 'browser'] },
    ]);
    expect(result.edges).toStrictEqual([edge('trigger', 'tester')]);
  });

  it('drops a server nothing points at', () => {
    const result = attachMcpServers({ workflowId: 'wf', nodes: [agent('tester'), server('unused', 'x')], edges: [] });
    expect(result.nodes).toStrictEqual([agent('tester')]);
  });
});
