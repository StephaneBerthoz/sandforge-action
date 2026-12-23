/** The inputs as the workflow gives them, checked before anything is asked of the Dev Hub. */

import { existsSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { Refusal } from './refusal.js';
import { input } from './runner.js';

/** An sf alias or username: nothing sf would read as a flag, no space. */
export const ORG_NAME = /^[A-Za-z0-9_][A-Za-z0-9_.@+-]{0,254}$/;
const EXACT_VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

function yesOrNo(name) {
  const value = input(name).toLowerCase();
  if (value === 'true') return true;
  if (value === 'false') return false;
  throw new Refusal(`${name} is true or false, not "${value}".`);
}

function orgName(name) {
  const value = input(name);
  if (!ORG_NAME.test(value)) {
    throw new Refusal(`${name} is "${value}", which sf takes for no alias nor username.`);
  }
  return value;
}

function version(name) {
  const value = input(name);
  if (!EXACT_VERSION.test(value)) {
    throw new Refusal(`${name} is one exact version, like 1.2.3, not "${value}".`);
  }
  return value;
}

/** API names, apart by commas, spaces or line breaks, each one once. */
function permissionSets() {
  const names = input('permission-sets')
    .split(/[\s,]+/)
    .filter(Boolean);
  for (const name of names) {
    if (!/^[A-Za-z]\w*$/.test(name)) {
      throw new Refusal(
        `permission-sets holds "${name}": give the API names of your permission sets, not their labels, separated by commas.`,
      );
    }
  }
  return [...new Set(names)];
}

function days() {
  const value = input('days');
  if (!/^\d{1,2}$/.test(value) || Number(value) < 1 || Number(value) > 30) {
    throw new Refusal(`days is a whole number from 1 to 30, not "${value}".`);
  }
  return Number(value);
}

function instanceUrl() {
  const value = input('hub-instance-url');
  const url = URL.canParse(value) ? new URL(value) : undefined;
  // sf signs its request with the key and sends it there: to Salesforce alone.
  if (url?.protocol !== 'https:' || !/\.salesforce\.(?:com|mil)$/.test(url.hostname)) {
    throw new Refusal(
      `hub-instance-url is "${value}": give https://login.salesforce.com, or the My Domain of your Dev Hub, https://<name>.my.salesforce.com.`,
    );
  }
  return url.origin;
}

function projectFolder() {
  const given = input('working-directory');
  const folder = resolve(process.env.GITHUB_WORKSPACE ?? '.', given);
  if (!existsSync(folder) || !statSync(folder).isDirectory()) {
    throw new Refusal(`working-directory names no folder of the repository: "${given}".`);
  }
  return folder;
}

function fileOf(folder, name, way) {
  const given = input(name);
  const file = resolve(folder, given);
  if (given === '' || !existsSync(file) || !statSync(file).isFile()) {
    throw new Refusal(`${name} names no file of the repository: "${given}". ${way}`);
  }
  return file;
}

export function failOnFork() {
  return yesOrNo('fail-on-fork');
}

/** @throws {Refusal} For the first input that cannot be used, by its name. */
export function readSettings() {
  const folder = projectFolder();
  const deploy = yesOrNo('deploy');
  if (deploy && !existsSync(resolve(folder, 'sfdx-project.json'))) {
    throw new Refusal(
      'There is no sfdx-project.json to deploy from. Check the repository out before this step, name the folder of your project with working-directory, or set deploy to false.',
    );
  }
  const hubUsername = orgName('hub-username');
  const alias = orgName('alias');
  if (alias.toLowerCase() === hubUsername.toLowerCase()) {
    throw new Refusal(
      'alias is the username of your Dev Hub: sf would take one org for the other. Give the scratch org another one, ci for instance.',
    );
  }
  return {
    folder,
    deploy,
    hubUsername,
    hubInstanceUrl: instanceUrl(),
    definitionFile: fileOf(folder, 'definition-file', 'It is the scratch org definition file.'),
    sandforgeFile: fileOf(
      folder,
      'sandforge-file',
      'In your project, npx sandforge env init writes a first one.',
    ),
    permissionSets: permissionSets(),
    alias,
    days: days(),
    keep: yesOrNo('keep'),
    sandforgeVersion: version('sandforge-version'),
    sfVersion: version('sf-version'),
  };
}
