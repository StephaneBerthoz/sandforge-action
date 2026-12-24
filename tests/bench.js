/**
 * A job of its own for each test: the folders and the variables the runner
 * gives an action, the stand-ins on the PATH and nothing else there, the main
 * step, then the post step with what the main one kept.
 */

import { spawn } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

/** Made for the run of the tests: the repository holds no key. */
export const KEY = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
}).privateKey;

/** The lines that make the key, its first and last ones aside. */
export const KEY_LINES = KEY.trim().split('\n').slice(1, -1);

export const HUB = 'ci@hub.example.com';

/** Each input of action.yml, with its default, as the runner reads them. */
export function declaredInputs() {
  const metadata = readFileSync(join(ROOT, 'action.yml'), 'utf8');
  const block = metadata.slice(metadata.indexOf('\ninputs:\n'), metadata.indexOf('\noutputs:\n'));
  return Object.fromEntries(
    block
      .split(/\n {2}(?=[a-z])/)
      .slice(1)
      .map((entry) => {
        const value = /\n {4}default: (.+)/.exec(entry)?.[1] ?? '';
        return [entry.slice(0, entry.indexOf(':')), value.replace(/^'(.*)'$/, '$1')];
      }),
  );
}

/** `name=value` lines, the last one of a name being the one kept. */
function pairs(file) {
  const lines = readFileSync(file, 'utf8').split('\n').filter(Boolean);
  return Object.fromEntries(
    lines.map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]),
  );
}

const repository = { full_name: 'acme/crm' };
export const ownPullRequest = { repository, pull_request: { head: { repo: repository } } };
export const forkPullRequest = {
  repository,
  pull_request: { head: { repo: { full_name: 'visitor/crm' } } },
};

export class Job {
  constructor({ inputs = {}, world = {}, event = ownPullRequest, env = {}, withSf = true } = {}) {
    this.root = realpathSync(mkdtempSync(join(tmpdir(), 'action-')));
    for (const name of ['temp', 'home', 'bin', 'world', 'files']) mkdirSync(this.at(name));
    mkdirSync(this.at('project', 'config'), { recursive: true });
    writeFileSync(this.at('project', 'sfdx-project.json'), '{}');
    writeFileSync(this.at('project', 'sandforge.yaml'), 'name: demo\n');
    writeFileSync(this.at('project', 'config', 'project-scratch-def.json'), '{}');

    symlinkSync(process.execPath, this.at('bin', 'node'));
    for (const program of ['npx', 'npm', ...(withSf ? ['sf'] : [])]) {
      symlinkSync(join(ROOT, 'tests', 'bin', program), this.at('bin', program));
    }
    writeFileSync(
      this.at('world', 'world.json'),
      JSON.stringify({ sessions: {}, orgs: [], ...world }),
    );
    writeFileSync(this.at('files', 'event.json'), JSON.stringify(event));

    const given = {
      ...declaredInputs(),
      'hub-client-id': 'consumer.key.of.the.app',
      'hub-jwt-key': KEY,
      'hub-username': HUB,
      ...inputs,
    };
    this.inputs = Object.fromEntries(
      Object.entries(given).map(([name, value]) => [`INPUT_${name.toUpperCase()}`, value]),
    );
    this.env = {
      PATH: this.at('bin'),
      HOME: this.at('home'),
      WORLD: this.at('world'),
      RUNNER_TEMP: this.at('temp'),
      GITHUB_WORKSPACE: this.at('project'),
      GITHUB_EVENT_NAME: 'pull_request',
      GITHUB_EVENT_PATH: this.at('files', 'event.json'),
      GITHUB_ACTOR: 'someone',
      ACTIONS_RUNTIME_TOKEN: 'a token of the runner',
      YOUR_VARIABLE: 'kept',
      ...env,
    };
  }

  at(...names) {
    return join(this.root, ...names);
  }

  /** The runner's side of a step: its files made anew, its inputs given, its signals sent. */
  async step(script, env, during) {
    const files = {};
    for (const name of ['OUTPUT', 'STATE', 'PATH']) {
      files[name] = this.at('files', `${script}-${name}`);
      writeFileSync(files[name], '');
      env[`GITHUB_${name}`] = files[name];
    }
    const started = Date.now();
    const child = spawn(process.execPath, [join(ROOT, 'src', script)], { env });
    let log = '';
    let onStderr = '';
    child.stdout.on('data', (text) => (log += text));
    child.stderr.on('data', (text) => {
      log += text;
      onStderr += text;
    });
    const ended = new Promise((resolve) => child.on('close', (code) => resolve(code)));
    // A step that hangs fails its test, and leaves nothing running.
    const guard = setTimeout(() => {
      child.kill('SIGKILL');
      this.endLeftovers();
    }, 60_000);
    await during?.(child);
    const code = await ended;
    clearTimeout(guard);
    return { code, log, onStderr, files, ms: Date.now() - started };
  }

  async main(during) {
    const step = await this.step('main.js', { ...this.env, ...this.inputs }, during);
    this.state = pairs(step.files.STATE);
    this.addedToPath = readFileSync(step.files.PATH, 'utf8').trim();
    return { ...step, outputs: pairs(step.files.OUTPUT) };
  }

  async post(env = {}, during) {
    const state = Object.fromEntries(
      Object.entries(this.state).map(([name, value]) => [`STATE_${name}`, value]),
    );
    return this.step('post.js', { ...this.env, ...this.inputs, ...state, ...env }, during);
  }

  /** Waits until a program was called with these words. */
  async called(words) {
    const end = Date.now() + 30_000;
    while (Date.now() < end && !this.calls().some((call) => call.args.join(' ').includes(words))) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }

  /** Waits until the Dev Hub has the request for the org: the call is recorded a moment before. */
  async requested() {
    const end = Date.now() + 30_000;
    while (Date.now() < end && this.world().orgs.length === 0) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }

  /** The runner's kill takes what the step had started too. */
  endLeftovers() {
    for (const { pid } of this.calls().slice(-1)) {
      try {
        process.kill(-pid, 'SIGKILL');
      } catch {
        // It had ended.
      }
    }
  }

  calls() {
    const file = this.at('world', 'calls.jsonl');
    if (!existsSync(file)) return [];
    return readFileSync(file, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  }

  /** Each call in short: the program and its first words. */
  words() {
    return this.calls().map(({ program, args }) => {
      const end = args.findIndex((arg) => arg.startsWith('--'));
      return [program, ...(end < 0 ? args : args.slice(0, Math.max(end, 1)))].join(' ');
    });
  }

  world() {
    return JSON.parse(readFileSync(this.at('world', 'world.json'), 'utf8'));
  }

  /** What a later step, or the time that passed, made of the orgs and the sessions. */
  change(fields) {
    writeFileSync(this.at('world', 'world.json'), JSON.stringify({ ...this.world(), ...fields }));
  }

  /** The files that hold a part of the key, the record of the calls aside. */
  filesWithKey() {
    const found = [];
    const walk = (folder) => {
      for (const entry of readdirSync(folder, { withFileTypes: true })) {
        const path = join(folder, entry.name);
        if (entry.isDirectory()) walk(path);
        else if (entry.isFile() && path !== this.at('world', 'calls.jsonl')) {
          const text = readFileSync(path, 'utf8');
          if (KEY_LINES.some((line) => text.includes(line))) found.push(path);
        }
      }
    };
    walk(this.root);
    return found;
  }

  remove() {
    rmSync(this.root, { recursive: true, force: true });
  }
}
