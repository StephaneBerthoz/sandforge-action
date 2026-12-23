/** Why the step stops, in words for the person who reads its log. */
export class Refusal extends Error {}

/** The job was cancelled while the step ran. */
export class Stopped extends Error {
  constructor() {
    super('The job was cancelled.');
  }
}
