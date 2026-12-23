/** The step itself: a scratch org made, filled and handed to the steps after it. */

import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createScratchOrg, givePermissionSets, refuseAnotherOrg, signIn } from './hub.js';
import { readKey, withKeyFile } from './key.js';
import { leftOut } from './left-out.js';
import { noOrgFor } from './origin.js';
import { isOnPath, listenForStops, run } from './programs.js';
import { Refusal } from './refusal.js';
import {
  addToPath,
  error,
  group,
  input,
  notice,
  saveState,
  say,
  secretInput,
  setOutput,
  warning,
} from './runner.js';
import { failOnFork, ORG_NAME, readSettings } from './settings.js';

/** What `sandforge env apply` says by its exit code, when it is not 0. */
const APPLY_ENDS = {
  1: 'SandForge refused to fill the org, or failed with nothing written',
  3: 'SandForge filled the org in part',
  4: 'SandForge filled the org, whose records were still changing when it read them back',
};

/** Whether to go on: a pull request that gets no org ends the step, green unless asked otherwise. */
function hasSecrets(secrets) {
  const red = failOnFork();
  const missing = Object.entries(secrets).flatMap(([name, value]) => (value ? [] : [name]));
  const file = process.env.GITHUB_EVENT_PATH;
  const why = noOrgFor({
    eventName: process.env.GITHUB_EVENT_NAME ?? '',
    event: file ? JSON.parse(readFileSync(file, 'utf8')) : {},
    actor: process.env.GITHUB_ACTOR ?? '',
    secretsGiven: missing.length === 0,
  });
  if (why) {
    if (red) throw new Refusal(why);
    setOutput('ready', 'false');
    notice(why);
    return false;
  }
  if (missing.length > 0) {
    throw new Refusal(
      `${missing.join(', ')}: empty. Store the Dev Hub's login in the secrets and variables of this repository, and give it to this step under "with".`,
    );
  }
  return true;
}

/** Installs the pinned sf in a folder of this job, when the runner has none. */
async function haveSf(version, temp) {
  if (!isOnPath('sf')) {
    const node = (await run('node', ['--version'], { cwd: temp, minutes: 1 })).out.trim();
    const [, major, minor] = (/^v(\d+)\.(\d+)/.exec(node) ?? []).map(Number);
    // What @salesforce/cli asks for: ^22.20.0 || >=24.5.0.
    if (!(major > 24 || (major === 24 && minor >= 5) || (major === 22 && minor >= 20))) {
      throw new Refusal(
        `The Salesforce CLI needs Node 22.20 or later, or 24.5 or later, and this runner has ${node}: add a step with actions/setup-node before this one.`,
      );
    }
    const folder = emptyFolder(temp, 'sf-');
    // Its package holds its dependencies: the version pins them all. None of
    // its install scripts is needed.
    const args = ['install', '--ignore-scripts', '--no-audit', '--no-fund'];
    const { code } = await group(`Install the Salesforce CLI ${version}`, () =>
      run('npm', [...args, `@salesforce/cli@${version}`], { cwd: folder, minutes: 10, show: true }),
    );
    if (code !== 0) {
      throw new Refusal(`npm did not install @salesforce/cli@${version}: its lines are above.`);
    }
    addToPath(join(folder, 'node_modules', '.bin'));
  }
  const { code, out } = await run('sf', ['--version'], { cwd: temp, minutes: 1 });
  if (code !== 0) {
    throw new Refusal('The sf on this runner does not start: run sf --version there.');
  }
  say(out.trim());
}

/** A folder where npm and npx read no file of the project: its .npmrc could name another registry. */
function emptyFolder(temp, name) {
  const folder = mkdtempSync(join(temp, name));
  writeFileSync(join(folder, 'package.json'), '{}\n');
  return folder;
}

