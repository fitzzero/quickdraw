/**
 * Why an app can't start, a sentence for each reason, when that is all there
 * is to say: the log needs no stack beside it.
 */
export class Refusal extends Error {
  public readonly reasons: readonly string[];

  public constructor(reasons: readonly string[], options?: ErrorOptions) {
    super(reasons.join("\n"), options);
    this.reasons = reasons;
  }
}
