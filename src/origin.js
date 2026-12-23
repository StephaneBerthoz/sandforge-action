/**
 * Whose code the run is about. GitHub gives a pull request from a fork no
 * secret, nor one from Dependabot; two events give a fork's all of them.
 */

/** The events that run with the repository's secrets on a pull request from outside. */
const WITH_SECRETS = ['pull_request_target', 'workflow_run'];

/** Whether the pull request behind the event comes from another repository. */
function fromFork(event) {
  const here = event.repository?.full_name;
  const heads = [
    ...(event.pull_request ? [event.pull_request.head?.repo] : []),
    ...(event.workflow_run ? [event.workflow_run.head_repository] : []),
  ];
  // The head of a fork deleted since names no repository.
  return heads.some((repo) => repo?.full_name !== here);
}

/**
 * Why no org is created for this run, in one sentence and what to do, or
 * undefined when one is.
 *
 * @param {{ eventName: string, event: object, actor: string, secretsGiven: boolean }} run
 */
export function noOrgFor({ eventName, event, actor, secretsGiven }) {
  const fork = fromFork(event);
  if (fork && WITH_SECRETS.includes(eventName)) {
    return `No scratch org for this run: ${eventName} gives your secrets to a pull request from a fork, and this action does not use them there. Run it on the pull_request event.`;
  }
  if (secretsGiven) return undefined;
  if (fork) {
    return 'No scratch org for this pull request: it comes from a fork, and GitHub gives a fork no secret. Push its branch to this repository to have one.';
  }
  if (actor === 'dependabot[bot]') {
    return 'No scratch org for this run: Dependabot started it, and GitHub gives it Dependabot secrets alone. Store the Dev Hub secrets there too to have one.';
  }
  return undefined;
}
