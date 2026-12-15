/**
 * Running a docx pipeline script.
 *
 * Its own module because both the pipeline (export) and the template store
 * (extract style) need it, and letting either own it made them import each
 * other. Nothing here knows what the script does - it spawns, collects output,
 * and hands back a kill switch.
 */
import { spawn } from 'node:child_process';

export interface RunResult {
  stdout: string;
  stderr: string;
  exitCode: number;
  /** Killed by us (abort or timeout) rather than exiting on its own. */
  killed?: boolean;
  timedOut?: boolean;
}

/**
 * Run a docx pipeline script through the host's own Node.
 *
 * `onStart` hands the caller a kill switch: the export dialog needs to abort a
 * run, and only the owner of the child process can do that.
 */
export function runScript(
  args: string[],
  cwd?: string,
  onStart?: (kill: () => void) => void
): Promise<RunResult> {
  return new Promise(resolve => {
    const child = spawn(process.execPath, args, { cwd, windowsHide: true });
    let stdout = '';
    let stderr = '';
    let killed = false;
    child.stdout.on('data', chunk => {
      stdout += String(chunk);
    });
    child.stderr.on('data', chunk => {
      stderr += String(chunk);
    });
    onStart?.(() => {
      killed = true;
      child.kill();
    });
    child.on('error', error => {
      onStart?.(() => {});
      resolve({ stdout, stderr: String(error), exitCode: -1 });
    });
    child.on('close', code => resolve({ stdout, stderr, exitCode: code ?? -1, killed }));
  });
}