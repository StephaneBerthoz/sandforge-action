/**
 * What the stand-ins for sf, npx and npm share: the orgs, as one file, and a
 * list of the calls. A call is recorded with what it could see: its folder,
 * its environment, and the key file it was given.
 */

import { appendFileSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const folder = process.env.WORLD;

export const readWorld = () => JSON.parse(readFileSync(join(folder, 'world.json'), 'utf8'));
/** Written beside, then put in place: a test reads it while a program runs. */
export function writeWorld(world) {
  const beside = join(folder, `world.${process.pid}.json`);
  writeFileSync(beside, JSON.stringify(world));
  renameSync(beside, join(folder, 'world.json'));
}

/** The file a flag names, as the system shows it now. */
function shown(file) {
  try {
    return {
      mode: (statSync(file).mode & 0o777).toString(8),
      folderMode: (statSync(dirname(file)).mode & 0o777).toString(8),
      text: readFileSync(file, 'utf8'),
    };
  } catch {
    return undefined;
  }
}

export function record(program, args) {
  const world = readWorld();
  // The key file of the login, looked for at each later call too.
  const at = args.indexOf('--jwt-key-file');
  if (at >= 0) {
    world.keyFile = args[at + 1];
    writeWorld(world);
  }
  const line = {
    program,
    pid: process.pid,
    args,
    cwd: process.cwd(),
    env: process.env,
    key: world.keyFile ? shown(world.keyFile) : undefined,
  };
  appendFileSync(join(folder, 'calls.jsonl'), `${JSON.stringify(line)}\n`);
}

/**
 * The flags after the command's words, refused when the program has no such
 * flag. One known as a `list` may be given more than once.
 */
export function flagsOf(args, known) {
  const flags = {};
  for (let i = 0; i < args.length; i += 1) {
    const name = args[i];
    if (!(name in known)) return { unknown: name };
    if (known[name] === 'value') flags[name] = args[(i += 1)];
    else if (known[name] === 'list') (flags[name] ??= []).push(args[(i += 1)]);
    else flags[name] = true;
  }
  return { flags };
}
