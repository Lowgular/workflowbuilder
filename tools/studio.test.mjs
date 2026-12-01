import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { agentsRootOf, databaseUrlOf, parseArguments, triggerPayloadOf, workflowOf } from './studio.mjs';

describe('parseArguments', () => {
  it('reads the command, the workflow file and the flags', () => {
    assert.deepEqual(parseArguments(['up', 'flow.json', '--run', '--no-open', '--agents-root', '../agents']), {
      command: 'up',
      workflow: 'flow.json',
      agentsRoot: '../agents',
      run: true,
      open: false,
      infra: true,
    });
  });

  it('refuses an unknown command, an unknown option and a run without a workflow', () => {
    assert.throws(() => parseArguments(['start']));
    assert.throws(() => parseArguments(['up', '--watch']));
    assert.throws(() => parseArguments(['up', '--run']));
    assert.throws(() => parseArguments(['load']));
  });
});

describe('agentsRootOf', () => {
  const root = '/repos/workflowbuilder';

  it('prefers the option, then AGENTS_ROOT', () => {
    assert.equal(
      agentsRootOf({ agentsRoot: 'agents' }, { AGENTS_ROOT: '/env' }, '/repos/mine', root),
      '/repos/mine/agents',
    );
    assert.equal(agentsRootOf({}, { AGENTS_ROOT: '/env' }, '/repos/mine', root), '/env');
  });

  it('falls back to the folder it was started from, unless that is this repo', () => {
    assert.equal(agentsRootOf({}, {}, '/repos/mine', root), '/repos/mine');
    assert.equal(agentsRootOf({}, {}, root, root), undefined);
    assert.equal(agentsRootOf({}, {}, `${root}/apps`, root), undefined);
  });
});

describe('workflowOf', () => {
  const nodes = [{ id: 'a' }];
  const edges = [];

  it("reads the editor's export, a bare diagram and a backend record", () => {
    const expected = { nodes, edges };
    assert.deepEqual(workflowOf({ name: 'Mine', diagram: { nodes, edges, viewport: {} } }, 'x.json'), {
      name: 'Mine',
      draftJson: expected,
    });
    assert.deepEqual(workflowOf({ nodes, edges }, '/flows/tester.json'), { name: 'tester', draftJson: expected });
    assert.deepEqual(workflowOf({ name: 'Kept', draftJson: { nodes, edges } }, 'x.json').draftJson, expected);
  });

  it('refuses a file without nodes and edges', () => {
    assert.throws(() => workflowOf({ nodes: [] }, 'x.json'), /no nodes and edges/);
  });
});

describe('triggerPayloadOf', () => {
  it("takes the start node's input", () => {
    const draft = { nodes: [{ data: {} }, { data: { isStartNode: true, properties: { inputPrompt: 'a story' } } }] };
    assert.deepEqual(triggerPayloadOf(draft), { input: 'a story' });
    assert.deepEqual(triggerPayloadOf({ nodes: [] }), {});
  });
});

describe('databaseUrlOf', () => {
  it('follows WB_DB_PORT unless DATABASE_URL is already set', () => {
    assert.deepEqual(databaseUrlOf({}), {});
    assert.deepEqual(databaseUrlOf({ WB_DB_PORT: '5434' }), {
      DATABASE_URL: 'postgresql://wb:wb@127.0.0.1:5434/workflow_builder',
    });
    assert.deepEqual(databaseUrlOf({ WB_DB_PORT: '5434', DATABASE_URL: 'postgresql://elsewhere' }), {});
  });
});
