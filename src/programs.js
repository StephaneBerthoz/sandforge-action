/**
 * The programs the action runs: sf, npx, npm and node. Each is given a list
 * of arguments, never a line a shell would read.
 */

import { spawn } from 'node:child_process';
import { accessSync, constants } from 'node:fs';
import { delimiter, join } from 'node:path';
import { Refusal, Stopped } from './refusal.js';

/** How long a program told to stop has: the runner kills the step 10 seconds after a cancel. */
const GRACE_MS = 3_000;

let running;
let stopped = false;

/** Ends a program and all it started: each runs in a process group of its own. */
function end(child) {
  const signal = (name) => {
    try {
      process.kill(-child.pid, name);
    } catch {
      // It ended by itself.
    }
  };
  signal('SIGTERM');
  setTimeout(() => signal('SIGKILL'), GRACE_MS).unref();
}

/**
 * A cancelled job sends its signal to this process alone. The program under
 * way is ended too and none is started after it, so each `finally` on the way
 * out runs before the runner's kill.
 */
export function listenForStops() {
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    process.on(signal, () => {
      stopped = true;
      if (running) end(running);
    });
  }
}

/**
 * The environment of a program: the step's, without what the runner gave this
 * action alone, its inputs, the key among them, its state, its files and its
 * tokens.
 */
function environment() {
  const own = /^(?:INPUT_|STATE_|ACTIONS_)|^GITHUB_(?:OUTPUT|STATE|ENV|PATH|STEP_SUMMARY)$/;
  return Object.fromEntries(Object.entries(process.env).filter(([name]) => !own.test(name)));
}

export function isOnPath(program) {
  return (process.env.PATH ?? '').split(delimiter).some((folder) => {
    try {
      accessSync(join(folder, program), constants.X_OK);
      return true;
    } catch {
      return false;
    }
  });
}

/**
 * Runs a program to its end. With `show`, what it prints goes to the log;
 * without, it is given back, for the caller to say what matters of it. With
 * `show: 'stderr'`, the log has its lines, and the caller the answer it
 * printed on stdout.
 *
 * @returns {Promise<{ code: number | null, out: string, err: string, late: boolean }>}
 */
export function run(program, args, { cwd, minutes, show = false }) {
  if (stopped) return Promise.reject(new Stopped());
  return new Promise((resolve, reject) => {
    const child = spawn(program, args, {
      cwd,
      env: environment(),
      detached: true,
      // All it shows goes to stdout: the runner reads the lines of stderr ahead
      // of the one on stdout that tells it to obey none of them.
      stdio: ['ignore', show === true ? 1 : 'pipe', show ? 1 : 'pipe'],
    });
    running = child;
    let out = '';
    let err = '';
    let late = false;
    child.stdout?.setEncoding('utf8').on('data', (text) => (out += text));
    child.stderr?.setEncoding('utf8').on('data', (text) => (err += text));
    const timer = setTimeout(() => {
      late = true;
      end(child);
    }, minutes * 60_000);
    const over = () => {
      clearTimeout(timer);
      running = undefined;
    };
    child.on('error', (failure) => {
      over();
      reject(
        failure.code !== 'ENOENT'
          ? failure
          : new Refusal(
              program === 'sf'
                ? 'sf is gone from this runner'
                : `${program} is not on this runner: add a step with actions/setup-node before this one.`,
            ),
      );
    });
    child.on('close', (code) => {
      over();
      if (stopped) reject(new Stopped());
      else resolve({ code, out, err, late });
    });
  });
}
