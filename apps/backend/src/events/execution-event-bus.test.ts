import { expect, test, vi } from 'vitest';

import { subscribe, subscribeToNodeActivity } from './execution-event-bus';

const listener = vi.hoisted(() => ({
  notify: (() => {}) as (executionId: string) => void,
  notifyActivity: (() => {}) as (payload: string) => void,
}));

vi.mock('../env', () => ({ env: { DATABASE_URL: 'postgresql://unused' } }));
vi.mock('postgres', () => ({
  default: () => ({
    listen: async (channel: string, onNotify: (payload: string) => void) => {
      if (channel === 'execution_events') listener.notify = onNotify;
      else listener.notifyActivity = onNotify;
    },
  }),
}));

test('a late second unsubscribe of a closed stream leaves a newer stream on the same run subscribed', async () => {
  const unsubscribeClosed = await subscribe('run-1', () => {});
  unsubscribeClosed();
  const reopened = vi.fn();
  await subscribe('run-1', reopened);

  unsubscribeClosed();
  listener.notify('run-1');

  expect(reopened).toHaveBeenCalledWith('run-1');
});

test('node activity reaches the streams of its own run and a malformed one reaches none', async () => {
  const mine = vi.fn();
  const other = vi.fn();
  await subscribeToNodeActivity('run-2', mine);
  await subscribeToNodeActivity('run-3', other);

  listener.notifyActivity('not json');
  listener.notifyActivity(JSON.stringify({ executionId: 'run-2', nodeId: 'browser', status: 'paused' }));
  listener.notifyActivity(JSON.stringify({ executionId: 'run-2', nodeId: 'browser', status: 'running' }));

  expect(mine).toHaveBeenCalledExactlyOnceWith({ executionId: 'run-2', nodeId: 'browser', status: 'running' });
  expect(other).not.toHaveBeenCalled();
});
