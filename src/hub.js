/** What is asked of the Dev Hub, and of the new org, through sf. */

import { setTimeout as pause } from 'node:timers/promises';
import { run } from './programs.js';
import { Refusal } from './refusal.js';

/** How long the Dev Hub has to finish an org, past which its creation fails. */
const CREATE_MINUTES = 20;

/** One sf command, its JSON answer read. The answer stays out of the log: only `why` is said. */
async function sf(args, { cwd, minutes }) {
  const { code, out, err, late } = await run('sf', [...args, '--json'], { cwd, minutes });
  let answer;
  try {
    answer = JSON.parse(out);
  } catch {
    // Said below: sf ended without an answer.
  }
  if (code === 0 && answer) return { ok: true, result: answer.result };
  const command = `sf ${args.slice(0, 3).join(' ')}`;
  if (late) return { ok: false, why: `${command} took too long to answer` };
  const said = err.trim().split('\n').slice(0, 5).join('\n') || 'it printed nothing';
  const why = answer?.message ?? `${command} ended with exit code ${code} and no answer: ${said}`;
  return { ok: false, why, name: answer?.name, advice: answer?.actions, result: answer?.result };
}

export async function signIn(hub, keyFile, { cwd, minutes = 3 }) {
  return sf(
    [
      ...['org', 'login', 'jwt'],
      ...['--client-id', hub.clientId],
      ...['--jwt-key-file', keyFile],
      ...['--username', hub.username],
      ...['--instance-url', hub.instanceUrl],
    ],
    { cwd, minutes },
  );
}

/**
 * sf forgets the session of an org. It asks nothing of the org.
 *
 * @returns {Promise<{ why?: string }>} Why sf may still hold it, when it may.
 */
export async function signOut(username, cwd) {
  const args = ['org', 'logout', '--target-org', username, '--no-prompt'];
  const { ok, why, name } = await sf(args, { cwd, minutes: 0.5 });
  return ok || name === 'NoAuthFoundForTargetOrgError' ? {} : { why };
}

/**
 * Asks the Dev Hub for the org, by a username chosen here: the post step finds
 * it by that name even when this one was cut before sf answered.
 *
 * @returns {Promise<{ username: string, orgId: string }>}
 */
export async function createScratchOrg(
  { hubUsername, username, definitionFile, alias, days },
  cwd,
) {
  const answer = await sf(
    [
      ...['org', 'create', 'scratch'],
      ...['--definition-file', definitionFile],
      ...['--target-dev-hub', hubUsername],
      ...['--username', username],
      ...['--alias', alias],
      ...['--duration-days', String(days)],
      ...['--wait', String(CREATE_MINUTES)],
    ],
    { cwd, minutes: CREATE_MINUTES + 5 },
  );
  if (answer.ok) return { username: answer.result?.username, orgId: answer.result?.orgId };
  if (/LIMIT_EXCEEDED|scratch org (?:signup )?limit/i.test(`${answer.name ?? ''} ${answer.why}`)) {
    throw new Refusal(
      `The Dev Hub has no place left for a scratch org (${answer.why}). Delete one in its Active Scratch Orgs, or wait until one expires; the daily count is over the last 24 hours. Then run the job again.`,
    );
  }
  const advice = (answer.advice ?? []).map((line) => `\n${line}`).join('');
  throw new Refusal(`The scratch org was not created: ${answer.why}${advice}`);
}

/**
 * Refuses to go on unless the org that answers to the username is the one just
 * created. A scratch org says it is a sandbox; a production org never does.
 */
export async function refuseAnotherOrg({ username, orgId }, cwd) {
  const answer = await sf(
    [
      ...['data', 'query', '--target-org', username],
      ...['--query', 'SELECT Id, IsSandbox FROM Organization'],
    ],
    { cwd, minutes: 3 },
  );
  if (!answer.ok) {
    throw new Refusal(
      `${username} did not say what org it is (${answer.why}). Nothing was written to it.`,
    );
  }
  const org = answer.result?.records?.[0];
  if (org?.IsSandbox !== true) {
    throw new Refusal(
      `${username} is no scratch org: its Organization record does not say it is a sandbox. Nothing was written to it.`,
    );
  }
  // sf gives an Id in 15 characters or 18, the last three a checksum.
  if (!orgId || org.Id?.slice(0, 15) !== orgId.slice(0, 15)) {
    throw new Refusal(
      `${username} leads to another org than the one just created. Nothing was written to it.`,
    );
  }
}

