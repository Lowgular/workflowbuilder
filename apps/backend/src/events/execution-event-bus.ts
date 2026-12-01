// Global LISTEN/NOTIFY dispatcher — one PG listener, many SSE subscribers
import postgres from 'postgres';

import { env } from '../env';

type Subscriber = (executionId: string) => void;

const subscribers = new Map<string, Set<Subscriber>>();

const listenSql = postgres(env.DATABASE_URL);

let listening = false;

async function ensureListening() {
  if (listening) return;
  listening = true;

  await listenSql.listen('execution_events', (executionId) => {
    const subs = subscribers.get(executionId);
    if (!subs) return;
    for (const callback of subs) {
      callback(executionId);
    }
  });

  await listenSql.listen(NODE_ACTIVITY_CHANNEL, (payload) => {
    const activity = parseNodeActivity(payload);
    if (!activity) return;
    for (const callback of activitySubscribers.get(activity.executionId) ?? []) {
      callback(activity);
    }
  });
}

// What a node is doing inside its step, as the worker reports it while the step runs: an agent calling
// an MCP server. Live only, never stored: the run's history is the numbered events, and this is not one.
export type NodeActivity = { executionId: string; nodeId: string; status: 'running' | 'completed' };

type ActivitySubscriber = (activity: NodeActivity) => void;

const NODE_ACTIVITY_CHANNEL = 'node_activity';
const activitySubscribers = new Map<string, Set<ActivitySubscriber>>();

export function parseNodeActivity(payload: string): NodeActivity | undefined {
  try {
    const { executionId, nodeId, status } = JSON.parse(payload) as Record<string, unknown>;
    if (typeof executionId !== 'string' || typeof nodeId !== 'string') return undefined;
    if (status !== 'running' && status !== 'completed') return undefined;
    return { executionId, nodeId, status };
  } catch {
    return undefined;
  }
}

export async function subscribeToNodeActivity(executionId: string, callback: ActivitySubscriber): Promise<() => void> {
  await ensureListening();

  const subs = activitySubscribers.get(executionId) ?? new Set();
  activitySubscribers.set(executionId, subs);
  subs.add(callback);

  return () => {
    subs.delete(callback);
    if (subs.size === 0 && activitySubscribers.get(executionId) === subs) {
      activitySubscribers.delete(executionId);
    }
  };
}

export async function subscribe(executionId: string, callback: Subscriber): Promise<() => void> {
  await ensureListening();

  let subs = subscribers.get(executionId);
  if (!subs) {
    subs = new Set();
    subscribers.set(executionId, subs);
  }
  subs.add(callback);

  return () => {
    subs!.delete(callback);
    // A stream's cleanup can run twice; by then a newer stream may own a fresh set under this id.
    if (subs!.size === 0 && subscribers.get(executionId) === subs) {
      subscribers.delete(executionId);
    }
  };
}
