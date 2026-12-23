/**
 * The private key of the Dev Hub's app. This action puts it on disk only while
 * sf signs in with it, in a folder of its own, and nowhere else: not on a
 * command line, not in the environment of a program it starts, not in an
 * output nor a state. The runner puts it in the environment of the action
 * itself, at its start and at the end of the job.
 */

import { createPrivateKey } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Refusal } from './refusal.js';

/** The key as sf reads it, or a refusal, which never quotes it. */
export function readKey(text) {
  const pem = `${text.replace(/\r\n?/g, '\n').trim()}\n`;
  let type;
  try {
    type = createPrivateKey(pem).asymmetricKeyType;
  } catch (err) {
    throw new Refusal(
      err.code === 'ERR_MISSING_PASSPHRASE'
        ? 'hub-jwt-key asks for a passphrase, which sf cannot give. Store the key without one: openssl rsa -in server.key -out plain.key'
        : 'hub-jwt-key is not a private key. Store the whole server.key file in the secret, its BEGIN and END lines included.',
    );
  }
  if (type !== 'rsa') {
    throw new Refusal(`hub-jwt-key is a key of type ${type}: Salesforce takes an RSA key.`);
  }
  return pem;
}

export function removeKeyFolder(folder) {
  rmSync(folder, { recursive: true, force: true });
}

/**
 * Runs `use` with the path of a file that holds the key, and removes the file
 * whatever `use` came to. `tell` is given its folder before the key goes in,
 * for the post step to remove what a step killed outright could not.
 */
export async function withKeyFile(key, temp, use, tell = () => {}) {
  // Made for this user alone, 0700.
  const folder = mkdtempSync(join(temp, 'hub-key-'));
  try {
    tell(folder);
    const file = join(folder, 'hub.key');
    writeFileSync(file, key, { mode: 0o600, flag: 'wx' });
    return await use(file);
  } finally {
    removeKeyFolder(folder);
  }
}