/**
 * Gives the admin of the new org, the user everything runs as, permission sets
 * it has: a field deployed to an org is hidden from that admin until one of
 * them, or a profile, shows it.
 */
export async function givePermissionSets(username, names, cwd) {
  const answer = await sf(
    [
      ...['org', 'assign', 'permset', '--target-org', username],
      ...names.flatMap((name) => ['--name', name]),
    ],
    { cwd, minutes: 10 },
  );
  if (answer.ok) return;
  // sf goes through them all, and its answer has the outcome of each.
  const given = (answer.result?.successes ?? []).map(({ value }) => value);
  const missing = names.filter((name) => !given.includes(name));
  const why = (answer.result?.failures ?? []).map(({ message }) => message).join(' ');
  throw new Refusal(
    `The admin of the org did not get ${missing.join(', ')} (${why || answer.why}). permission-sets takes the API names of permission sets the org has, such as those your project deploys. No data was written.`,
  );
}

/** The id of the org's record in the Dev Hub, whether it is still being made, or why neither is known. */
async function lookUp(hubUsername, username, { cwd, minutes }) {
  const ask = (soql) =>
    sf(['data', 'query', '--target-org', hubUsername, '--query', soql], { cwd, minutes });
  // The query sf itself finds the org to delete by.
  const active = await ask(`SELECT Id FROM ActiveScratchOrg WHERE SignupUsername = '${username}'`);
  if (!active.ok) return { failed: true, why: active.why };
  const id = active.result?.records?.[0]?.Id;
  if (id) return { id };
  const asked = await ask(
    "SELECT Username, SignupUsername FROM ScratchOrgInfo WHERE Status IN ('New', 'Creating') AND CreatedDate = LAST_N_DAYS:1",
  );
  if (!asked.ok) return { failed: true, why: asked.why };
  const making = (asked.result?.records ?? []).map((row) =>
    [row.Username, row.SignupUsername].filter(Boolean).map((name) => name.toLowerCase()),
  );
  if (making.some((names) => names.includes(username.toLowerCase()))) {
    return { why: 'the Dev Hub was still creating it' };
  }
  // Some Dev Hubs show no name of an org until it is made: it may be this one.
  if (making.some((names) => names.length === 0)) {
    return { why: 'the Dev Hub was still creating an org, and did not say which' };
  }
  return { absent: true };
}

/**
 * Deletes the org, waiting for the Dev Hub to finish one a cancelled job left
 * in the making. Whatever fails is tried again until the deadline.
 *
 * `signInAgain` signs in with the key. It is called only once the session sf
 * holds from the start of the job failed: the key stays out of the disk else.
 *
 * @returns {Promise<{ deleted?: true, absent?: true, why?: string }>} Why it
 *   may still be there, when it may.
 */
export async function deleteScratchOrg(
  { hubUsername, username },
  { cwd, deadline, seconds = 5, signInAgain },
) {
  // The last command started before the deadline ends soon after it.
  const minutes = () => Math.min(0.75, Math.max(0.1, (deadline - Date.now()) / 60_000));
  let signedInAgain = false;
  let absent = 0;
  let why = 'the Dev Hub was not asked in time';
  while (Date.now() < deadline) {
    const seen = await lookUp(hubUsername, username, { cwd, minutes: minutes() });
    // A request sent as the job was cut shows a moment later: one look is not enough.
    if (seen.absent && ++absent === 2) return { absent: true };
    if (!seen.absent) absent = 0;
    if (seen.why) why = seen.why;
    if (seen.failed && !signedInAgain) {
      const session = await signInAgain(minutes());
      signedInAgain = session.ok;
      if (signedInAgain) continue;
      why = session.why ?? why;
    }
    if (seen.id) {
      const gone = await sf(
        [
          ...['data', 'delete', 'record', '--target-org', hubUsername],
          ...['--sobject', 'ActiveScratchOrg', '--record-id', seen.id],
        ],
        { cwd, minutes: minutes() },
      );
      if (gone.ok) return { deleted: true };
      why = gone.why;
    }
    await pause(seconds * 1000);
  }
  return { why };
}
