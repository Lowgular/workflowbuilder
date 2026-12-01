import { Context } from '@temporalio/activity';

// How soon a cancelled run reaches a working command. The worker's heartbeat throttle is set to match (worker.ts).
export const CANCELLATION_HEARTBEAT_MS = 5000;

/**
 * Runs `work` with a signal that aborts once the run this activity belongs to is cancelled or gone.
 * Temporal tells an activity so only in answer to a heartbeat, so one is sent for as long as `work` runs.
 * Outside an activity (a unit test) there is nothing to cancel, and `work` gets no signal.
 */
export async function withRunCancellation<T>(work: (signal?: AbortSignal) => Promise<T>): Promise<T> {
  let context: Context;
  try {
    context = Context.current();
  } catch {
    return work();
  }

  const heartbeat = setInterval(() => context.heartbeat(), CANCELLATION_HEARTBEAT_MS);
  try {
    return await work(context.cancellationSignal);
  } finally {
    clearInterval(heartbeat);
  }
}
