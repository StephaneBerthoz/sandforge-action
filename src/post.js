/**
 * After the job, whatever it came to: the scratch org is deleted, sf's
 * sessions are closed, and the key a killed step left is removed.
 */

import { deleteScratchOrg, signIn, signOut } from './hub.js';
import { readKey, removeKeyFolder, withKeyFile } from './key.js';
import { listenForStops } from './programs.js';
import { notice, savedState, say, secretInput, warning } from './runner.js';

/** A cancelled job is ended for good five minutes after the cancel: this leaves time to say how it went. */
const DELETE_MS = 3 * 60_000;

/** Closes sf's sessions, whatever becomes of each, and says which it may still hold. */
async function closeSessions(usernames, cwd) {
  const open = [];
  for (const username of usernames) {
    const { why } = await signOut(username, cwd).catch((err) => ({ why: err.message }));
    if (why) open.push(`${username} (${why})`);
  }
  if (open.length > 0) {
    warning(
      `sf may still hold a session: ${open.join(', ')}. On a runner you keep, close it with sf org logout --target-org <username>.`,
    );
  }
}

async function post() {
  const left = savedState('key-folder');
  try {
    if (left) removeKeyFolder(left);
  } catch (err) {
    warning(`The key file of the cancelled step was not removed: ${err.message}`);
  }
  const clientId = secretInput('hub-client-id');
  const key = secretInput('hub-jwt-key');

  const username = savedState('username');
  const temp = process.env.RUNNER_TEMP;
  const hub = {
    clientId,
    username: savedState('hub-username'),
    instanceUrl: savedState('hub-instance-url'),
  };
  if (hub.username) process.env.PATH = savedState('path');
  if (!username) {
    say('No scratch org was asked for: there is nothing to delete.');
    // The step may have been cut as sf signed in.
    if (hub.username) await closeSessions([hub.username], temp);
    return;
  }
  const days = savedState('days') === '1' ? 'one day' : `${savedState('days')} days`;

  if (savedState('keep') === 'true') {
    notice(
      `The scratch org ${username} is kept. Salesforce deletes it ${days} after its creation.`,
    );
    await closeSessions([hub.username], temp);
    return;
  }

  // Named before anything is tried: a runner that dies here leaves its name in the log.
  say(`Deleting the scratch org ${username}.`);
  // Asked for only when sf's session fails. With the input read again as empty, that session is all there is.
  const signInAgain = async (minutes) =>
    key
      ? withKeyFile(readKey(key), temp, (file) => signIn(hub, file, { cwd: temp, minutes }))
      : { ok: false };
  const end = await deleteScratchOrg(
    { hubUsername: hub.username, username },
    { cwd: temp, deadline: Date.now() + DELETE_MS, signInAgain },
  ).catch((err) => ({ why: err.message }));
  // Said before the sessions are closed, which can fail as well.
  if (end.deleted) {
    say(`Deleted the scratch org ${username}.`);
  } else if (end.absent) {
    say(`The Dev Hub holds no scratch org ${username}: there is nothing to delete.`);
  } else {
    warning(
      `The scratch org ${username} may still be there: ${end.why.replace(/\.$/, '')}. Delete it in the Active Scratch Orgs of your Dev Hub; else Salesforce does ${days} after its creation, and it takes a place until then.`,
    );
  }
  await closeSessions([username, hub.username], temp);
}

listenForStops();
try {
  await post();
} catch (err) {
  warning(`The end of the job was not cleaned up whole: ${err.message}`);
}
