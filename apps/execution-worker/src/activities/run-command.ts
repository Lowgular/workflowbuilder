import { type ChildProcessWithoutNullStreams, spawn } from 'node:child_process';

import { PermanentNodeExecutionError } from '@workflow-builder/execution-core';

export type CommandResult = { exitCode: number; stdout: string; stderr: string };

export type RunCommandOptions = {
  cwd: string;
  env: NodeJS.ProcessEnv;
  stdin?: string;
  timeoutMs: number;
  signal?: AbortSignal;
  // Each chunk of stdout as it arrives, for a caller that follows the command while it runs.
  onStdout?: (chunk: string) => void;
};

const KILL_GRACE_MS = 10_000;

function cancelledError(): PermanentNodeExecutionError {
  return new PermanentNodeExecutionError('cli_agent_cancelled', 'The run was cancelled');
}

// No shell: `argv` reaches the program as written, so nothing in a prompt is ever interpreted.
export function runCommand(argv: string[], options: RunCommandOptions): Promise<CommandResult> {
  const [program, ...programArguments] = argv;

  return new Promise((resolve, reject) => {
    if (program === undefined) {
      reject(new PermanentNodeExecutionError('cli_agent_command_empty', 'The node has no command to run'));
      return;
    }
    // A run cancelled before this command's turn never starts it.
    if (options.signal?.aborted) {
      reject(cancelledError());
      return;
    }

    const missing = (message: string) =>
      new PermanentNodeExecutionError('cli_agent_command_missing', `Could not start ${program}: ${message}`);

    let child: ChildProcessWithoutNullStreams;
    try {
      child = spawn(program, programArguments, {
        cwd: options.cwd,
        env: options.env,
        stdio: 'pipe',
        // Its own process group: a CLI is often a wrapper around the process doing the work, and both must go.
        detached: true,
      });
    } catch (error) {
      reject(missing(error instanceof Error ? error.message : String(error)));
      return;
    }

    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let wasCancelled = false;

    const signalGroup = (signal: NodeJS.Signals) => {
      try {
        if (child.pid !== undefined) process.kill(-child.pid, signal);
      } catch {
        // already gone
      }
    };
    const stop = () => {
      signalGroup('SIGTERM');
      setTimeout(() => signalGroup('SIGKILL'), KILL_GRACE_MS).unref();
    };

    const timer = setTimeout(() => {
      timedOut = true;
      stop();
    }, options.timeoutMs);
    const onCancel = () => {
      wasCancelled = true;
      stop();
    };
    options.signal?.addEventListener('abort', onCancel, { once: true });
    const cleanUp = () => {
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onCancel);
    };

    child.stdout.on('data', (chunk: Buffer) => {
      const text = chunk.toString();
      stdout += text;
      options.onStdout?.(text);
    });
    child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
    // A command that exits without reading its input closes the pipe under the write.
    child.stdin.on('error', () => {});
    child.on('error', (error) => {
      cleanUp();
      reject(missing(error.message));
    });
    child.on('close', (code, closingSignal) => {
      cleanUp();
      if (wasCancelled) {
        reject(cancelledError());
        return;
      }
      if (timedOut) {
        reject(
          new PermanentNodeExecutionError(
            'cli_agent_timeout',
            `${program} ran longer than ${Math.round(options.timeoutMs / 60_000)} min`,
          ),
        );
        return;
      }
      if (code === null) {
        reject(new PermanentNodeExecutionError('cli_agent_killed', `${program} was killed by ${closingSignal}`));
        return;
      }
      resolve({ exitCode: code, stdout, stderr });
    });

    child.stdin.end(options.stdin ?? '');
  });
}
