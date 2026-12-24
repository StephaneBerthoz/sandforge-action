import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { afterEach, describe, it } from 'node:test';
import { forkPullRequest, HUB, Job, KEY, KEY_LINES, ownPullRequest } from './bench.js';

const jobs = [];
function job(options) {
  const made = new Job(options);
  jobs.push(made);
  return made;
}
afterEach(() => {
  for (const made of jobs.splice(0)) made.remove();
});

/** What the person reads: the log without the lines the runner takes for itself. */
const read = (log) =>
  log
    .split('\n')
    .filter((line) => !line.startsWith('::add-mask::'))
    .join('\n');

const errors = (log) =>
  read(log)
    .split('\n')
    .filter((line) => line.startsWith('::error::'));
const flag = (call, name) => call.args[call.args.indexOf(name) + 1];

const CREATED = ['sf org login jwt', 'sf org create scratch'];
const READY = [
  'sf --version',
  'npx -y sandforge@1.94.0 env validate',
  ...CREATED,
  'sf data query',
  'sf project deploy start',
  'npx -y sandforge@1.94.0 env apply',
];
const DELETED = ['sf data query', 'sf data delete record', 'sf org logout', 'sf org logout'];

describe('a pull request of the repository', () => {
  it('gets a scratch org with its metadata and its data, deleted at the end of the job', async () => {
    const j = job();
    const main = await j.main();
    assert.equal(main.code, 0, main.log);
    assert.deepEqual(j.words(), READY);
    const { username } = main.outputs;
    assert.match(username, /^sandforge-ci-[0-9a-f]{24}@example\.com$/);
    assert.deepEqual(main.outputs, { alias: 'ci', username, ready: 'true' });
    assert.deepEqual(
      j.world().orgs.map((org) => org.username),
      [username],
    );

    const post = await j.post();
    assert.equal(post.code, 0, post.log);
    assert.deepEqual(j.words().slice(READY.length), DELETED);
    assert.match(post.log, new RegExp(`Deleted the scratch org ${username}\\.`));
    assert.deepEqual(j.world().orgs, []);
    assert.deepEqual(j.world().sessions, {});
  });

  it('is written to by the username of the org just created, never by an alias', async () => {
    const j = job();
    const { outputs } = await j.main();
    const calls = j.calls();
    const [deploy] = calls.filter((call) => call.args.includes('deploy'));
    const [apply] = calls.filter((call) => call.args.includes('apply'));
    assert.equal(flag(deploy, '--target-org'), outputs.username);
    assert.equal(flag(apply, '--org'), outputs.username);
    assert.equal(deploy.cwd, j.at('project'));
    // Its .npmrc could name another registry.
    assert.notEqual(apply.cwd, j.at('project'));
  });

  it('goes by the name the Dev Hub gave the org, should it be another than the one asked', async () => {
    const j = job({ world: { namesItself: 'test-0a1b2c@example.com' } });
    const main = await j.main();
    assert.deepEqual(main.outputs, {
      alias: 'ci',
      username: 'test-0a1b2c@example.com',
      ready: 'true',
    });
    const [apply] = j.calls().filter((call) => call.args.includes('apply'));
    assert.equal(flag(apply, '--org'), 'test-0a1b2c@example.com');
    await j.post();
    assert.deepEqual(j.world().orgs, []);
  });

  it('gives the inputs to sf as they are, each an argument of its own', async () => {
    const j = job({
      inputs: { alias: 'pr_12', days: '3', 'hub-instance-url': 'https://acme.my.salesforce.com/' },
    });
    await j.main();
    const [login, create] = j.calls().filter((call) => /login|create/.test(call.args.join(' ')));
    assert.equal(flag(login, '--instance-url'), 'https://acme.my.salesforce.com');
    assert.equal(flag(login, '--username'), HUB);
    assert.equal(flag(create, '--alias'), 'pr_12');
    assert.equal(flag(create, '--duration-days'), '3');
    assert.equal(flag(create, '--target-dev-hub'), HUB);
  });

  it('deploys nothing when deploy is false, with no project to deploy', async () => {
    const j = job({
      inputs: {
        deploy: 'false',
        'working-directory': 'config',
        'definition-file': 'project-scratch-def.json',
        'sandforge-file': '../sandforge.yaml',
      },
    });
    const main = await j.main();
    assert.equal(main.code, 0, main.log);
    assert.ok(!j.words().includes('sf project deploy start'));
  });

  it('keeps the org when keep is true, and closes the session of the Dev Hub', async () => {
    const j = job({ inputs: { keep: 'true', days: '2' } });
    const { outputs } = await j.main();
    const post = await j.post();
    assert.match(
      post.log,
      /::notice::The scratch org .* is kept\. Salesforce deletes it 2 days after/,
    );
    assert.equal(j.world().orgs.length, 1);
    assert.deepEqual(Object.keys(j.world().sessions), [outputs.username]);
  });
});

