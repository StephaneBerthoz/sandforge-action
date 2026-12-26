# SandForge scratch org

> **Not released yet.** There is no `v1` so far, and the workflow below does not run without it. The first release waits for a trial on a real Dev Hub.

Gives each pull request a Salesforce scratch org that holds your metadata and the data your `sandforge.yaml` asks for, ready for your tests. The org is deleted at the end of the job, whether the tests pass, fail or are cancelled.

Copy this whole file to `.github/workflows/scratch-org.yml` in the repository of your Salesforce project:

```yaml
name: Tests in a scratch org

on: pull_request

permissions:
  contents: read

jobs:
  tests:
    runs-on: ubuntu-latest
    timeout-minutes: 90
    steps:
      - uses: actions/checkout@v7
      - uses: StephaneBerthoz/sandforge-action@v1
        id: org
        env:
          # For a Dev Hub reached through an External Client App. With a connected app, take both out.
          SF_SCRATCH_SIGNUP_CONNECTED_APP: PlatformCLI
          SF_SCRATCH_SIGNUP_CALLBACK_URL: http://localhost:1717/OauthRedirect
        with:
          hub-client-id: ${{ secrets.SF_HUB_CLIENT_ID }}
          hub-jwt-key: ${{ secrets.SF_HUB_JWT_KEY }}
          hub-username: ${{ secrets.SF_HUB_USERNAME }}
          # The permission sets that show your custom fields:
          # permission-sets: Sales_Access
      - if: steps.org.outputs.ready == 'true'
        run: sf apex run test --target-org ci --test-level RunLocalTests --wait 30
```

It needs what follows, once.

## Before the first run

You need to be an admin of the org that will be your Dev Hub, and of the repository on GitHub.

