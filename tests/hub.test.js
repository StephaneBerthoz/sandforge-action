import assert from 'node:assert/strict';
import { after, it } from 'node:test';
import { deleteScratchOrg } from '../src/hub.js';
import { HUB, Job } from './bench.js';

const username = 'sandforge-ci-0123456789abcdef01234567@example.com';
const org = { id: '2SR000000000001AAA', username, status: 'Active' };
const jobs = [];

/** Deletes the org of a world of its own, in little time. */
async function deleteIn(world, { signInAgain = async () => ({ ok: true }), ms = 1_500 } = {}) {
  const j = new Job({ world: { sessions: { [HUB]: {} }, orgs: [], ...world } });
  jobs.push(j);
  Object.assign(process.env, { PATH: j.env.PATH, WORLD: j.env.WORLD });
  const end = await deleteScratchOrg(
    { hubUsername: HUB, username },
    { cwd: j.at('temp'), deadline: Date.now() + ms, seconds: 0.05, signInAgain },
  );
  return { end, j };
}

after(() => {
  for (const j of jobs) j.remove();
});

it('deletes the org of that username alone', async () => {
  const other = { ...org, id: '2SR000000000002AAA', username: 'someone@example.com' };
  const { end, j } = await deleteIn({ orgs: [other, org] });
  assert.deepEqual(end, { deleted: true });
  assert.deepEqual(j.world().orgs, [other]);
});

it('waits for an org the Dev Hub is still making, then deletes it', async () => {
  const { end, j } = await deleteIn({ orgs: [{ ...org, status: 'Creating' }] });
  assert.deepEqual(end, { deleted: true });
  assert.deepEqual(j.world().orgs, []);
});

it('says there is none only once the Dev Hub said so twice', async () => {
  const { end, j } = await deleteIn({});
  assert.deepEqual(end, { absent: true });
  assert.equal(j.calls().filter((call) => /ActiveScratchOrg/.test(call.args.join(' '))).length, 2);
});

it('never takes a Dev Hub that does not answer for one that holds no org', async () => {
  const { end } = await deleteIn({ orgs: [org], queriesRefused: true });
  assert.deepEqual(end, { why: "sObject type 'ActiveScratchOrg' is not supported." });
});

it('signs in again after a login that failed', async () => {
  let asked = 0;
  const signInAgain = async () =>
    (asked += 1) < 3 ? { ok: false, why: 'no answer' } : { ok: true };
  const { end } = await deleteIn({ orgs: [org] }, { signInAgain, ms: 5_000 });
  assert.equal(asked, 3);
  assert.deepEqual(end, { deleted: true });
});

it('gives the reason of the last login when none went through', async () => {
  const signInAgain = async () => ({ ok: false, why: 'the login was refused' });
  assert.deepEqual((await deleteIn({ orgs: [org] }, { signInAgain, ms: 200 })).end, {
    why: 'the login was refused',
  });
});