describe('the fields of the project', () => {
  /** What `sandforge env apply --json` answers of a run, by the script that ran it. */
  const answered = (...steps) => ({ steps, status: 'success', state: { serial: 2 } });
  const seeded = (...objectResults) => ({
    resource: 'contacts',
    script: 'sandforge-seed',
    answer: { tool: 'sandforge-seed', result: { status: 'success', objectResults } },
  });
  const HIDDEN =
    'this org does not have those fields, or field-level security hides them from the user SandForge connects as';
  const warnings = (log) => log.split('\n').filter((line) => line.startsWith('::warning::'));

  it('are shown to the admin of the org by its permission sets, between the metadata and the data', async () => {
    const j = job({
      inputs: { 'permission-sets': 'Region_Access, acme__Sales\nRegion_Access' },
      world: { permissionSets: ['Region_Access', 'acme__Sales'] },
    });
    const main = await j.main();
    assert.equal(main.code, 0, main.log);
    const at = READY.indexOf('sf project deploy start') + 1;
    assert.deepEqual(j.words(), READY.toSpliced(at, 0, 'sf org assign permset'));
    const [assign] = j.calls().filter((call) => call.args.includes('permset'));
    assert.deepEqual(assign.args.slice(3), [
      ...['--target-org', main.outputs.username],
      ...['--name', 'Region_Access', '--name', 'acme__Sales'],
      '--json',
    ]);
    assert.deepEqual(warnings(main.log), []);
  });

  for (const [there, exit] of [
    [[], 1],
    [['Sales'], 68],
  ]) {
    it(`stop the step when the org lacks a permission set, by its name (sf ends with ${exit})`, async () => {
      const j = job({
        inputs: { 'permission-sets': 'Sales,Regoin_Access' },
        world: { permissionSets: there },
      });
      const main = await j.main();
      assert.equal(main.code, 1);
      const said = errors(main.log).at(-1);
      assert.match(said, /Permission set "Regoin_Access" not found/);
      assert.match(
        said,
        there.length === 0 ? /did not get Sales, Regoin_Access \(/ : /did not get Regoin_Access \(/,
      );
      assert.equal(main.outputs.ready, undefined);
      assert.ok(!j.words().some((words) => words.includes('env apply')));
      await j.post();
      assert.deepEqual(j.world().orgs, []);
    });
  }

  it('are named in a warning, by object, when the data went in without them', async () => {
    const j = job({
      world: {
        applied: answered(
          seeded(
            { objectApiName: 'Account', recordsCreated: 3, notes: [] },
            {
              objectApiName: 'Contact',
              recordsCreated: 6,
              notes: [
                `Written without Region__c, Tier__c: ${HIDDEN}.`,
                'Written with OwnerId, which this org requires and the template names no rule for.',
              ],
            },
          ),
        ),
      },
    });
    const main = await j.main();
    assert.equal(main.code, 0, main.log);
    assert.equal(main.outputs.ready, 'true');
    const [said, ...others] = warnings(main.log);
    assert.deepEqual(others, []);
    assert.match(said, /Contact\.Region__c, Contact\.Tier__c: this org does not have those fields/);
    assert.match(said, /permission-sets/);
    assert.doesNotMatch(said, /OwnerId|Account/);
  });

  it('are named of a dataset loaded, whether the org hides them or refused their value', async () => {
    const report = {
      alignment: {
        removals: [
          { objectApiName: 'Case', field: 'Tier__c', reason: 'not-in-target', affectedRecords: 4 },
          { objectApiName: 'Case', field: 'Sum__c', reason: 'not-createable', affectedRecords: 4 },
        ],
      },
      perObject: [
        {
          objectApiName: 'Lead',
          writtenWithoutFields: {
            rows: 3,
            fields: [
              { field: 'Rating', refusedBy: 'restricted-picklist', rows: 2 },
              { field: 'Phone', refusedBy: 'validation-rule', rows: 1 },
              { field: 'Status', refusedBy: 'restricted-picklist', rows: 1, replacedWith: 'Open' },
            ],
          },
        },
      ],
    };
    const posted = [{ type: 'frozen:load:response', payload: { report } }];
    for (const [script, answer] of [
      ['sandforge-frozen', { posted }],
      // A checkpoint replayed is a load as well.
      ['sandforge-checkpoint', { action: 'replay', result: report }],
    ]) {
      const j = job({ world: { applied: answered({ resource: 'cases', script, answer }) } });
      const [said] = warnings((await j.main()).log);
      assert.match(said, /Case\.Tier__c: the org does not have it, or hides it from its admin/);
      assert.match(said, /Case\.Sum__c: the admin of the org may not set it/);
      assert.match(said, /Lead\.Rating: a restricted picklist refused its value in 2 records/);
      assert.match(said, /Lead\.Phone: a validation rule refused its value in 1 record(?!s)/);
      assert.doesNotMatch(said, /Status/);
    }
  });

  it('are named of records cloned from another org, together where one reason holds for several', async () => {
    const left = (objectApiName, field, reason, rows) => ({ objectApiName, field, reason, rows });
    const fieldsNotWritten = [
      left('Account', 'Region__c', 'hidden', 12),
      left('Account', 'Legacy__c', 'absent', 3),
      left('Account', 'Tier__c', 'hidden', 1),
      left('Case', 'Score__c', 'not-creatable', 2),
      left('Case', 'Kind__c', 'unclassified', 2),
      left('Case', 'Later__c', 'a-reason-of-a-later-version', 2),
    ];
    const answer = { tool: 'sandforge-clone', result: { successCount: 14, fieldsNotWritten } };
    const cloned = answered({ resource: 'example', script: 'sandforge-clone', answer });
    const main = await job({ world: { applied: cloned } }).main();
    assert.equal(main.outputs.ready, 'true', main.log);
    const [said, ...others] = warnings(main.log);
    assert.deepEqual(others, []);
    assert.match(said, /Account\.Region__c, Account\.Tier__c: the org hides it from its admin/);
    assert.match(said, /Account\.Legacy__c: the org does not have it/);
    assert.match(said, /Case\.Score__c: the admin of the org may not set it/);
    assert.match(said, /Case\.Kind__c: the org does not have it, or hides it from its admin/);
    assert.match(said, /Case\.Later__c: a-reason-of-a-later-version/);
  });

  it('are named of a clone whose values were read masked or refused, without the message of the org, which may quote them', async () => {
    const refused = (field, refusedBy, rows, reason) => ({ field, refusedBy, rows, reason });
    const result = {
      encryptedFieldsLeftOut: [{ objectApiName: 'Contact', fields: ['Tax__c', 'Pass__c'] }],
      writtenWithoutFields: [
        {
          objectApiName: 'Contact',
          rows: 6,
          fields: [
            refused('Phone', 'validation-rule', 2, 'Jane Doe has this number'),
            refused('Kind__c', 'restricted-picklist', 1, 'bad value: Private kind'),
            refused('Kind__c', 'restricted-picklist', 2, 'bad value: Private other'),
            refused('Partner__c', 'lookup-filter', 1, 'Private partner'),
            // Its record has an owner all the same: the user it was written as.
            refused('OwnerId', 'inactive-owner', 1, 'Private owner'),
          ],
        },
      ],
      lookupsLeftEmptyByFilter: [
        { objectApiName: 'Contact', field: 'Partner__c', records: 3 },
        { objectApiName: 'Case', field: 'AssetId', records: 1 },
      ],
    };
    const answer = { tool: 'sandforge-clone', result };
    const cloned = answered({ resource: 'example', script: 'sandforge-clone', answer });
    const main = await job({ world: { applied: cloned } }).main();
    assert.equal(main.outputs.ready, 'true', main.log);
    const [said, ...others] = warnings(main.log);
    assert.deepEqual(others, []);
    assert.match(said, /Contact\.Tax__c, Contact\.Pass__c: encrypted, and hidden from the user/);
    assert.match(said, /Contact\.Phone: a validation rule refused its value in 2 records/);
    assert.match(said, /Contact\.Kind__c: a restricted picklist refused its value in 3 records/);
    assert.match(said, /Contact\.Partner__c: a lookup filter refused its value in 3 records/);
    assert.match(said, /Case\.AssetId: a lookup filter refused its value in 1 record(?!s)/);
    assert.equal(said.split('Partner__c').length, 2);
    assert.doesNotMatch(main.log, /Jane Doe|Private|OwnerId/);
  });

  it('are named of an apply that ended in part too', async () => {
    const applied = answered(
      seeded({ objectApiName: 'Contact', notes: [`Written without Region__c: ${HIDDEN}.`] }),
    );
    const j = job({ world: { applied, applyExit: 3 } });
    const main = await j.main();
    assert.equal(main.code, 1);
    assert.match(warnings(main.log).join(), /Contact\.Region__c/);
  });

  it('are said not to be known when the answer of the apply cannot be read', async () => {
    for (const applied of ['Done.', 'null', { steps: [{ answer: { posted: [null] } }] }]) {
      const main = await job({ world: { applied } }).main();
      assert.equal(main.outputs.ready, 'true', main.log);
      assert.match(warnings(main.log).join(), /could not be read: .* left a field empty/);
    }
  });
});

describe('the key of the Dev Hub', () => {
  it('is on disk only while sf signs in with it, readable by one user', async () => {
    const j = job();
    await j.main();
    assert.deepEqual(j.filesWithKey(), []);
    await j.post();
    assert.deepEqual(j.filesWithKey(), []);

    const calls = j.calls();
    for (const call of calls) {
      const signsIn = /^org (?:login jwt|create scratch) /.test(call.args.join(' '));
      assert.equal(call.key !== undefined, signsIn, call.args.join(' '));
      if (!signsIn) continue;
      assert.equal(call.key.text, KEY);
      assert.equal(call.key.mode, '600');
      assert.equal(call.key.folderMode, '700');
    }
    const [login] = calls.filter((call) => call.args.includes('jwt'));
    assert.ok(flag(login, '--jwt-key-file').startsWith(j.at('temp')));
  });

  it('is written again at the end of the job only when the session of sf is refused', async () => {
    const j = job();
    const { outputs } = await j.main();
    const before = j.calls().length;
    j.change({ sessions: { [outputs.username]: {} } });
    await j.post();
    const [asked, login, ...others] = j.calls().slice(before);
    assert.deepEqual(asked.args.slice(0, 2), ['data', 'query']);
    assert.deepEqual(login.args.slice(0, 3), ['org', 'login', 'jwt']);
    assert.equal(login.key.text, KEY);
    assert.equal(login.key.mode, '600');
    for (const call of [asked, ...others]) assert.equal(call.key, undefined);
    assert.deepEqual(j.world().orgs, []);
    assert.deepEqual(j.filesWithKey(), []);
  });

  it('is in no argument, no environment, no output and no state', async () => {
    const j = job();
    const main = await j.main();
    await j.post();
    for (const call of j.calls()) {
      const seen = JSON.stringify([call.args, call.env]);
      for (const line of KEY_LINES) assert.ok(!seen.includes(line), call.args.join(' '));
      // Neither are the other things the runner gives the action alone.
      const names = Object.keys(call.env).join(' ');
      assert.doesNotMatch(names, /INPUT_|STATE_|ACTIONS_|GITHUB_(?:OUTPUT|STATE|PATH)/);
      assert.equal(call.env.YOUR_VARIABLE, 'kept');
    }
    const kept = JSON.stringify([main.outputs, j.state]);
    for (const line of KEY_LINES) assert.ok(!kept.includes(line));
  });

  it('is hidden from the log before any other line, and no line shows it', async () => {
    const j = job();
    const main = await j.main();
    const post = await j.post();
    for (const { log } of [main, post]) {
      const masks = log.split('\n').slice(0, 2);
      assert.equal(masks[0], '::add-mask::consumer.key.of.the.app');
      assert.equal(masks[1], `::add-mask::${KEY.trim().replaceAll('\n', '%0A')}`);
      for (const line of KEY_LINES) assert.ok(!read(log).includes(line));
    }
  });

  it('is removed by the post step when the main one was killed outright', async () => {
    const j = job({ world: { creation: 'Creating' } });
    await j.main(async (child) => {
      await j.called('org create scratch');
      child.kill('SIGKILL');
    });
    assert.equal(j.filesWithKey().length, 1);
    j.endLeftovers();
    const post = await j.post();
    assert.deepEqual(j.filesWithKey(), []);
    assert.match(post.log, /Deleted the scratch org/);
  });

  it('is refused, never quoted, when it is no RSA key without a passphrase', async () => {
    const cases = {
      'not a key at all': /is not a private key/,
      [KEY.replaceAll('\n', '\\n')]: /is not a private key/,
      [KEY.split('\n').slice(0, 5).join('\n')]: /is not a private key/,
    };
    for (const [value, why] of Object.entries(cases)) {
      const j = job({ inputs: { 'hub-jwt-key': value } });
      const main = await j.main();
      assert.equal(main.code, 1);
      assert.match(errors(main.log).join(), why);
      assert.ok(!read(main.log).includes(value.slice(0, 40)));
      assert.deepEqual(j.calls(), []);
    }
  });
});

describe('a job that does not go through', () => {
  it('says the Dev Hub refused the login, and has nothing to delete', async () => {
    const j = job({ world: { loginRefused: true } });
    const main = await j.main();
    assert.equal(main.code, 1);
    assert.match(
      errors(main.log).join(),
      /The Dev Hub refused the login of ci@hub\.example\.com .*user hasn't approved this consumer.*Check that hub-client-id/,
    );
    assert.equal(j.words().at(-1), 'sf org login jwt');
    assert.deepEqual(j.filesWithKey(), []);
    const post = await j.post();
    assert.match(post.log, /No scratch org was asked for: there is nothing to delete/);
    assert.ok(!j.words().includes('sf data query'));
  });

  it('says the Dev Hub has no place left, and what frees one', async () => {
    const j = job({ world: { places: 0 } });
    const main = await j.main();
    assert.equal(main.code, 1);
    assert.match(
      errors(main.log).join(),
      /The Dev Hub has no place left for a scratch org .*active scratch org limit.*Delete one in its Active Scratch Orgs/,
    );
    assert.equal(main.outputs.ready, undefined);
    assert.deepEqual(j.filesWithKey(), []);
    const post = await j.post();
    assert.match(post.log, /holds no scratch org .* there is nothing to delete/);
    assert.doesNotMatch(post.log, /::warning::/);
    assert.ok(!j.words().includes('sf data delete record'));
  });

  it('says what sf advises when the org is not created, for an External Client App above all', async () => {
    const j = job({ world: { appNotCopied: true } });
    const main = await j.main();
    assert.equal(main.code, 1);
    assert.match(
      errors(main.log).at(-1),
      /The scratch org was not created: .*Connected App.*SF_SCRATCH_SIGNUP_CONNECTED_APP=PlatformCLI/,
    );
  });

  it('says what sf printed when it gave no answer', async () => {
    const j = job({ world: { broken: 'org' } });
    const main = await j.main();
    assert.match(errors(main.log).join(), /exit code 1 and no answer: Error: Cannot find module/);
  });

  it('costs no scratch org when the data file is refused', async () => {
    const j = job({ world: { validateExit: 2 } });
    const main = await j.main();
    assert.equal(main.code, 1);
    assert.match(
      errors(main.log).join(),
      /exit code 2: its lines are above\. No scratch org was created/,
    );
    assert.deepEqual(j.words(), READY.slice(0, 2));
  });

  for (const [exit, why] of [
    [1, /refused to fill the org, or failed with nothing written \(exit code 1\)/],
    [3, /filled the org in part \(exit code 3\)/],
    [4, /still changing when it read them back \(exit code 4\)/],
    [143, /did not fill the org \(exit code 143\)/],
  ]) {
    it(`is red when the apply ends with exit code ${exit}, and deletes the org all the same`, async () => {
      const j = job({ world: { applyExit: exit } });
      const main = await j.main();
      assert.equal(main.code, 1);
      assert.match(errors(main.log).join(), why);
      assert.equal(main.outputs.ready, undefined);
      await j.post();
      assert.deepEqual(j.world().orgs, []);
    });
  }

  it('fills nothing when the metadata does not deploy, and deletes the org', async () => {
    const j = job({ world: { deployExit: 1 } });
    const main = await j.main();
    assert.equal(main.code, 1);
    assert.match(errors(main.log).join(), /Your metadata did not deploy/);
    assert.ok(!j.words().some((words) => words.includes('env apply')));
    await j.post();
    assert.deepEqual(j.world().orgs, []);
  });

  it('says which org may be left, and until when, when it cannot be deleted', async () => {
    const j = job();
    const { outputs } = await j.main();
    j.change({ sessions: {} });
    const post = await j.post({ 'INPUT_HUB-JWT-KEY': 'not a key at all' });
    assert.equal(post.code, 0);
    assert.match(
      post.log,
      new RegExp(
        `::warning::The scratch org ${outputs.username} may still be there: .*Salesforce does one day after`,
      ),
    );
    assert.deepEqual(j.world().sessions, {});
  });

  it('deletes the org by the session of the main step when the key is given no more', async () => {
    const j = job();
    await j.main();
    await j.post({ 'INPUT_HUB-JWT-KEY': '' });
    assert.deepEqual(j.world().orgs, []);
  });

  it('names the org that stays when a step took sf away', async () => {
    const j = job({ withSf: false });
    const { outputs } = await j.main();
    rmSync(j.addedToPath, { recursive: true });
    const post = await j.post();
    assert.equal(post.code, 0);
    assert.match(
      post.log,
      new RegExp(
        `::warning::The scratch org ${outputs.username} may still be there: sf is gone from this runner`,
      ),
    );
    assert.match(post.log, /::warning::sf may still hold a session: .*sf org logout/);
  });

  it('names the org that stays when the end of the job is cut', async () => {
    const j = job({ world: { queriesRefused: true } });
    const { outputs } = await j.main();
    const before = j.calls().length;
    const post = await j.post({}, async (child) => {
      while (j.calls().length < before + 2) await new Promise((resolve) => setTimeout(resolve, 20));
      child.kill('SIGINT');
    });
    assert.match(
      post.log,
      new RegExp(`::warning::The scratch org ${outputs.username} may still be there: .*cancelled`),
    );
  });

  it('deletes the org when the key file a killed step left cannot be removed', async () => {
    const j = job();
    await j.main();
    // In a folder nothing may be taken out of.
    mkdirSync(j.at('locked', 'hub-key-1'), { recursive: true });
    chmodSync(j.at('locked'), 0o500);
    const post = await j.post({ 'STATE_key-folder': j.at('locked', 'hub-key-1') });
    chmodSync(j.at('locked'), 0o700);
    assert.match(post.log, /::warning::The key file .* was not removed/);
    assert.deepEqual(j.world().orgs, []);
  });

  it('says so when sf keeps a session, and says it of the deleted org all the same', async () => {
    const j = job({ world: { logoutRefused: true } });
    await j.main();
    const post = await j.post();
    assert.match(post.log, /Deleted the scratch org/);
    assert.match(
      post.log,
      /::warning::sf may still hold a session: .*ci@hub\.example\.com \(Lock file/,
    );
  });

  it('writes nothing to a production org, nor to another org than the one created', async () => {
    for (const [organization, why] of [
      [{ Id: '00D000000000002AAA', IsSandbox: false }, /is no scratch org/],
      [{ Id: '00D000000000009AAA', IsSandbox: true }, /leads to another org/],
      [{}, /is no scratch org/],
    ]) {
      const j = job({ world: { organization } });
      const main = await j.main();
      assert.equal(main.code, 1);
      assert.match(errors(main.log).join(), why);
      assert.equal(j.words().at(-1), 'sf data query');
      assert.equal(main.outputs.username, undefined);
    }
  });
});

describe('a cancelled job', () => {
  it('removes the key at once, then deletes the org the Dev Hub was still making', async () => {
    const j = job({ world: { creation: 'Creating' } });
    const main = await j.main(async (child) => {
      await j.called('org create scratch');
      child.kill('SIGINT');
    });
    assert.equal(main.code, 1);
    assert.match(errors(main.log).join(), /The job was cancelled/);
    assert.deepEqual(j.filesWithKey(), []);
    const post = await j.post();
    assert.match(post.log, /Deleted the scratch org/);
    assert.deepEqual(j.world().orgs, []);
  });

  it('ends a data load under way before the runner kills the step, and deletes the org', async () => {
    const j = job({ world: { applyHangs: true } });
    let at;
    const main = await j.main(async (child) => {
      await j.called('env apply');
      at = Date.now();
      child.kill('SIGINT');
    });
    assert.equal(main.code, 1);
    assert.ok(Date.now() - at < 7_500, 'the runner sends its second signal after 7.5 seconds');
    await j.post();
    assert.deepEqual(j.world().orgs, []);
  });

  it('closes the session of the Dev Hub when it was cut as it signed in', async () => {
    const j = job({ world: { loginHangs: true } });
    await j.main(async (child) => {
      await j.called('org login jwt');
      while (!j.world().sessions[HUB]) await new Promise((resolve) => setTimeout(resolve, 20));
      child.kill('SIGINT');
    });
    assert.deepEqual(j.filesWithKey(), []);
    await j.post();
    assert.deepEqual(j.world().sessions, {});
  });

  it('starts nothing more once it is cancelled', async () => {
    const j = job({ world: { applyHangs: true } });
    await j.main(async (child) => {
      await j.called('org create scratch');
      child.kill('SIGINT');
    });
    assert.ok(!j.words().some((words) => words.includes('env apply')));
  });
});

describe('a pull request GitHub gives no secret', () => {
  const none = { 'hub-client-id': '', 'hub-jwt-key': '', 'hub-username': '' };

  it('from a fork, ends green with one sentence and touches nothing', async () => {
    const j = job({ inputs: none, event: forkPullRequest });
    const main = await j.main();
    assert.equal(main.code, 0, main.log);
    assert.deepEqual(main.outputs, { ready: 'false' });
    assert.match(main.log, /^::notice::No scratch org for this pull request: it comes from a fork/);
    const post = await j.post();
    assert.equal(post.code, 0);
    assert.deepEqual(j.calls(), []);
  });

  it('from a fork deleted since, is one from a fork', async () => {
    const event = { ...forkPullRequest, pull_request: { head: { repo: null } } };
    const j = job({ inputs: none, event });
    assert.match((await j.main()).log, /it comes from a fork/);
  });

  it('is red when fail-on-fork is true', async () => {
    const j = job({ inputs: { ...none, 'fail-on-fork': 'true' }, event: forkPullRequest });
    const main = await j.main();
    assert.equal(main.code, 1);
    assert.match(errors(main.log).join(), /it comes from a fork/);
  });

  it('from Dependabot, says where its secrets are stored', async () => {
    const j = job({ inputs: none, env: { GITHUB_ACTOR: 'dependabot[bot]' } });
    const main = await j.main();
    assert.equal(main.code, 0);
    assert.match(main.log, /::notice::.*Dependabot secrets/);
  });

  it('from a fork, uses no secret an event hands it all the same', async () => {
    const events = {
      pull_request_target: forkPullRequest,
      workflow_run: {
        repository: { full_name: 'acme/crm' },
        workflow_run: { head_repository: { full_name: 'visitor/crm' } },
      },
    };
    for (const [name, event] of Object.entries(events)) {
      const j = job({ event, env: { GITHUB_EVENT_NAME: name } });
      const main = await j.main();
      assert.equal(main.code, 0);
      assert.deepEqual(main.outputs, { ready: 'false' });
      assert.match(main.log, new RegExp(`::notice::.*${name} gives your secrets`));
      assert.deepEqual(j.calls(), []);
    }
  });

  it('from a fork of a private repository that sends it its secrets, gets its org', async () => {
    const j = job({ event: forkPullRequest });
    assert.equal((await j.main()).outputs.ready, 'true');
  });

  it('of the repository itself is red, and names what is empty', async () => {
    const j = job({ inputs: { 'hub-jwt-key': '', 'hub-username': '' }, event: ownPullRequest });
    const main = await j.main();
    assert.equal(main.code, 1);
    assert.match(errors(main.log).join(), /^::error::hub-jwt-key, hub-username: empty\./);
    assert.deepEqual(j.calls(), []);
  });
});

describe('the programs it runs', () => {
  it('installs the pinned sf in a folder of the job when the runner has none, for the later steps too', async () => {
    const j = job({ withSf: false });
    const main = await j.main();
    assert.equal(main.code, 0, main.log);
    const [install] = j.calls().filter((call) => call.program === 'npm');
    assert.deepEqual(install.args, [
      'install',
      '--ignore-scripts',
      '--no-audit',
      '--no-fund',
      '@salesforce/cli@2.162.7',
    ]);
    assert.ok(install.cwd.startsWith(j.at('temp')));
    assert.equal(j.addedToPath, `${install.cwd}/node_modules/.bin`);
    await j.post();
    assert.deepEqual(j.world().orgs, []);
  });

  it('says so when npm installs no sf', async () => {
    const j = job({ withSf: false, world: { npmFails: true } });
    const main = await j.main();
    assert.equal(main.code, 1);
    assert.match(errors(main.log).join(), /npm did not install @salesforce\/cli@2\.162\.7/);
  });

  it('runs at the end those of the start, not those a later step put first on the PATH', async () => {
    const j = job();
    await j.main();
    mkdirSync(j.at('later'));
    writeFileSync(j.at('later', 'sf'), `#!/bin/sh\necho "$@" >> ${j.at('later', 'calls')}\n`);
    chmodSync(j.at('later', 'sf'), 0o755);
    await j.post({ PATH: `${j.at('later')}:${j.env.PATH}` });
    assert.throws(() => readFileSync(j.at('later', 'calls')), /ENOENT/);
    assert.deepEqual(j.world().orgs, []);
  });

  it('shows what SandForge prints, and lets the runner obey none of it', async () => {
    const j = job();
    const { log } = await j.main();
    const lines = log.split('\n');
    const at = lines.indexOf('::error::a line of the data');
    const stop = lines.slice(0, at).findLast((line) => line.startsWith('::stop-commands::'));
    const token = stop.slice('::stop-commands::'.length);
    assert.ok(lines.indexOf(`::${token}::`) > at);
  });

  it('gives the runner one stream to read: it reads the lines of stderr ahead of those of stdout', async () => {
    const j = job();
    const { log, onStderr } = await j.main();
    assert.equal(onStderr, '');
    const lines = log.split('\n');
    const stop = lines.findIndex((line) => line.startsWith('::stop-commands::'));
    assert.ok(lines.indexOf('::error::a line on stderr') > stop);
  });

  it('is obeyed again after each of them, one whose last line has no line break too', async () => {
    const j = job();
    const { log } = await j.main();
    const lines = log.split('\n');
    assert.ok(lines.includes('Done'), log);
    const stops = lines.filter((line) => line.startsWith('::stop-commands::'));
    assert.equal(stops.length, 3);
    for (const stop of stops) {
      const token = stop.slice('::stop-commands::'.length);
      assert.ok(lines.includes(`::${token}::`), `${token} is not alone on its line`);
    }
  });
});

describe('an input it cannot use', () => {
  for (const [name, value, why] of [
    ['hub-username', '--json', /hub-username is "--json"/],
    ['hub-instance-url', 'https://login.salesforce.com.example.net', /hub-instance-url is/],
    ['hub-instance-url', 'http://login.salesforce.com', /hub-instance-url is/],
    ['working-directory', 'elsewhere', /working-directory names no folder/],
    ['definition-file', 'none.json', /definition-file names no file/],
    ['sandforge-file', 'none.yaml', /npx sandforge env init writes a first one/],
    ['alias', 'two words', /alias is "two words"/],
    ['alias', 'CI@hub.example.com', /alias is the username of your Dev Hub/],
    ['permission-sets', "Sales, Region'Access", /permission-sets holds "Region'Access"/],
    ['permission-sets', '--json', /permission-sets holds "--json"/],
    ['days', '31', /days is a whole number from 1 to 30/],
    ['days', '0', /days is a whole number from 1 to 30/],
    ['deploy', 'yes', /deploy is true or false/],
    ['keep', '', /keep is true or false/],
    ['fail-on-fork', 'maybe', /fail-on-fork is true or false/],
    ['sandforge-version', 'latest', /sandforge-version is one exact version/],
    ['sf-version', '^2.0.0', /sf-version is one exact version/],
  ]) {
    it(`${name}: "${value}" is refused before anything runs`, async () => {
      const j = job({ inputs: { [name]: value } });
      const main = await j.main();
      assert.equal(main.code, 1);
      assert.match(errors(main.log).join(), why);
      assert.deepEqual(j.calls(), []);
    });
  }
});