1. **Turn on the Dev Hub.** In your production org, or in a Developer Edition org, not in a sandbox: Setup, **Dev Hub**, **Enable Dev Hub**. It cannot be turned off again.
2. **Make a user for your CI**, in that org, with [the Salesforce license or the free Salesforce Limited Access one](https://developer.salesforce.com/docs/platform/sfdx-dev/guide/sfdx-setup-add-users.html). Give it a permission set with these rights and no other: the system permission **API Enabled**; on **Scratch Org Infos**, Read, Create, Edit and Delete; on **Active Scratch Orgs**, Read, Edit and Delete. The last one is how the org is deleted: without it, each org stays until its days are over.
3. **Make a key and its certificate**, on your machine. This writes `server.key`, the private key, and `server.crt`, the certificate, good for a year:

   ```bash
   openssl req -x509 -newkey rsa:2048 -nodes -days 365 -subj "/CN=ci" -keyout server.key -out server.crt
   ```

   Commit neither.

4. **Make the app that user signs in through**, in the same org: Setup, **App Manager**, **New External Client App** ([each screen](https://developer.salesforce.com/docs/platform/sfdx-dev/guide/sfdx-dev-auth-eca.html)). Enable OAuth, with `http://localhost:1717/OauthRedirect` as the callback URL and the scopes `api` and `refresh_token, offline_access`; enable the JWT bearer flow and upload `server.crt`. Then, in its policies, let in the users an admin approved in advance, and select the permission set of step 2.

   A connected app does as well, where Salesforce Support still lets you create one. An org made through an External Client App needs the two `env` lines of the file above.

   Salesforce takes a few minutes to know a new app. Until then, the step ends with `client identifier invalid`: run the job again.

5. **Store three secrets** in the repository: **Settings**, **Secrets and variables**, **Actions**, **New repository secret**.

   | Secret             | What to paste                                                 |
   | ------------------ | ------------------------------------------------------------- |
   | `SF_HUB_CLIENT_ID` | The consumer key of the app                                   |
   | `SF_HUB_JWT_KEY`   | All that `server.key` holds, its BEGIN and END lines included |
   | `SF_HUB_USERNAME`  | The username of the CI user                                   |

   The username too, though it is no password: GitHub writes the inputs of a step in the log, which everyone reads in a public repository, and hides those that come from a secret.

6. **Say what data your tests need** in `sandforge.yaml`, at the root of the project: `npx sandforge env init` writes a first one, and [the guide](https://github.com/StephaneBerthoz/sandforge/blob/master/docs/environments.md) says what goes in it. A resource that copies records from another org, of `kind: forge`, reads that org through `sf`: sign in to it in a step before this one, under the alias the file gives it.
7. **Describe the org** in `config/project-scratch-def.json`, as `{ "orgName": "CI", "edition": "Developer" }` does.

Commit the three files on a branch and open a pull request: its **Checks** tab shows the run.

## Inputs

| Input               | Default                           | What it is                                                                                                     |
| ------------------- | --------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `hub-client-id`     | required                          | The consumer key of the app                                                                                    |
| `hub-jwt-key`       | required                          | The private key, the whole file, its BEGIN and END lines included                                              |
| `hub-username`      | required                          | The CI user of the Dev Hub                                                                                     |
| `hub-instance-url`  | `https://login.salesforce.com`    | Where that user signs in: this, or the My Domain of the Dev Hub                                                |
| `working-directory` | `.`                               | The folder of your Salesforce project                                                                          |
| `definition-file`   | `config/project-scratch-def.json` | The scratch org definition file, from that folder                                                              |
| `sandforge-file`    | `sandforge.yaml`                  | The data file, from that folder                                                                                |
| `deploy`            | `true`                            | `false` leaves your metadata out                                                                               |
| `permission-sets`   | none                              | The API names of [the permission sets to give the org's admin](#permission-sets), separated by commas          |
| `alias`             | `ci`                              | The `sf` alias your next steps use                                                                             |
| `days`              | `1`                               | Days after which Salesforce deletes the org by itself, 1 to 30                                                 |
| `keep`              | `false`                           | `true` leaves the org there after the job, until its days are over                                             |
| `fail-on-fork`      | `false`                           | `true` makes the step red for [a pull request that gets no org](#pull-requests-from-forks-and-from-dependabot) |
| `sandforge-version` | `1.95.0`                          | The version of the `sandforge` npm package                                                                     |
| `sf-version`        | `2.162.7`                         | The Salesforce CLI to install when the runner has none                                                         |

Both versions are exact ones: `latest` is refused, so that a run does today what it did yesterday.

## Outputs

| Output     | What it is                                                                                        |
| ---------- | ------------------------------------------------------------------------------------------------- |
| `ready`    | `true` once the org holds your metadata and your data; `false` when this pull request gets no org |
| `alias`    | The `sf` alias of the org                                                                         |
| `username` | Its username                                                                                      |

## Permission sets

A custom field your project deploys is hidden from everybody in the new org, its admin included, until a permission set or a profile shows it; only a required field is not. SandForge writes as that admin, and leaves a hidden field empty. So name in `permission-sets` the permission sets that show your fields, those your testers have:

```yaml
permission-sets: Sales_Access, Service_Access
```

They are given to the admin after your metadata is deployed and before the data goes in. A name the org does not have stops the step, which says which. When fields were left empty all the same, the step stays green and ends with a warning that names each one and says why.

## What it costs in scratch orgs

Each run takes one scratch org: one of your Dev Hub's daily count, and one active place until the job ends. [Salesforce gives](https://developer.salesforce.com/docs/platform/sfdx-dev/guide/sfdx-dev-scratch-orgs-editions-and-allocations.html) 3 active and 6 a day with Developer Edition, 40 and 80 with Enterprise Edition, 100 and 200 with Unlimited and Performance Editions.

- A new push can take the place of the run before it: add `concurrency: { group: 'org-${{ github.ref }}', cancel-in-progress: true }` to the job. The org of the cancelled run is deleted; it still counts in the day.
- `sandforge.yaml` is checked first: a file with a mistake costs no org.
- With no place left, the step is red and says so.
- An org that could not be deleted is named in a warning, and expires after its `days`.
- A runner that shuts down in the middle of a job, a spot machine for one, does not run the end of the job: its org stays, and holds a place, until its `days` are over.

## Pull requests from forks, and from Dependabot

GitHub gives a fork no secret, and Dependabot only those stored for it, so there is no org for them: the step says so in one sentence and ends green, with `ready` at `false`. That is what the `if` of the example reads: without it, your tests would run with no org. Set `fail-on-fork: true` to have the step red instead.

On `pull_request_target` and `workflow_run`, GitHub does give your secrets to a pull request from a fork. This action does not use them there. On `issue_comment`, GitHub does not say where the pull request comes from: check out no fork's code in such a job.

## What becomes of your key

- It is written to a file only while `sf` signs in to the Dev Hub and to the new org. The file is readable by the runner's user alone, in a folder of its own under `RUNNER_TEMP`, and it is removed before your metadata is deployed, your data loaded and your tests run.
- The end of the job deletes the org through the session `sf` already holds. The key is written again only when that session fails, for the time of one login.
- A cancelled job removes it too, and the end of the job looks for what a killed step left.
- This action puts it on no command line, in no output and in no line of the log, and starts no program with it in its environment.

Three things to know:

- GitHub itself hands the key to this action in its environment, when it starts and again at the end of the job, and a program that runs as the same user can read it there. So put this step before those that run your project's own code, `npm ci` included; and know that what your tests leave running can read the key at the end of the job.
- `sf`'s own sessions, for the Dev Hub and for the new org, stay on the runner until the end of the job: `sf org display` needs both. They end by themselves after a while, two hours without use by default; with the key gone, `sf` cannot renew one your tests left that long.
- Whoever can push a branch to your repository can change the workflow, and so read its secrets. That is how GitHub works, with or without this action. Give the CI user of your Dev Hub the rights to manage scratch orgs, and no more.

## What it never does

- It writes to no org but the one it has just created, and checks that before the first write. A production org is refused.
- In your Dev Hub, it creates that org and deletes it, by its username. It touches no other.
- It starts nothing on a pull request from outside, unless a private repository of yours is set to send its secrets there.
- It brings in no other package: it is a thousand lines of JavaScript, and the programs it runs are `sf`, `sandforge`, and `npm` to fetch them.

## Good to know

- It runs on Linux and macOS runners, with Node 22.20 or later, or 24.5 or later. `ubuntu-latest` has it; elsewhere, put `actions/setup-node` first.
- On a self-hosted runner, give each runner a user of its own: `sf` keeps its sessions by user. At the end of the job, `sf` forgets the two this action opened, on that machine alone: a token something copied before then works until it expires.
- `@v1` moves with each fix. Name a commit instead to hold one version.
- To open an org you kept, with a connected app, sign in from your machine through it: `sf org login jwt --username <username> --client-id <consumer key> --jwt-key-file server.key --instance-url https://test.salesforce.com`. An External Client App is not in the new org, and does not open it.

[MIT](LICENSE)
