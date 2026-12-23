/**
 * What GitHub's runner and an action say to each other: variables it sets,
 * files it names, and lines of the log it reads.
 */

import { randomUUID } from 'node:crypto';
import { appendFileSync } from 'node:fs';
import { Refusal } from './refusal.js';

/** The variable the runner puts an input in: upper case, its hyphens kept. */
const variableOf = (name) => `INPUT_${name.toUpperCase()}`;

export function input(name) {
  return (process.env[variableOf(name)] ?? '').trim();
}

/** An input that no program started from here finds in its environment, and no line of the log shows. */
export function secretInput(name) {
  const value = input(name);
  delete process.env[variableOf(name)];
  if (value) mask(value);
  return value;
}

/** What the main step kept for the post step. */
export function savedState(name) {
  return process.env[`STATE_${name}`] ?? '';
}

function append(variable, line) {
  const file = process.env[variable];
  if (!file) throw new Refusal(`${variable} is not set: this program runs as a GitHub Action.`);
  appendFileSync(file, `${line}\n`);
}

function pair(name, value) {
  // A line break would let a value write a line of its own.
  if (/[\r\n]/.test(value)) throw new Error(`${name} holds a line break`);
  return `${name}=${value}`;
}

export function setOutput(name, value) {
  append('GITHUB_OUTPUT', pair(name, value));
}

export function saveState(name, value) {
  append('GITHUB_STATE', pair(name, value));
}

/** Puts a folder on the PATH of this step and of those after it. */
export function addToPath(folder) {
  append('GITHUB_PATH', folder);
  process.env.PATH = `${folder}:${process.env.PATH ?? ''}`;
}

export function say(line) {
  process.stdout.write(`${line}\n`);
}

function command(name, text) {
  const data = text.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
  say(`::${name}::${data}`);
}

export const notice = (text) => command('notice', text);
export const warning = (text) => command('warning', text);
export const error = (text) => command('error', text);

/** The runner hides the value from the log, and each line of it. */
export const mask = (secret) => command('add-mask', secret);

/**
 * Runs `work` with its lines folded under a title. What a program prints is
 * shown and never obeyed: the runner reads no command in it.
 */
export async function group(title, work) {
  const token = randomUUID();
  say(`::group::${title}`);
  say(`::stop-commands::${token}`);
  try {
    return await work();
  } finally {
    // On a line of its own, whatever the last line of the program ended with.
    say(`\n::${token}::`);
    say('::endgroup::');
  }
}
