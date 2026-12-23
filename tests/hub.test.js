import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import { deleteScratchOrg } from '../src/hub.js';
import { HUB, Job } from './bench.js';

const username = 'sandforge-ci-0123456789abcdef01234567@example.com';
const org = { id: '2SR000000000001AAA', username, status: 'Active' };
const jobs = [];

const noNeed = async () => assert.fail('the key is not needed: sf holds a session');

/** Deletes the org of a world of its own, in little time. */
async function deleteIn(world, { signInAgain = noNeed, ms = 1_500 } = {}) {
  const j = new Job({ world: { sessions: { [HUB]: {} }, orgs: [], ...world } });
  jobs.push(j);
  Object.assign(process.env, { PATH: j.env.PATH, WORLD: j.env.WORLD });
  const end = await deleteScratchOrg(
    { hubUsername: HUB, username },
    {
      cwd: j.at('temp'),
      deadline: Date.now() + ms,
      seconds: 0.05,
      signInAgain: () => signInAgain(j),
    },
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

describe('a Dev Hub that shows no name of an org until it is made', () => {
  const making = { ...org, status: 'Creating' };

  it('has its org waited for, then deleted', async () => {
    const { end, j } = await deleteIn({ orgs: [making], namesHidden: true });
    assert.deepEqual(end, { deleted: true });
    assert.deepEqual(j.world().orgs, []);
  });

  it('is never said to hold none while one is in the making', async () => {
    const { end } = await deleteIn({ orgs: [{ ...making, stuck: true }], namesHidden: true });
    assert.deepEqual(end, { why: 'the Dev Hub was still creating an org, and did not say which' });
  });

  it('holds none once the one in the making turned out to be another', async () => {
    const other = { ...making, username: 'someone@example.com' };
    const { end, j } = await deleteIn({ orgs: [other], namesHidden: true });
    assert.deepEqual(end, { absent: true });
    assert.equal(j.world().orgs.length, 1);
  });
});

it('says there is none only once the Dev Hub said so twice', async () => {
  const { end, j } = await deleteIn({});
  assert.deepEqual(end, { absent: true });
  assert.equal(j.calls().filter((call) => /ActiveScratchOrg/.test(call.args.join(' '))).length, 2);
});

it('never takes a Dev Hub that does not answer for one that holds no org', async () => {
  const signInAgain = async () => ({ ok: true });
  const { end } = await deleteIn({ orgs: [org], queriesRefused: true }, { signInAgain });
  assert.deepEqual(end, { why: "sObject type 'ActiveScratchOrg' is not supported." });
});

it('signs in again once the session of sf is refused, and again after a login that failed', async () => {
  let asked = 0;
  const signInAgain = async (j) => {
    if ((asked += 1) < 3) return { ok: false, why: 'no answer' };
    j.change({ sessions: { [HUB]: {} } });
    return { ok: true };
  };
  const { end } = await deleteIn({ sessions: {}, orgs: [org] }, { signInAgain, ms: 5_000 });
  assert.equal(asked, 3);
  assert.deepEqual(end, { deleted: true });
});

it('gives the reason of the last login when none went through', async () => {
  const signInAgain = async () => ({ ok: false, why: 'the login was refused' });
  const world = { sessions: {}, orgs: [org] };
  assert.deepEqual((await deleteIn(world, { signInAgain, ms: 200 })).end, {
    why: 'the login was refused',
  });
});
