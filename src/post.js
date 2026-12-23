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

async function post() {
  const left = savedState('key-folder');
  if (left) removeKeyFolder(left);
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
    if (hub.username) await signOut(hub.username, temp);
    return;
  }
  const days = savedState('days') === '1' ? 'one day' : `${savedState('days')} days`;

  if (savedState('keep') === 'true') {
    await signOut(hub.username, temp);
    notice(
      `The scratch org ${username} is kept. Salesforce deletes it ${days} after its creation.`,
    );
    return;
  }

  // An input read again as empty leaves the session of the main step, good for a while.
  const signInAgain = async (minutes) =>
    key
      ? withKeyFile(readKey(key), temp, (file) => signIn(hub, file, { cwd: temp, minutes }))
      : { ok: true };
  const end = await deleteScratchOrg(
    { hubUsername: hub.username, username },
    { cwd: temp, deadline: Date.now() + DELETE_MS, signInAgain },
  ).catch((err) => ({ why: err.message }));
  await signOut(username, temp);
  await signOut(hub.username, temp);
  if (end.deleted) {
    say(`Deleted the scratch org ${username}.`);
  } else if (end.absent) {
    say(`The Dev Hub holds no scratch org ${username}: there is nothing to delete.`);
  } else {
    warning(
      `The scratch org ${username} may still be there: ${end.why}. Delete it in the Active Scratch Orgs of your Dev Hub; else Salesforce does ${days} after its creation, and it takes a place until then.`,
    );
  }
}

listenForStops();
try {
  await post();
} catch (err) {
  warning(`The end of the job was not cleaned up whole: ${err.message}`);
}