async function main() {
  if (process.platform === 'win32') {
    throw new Refusal('This action runs on Linux and macOS runners: set runs-on to ubuntu-latest.');
  }
  const clientId = secretInput('hub-client-id');
  const keyGiven = secretInput('hub-jwt-key');
  const given = {
    'hub-client-id': clientId,
    'hub-jwt-key': keyGiven,
    'hub-username': input('hub-username'),
  };
  if (!hasSecrets(given)) return;

  const settings = readSettings();
  const key = readKey(keyGiven);
  const temp = process.env.RUNNER_TEMP;
  if (!temp) throw new Refusal('RUNNER_TEMP is not set: this program runs as a GitHub Action.');

  await haveSf(settings.sfVersion, temp);
  // The post step runs the programs found now, not those a later step puts first.
  saveState('path', process.env.PATH ?? '');

  const npxFolder = emptyFolder(temp, 'sandforge-');
  const sandforge = (args, { minutes, show = true }) =>
    run('npx', ['-y', `sandforge@${settings.sandforgeVersion}`, 'env', ...args], {
      cwd: npxFolder,
      minutes,
      show,
    });

  // Before the Dev Hub gives a place: a file that cannot be applied costs none.
  const checked = await group('Check the data file', () =>
    sandforge(['validate', '--file', settings.sandforgeFile], { minutes: 10 }),
  );
  if (checked.code !== 0) {
    throw new Refusal(
      `sandforge env validate ended with exit code ${checked.code}: its lines are above. No scratch org was created.`,
    );
  }

  const username = `sandforge-ci-${randomBytes(12).toString('hex')}@example.com`;
  saveState('hub-username', settings.hubUsername);
  saveState('hub-instance-url', settings.hubInstanceUrl);
  saveState('days', String(settings.days));

  say('Creating the scratch org: a few minutes.');
  const login = {
    clientId,
    username: settings.hubUsername,
    instanceUrl: settings.hubInstanceUrl,
  };
  const create = async (keyFile) => {
    const session = await signIn(login, keyFile, { cwd: npxFolder });
    if (!session.ok) {
      throw new Refusal(
        `The Dev Hub refused the login of ${login.username} (${session.why}). Check that hub-client-id is the consumer key of the app that holds this key's certificate, and that the app pre-authorizes this user.`,
      );
    }
    // From here an org may exist, whatever becomes of this step.
    saveState('username', username);
    // sf signs in to the new org with the key too: it goes once that is done.
    return createScratchOrg({ ...settings, username }, settings.folder);
  };
  const org = await withKeyFile(key, temp, create, (folder) => saveState('key-folder', folder));
  if (!ORG_NAME.test(org.username ?? '')) {
    throw new Refusal('sf created an org and did not say which. Nothing was written to it.');
  }
  // Should the Dev Hub have named it otherwise, the post step deletes it by that name.
  if (org.username !== username) saveState('username', org.username);
  await refuseAnotherOrg(org, npxFolder);
  if (settings.keep) saveState('keep', 'true');
  setOutput('alias', settings.alias);
  setOutput('username', org.username);
  say(`Created ${org.username}, sf alias ${settings.alias}.`);

  if (settings.deploy) {
    const deployed = await group('Deploy your metadata', () =>
      run('sf', ['project', 'deploy', 'start', '--target-org', org.username, '--wait', '60'], {
        cwd: settings.folder,
        minutes: 65,
        show: true,
      }),
    );
    if (deployed.code !== 0) {
      throw new Refusal('Your metadata did not deploy: what sf says of it is above.');
    }
  }

  if (settings.permissionSets.length > 0) {
    await givePermissionSets(org.username, settings.permissionSets, settings.folder);
    say(`Gave the admin of the org ${settings.permissionSets.join(', ')}.`);
  }

  // As long as the job allows: a large file takes its time.
  const target = ['--org', org.username, '--file', settings.sandforgeFile];
  const applied = await group('Fill the org', () =>
    sandforge(['apply', ...target, '--yes', '--json'], { minutes: 24 * 60, show: 'stderr' }),
  );
  // Its answer says which fields are empty, whatever it ended with.
  const empty = applied.code === 0 || applied.out.trim() ? leftOut(applied.out) : undefined;
  if (empty) warning(empty);
  if (applied.code !== 0) {
    const how = APPLY_ENDS[applied.code] ?? 'SandForge did not fill the org';
    throw new Refusal(`${how} (exit code ${applied.code}): what it says of it is above.`);
  }

  setOutput('ready', 'true');
  say(`The scratch org ${settings.alias} is ready.`);
}

listenForStops();
try {
  await main();
} catch (err) {
  error(err.message);
  process.exitCode = 1;
}
