/**
 * The one wording of an INVALID_INPUT message (X27 §9.4): the input, what is
 * wrong with it, and what is accepted, as `<input>: <problem>. <accepted>.`
 * A leaf module so the schema describer and the guards can share it without
 * importing the error map.
 */

/** A sentence ends in exactly one full stop, whether or not the caller wrote one. */
function sentence(text: string): string {
  return text.endsWith('.') ? text : `${text}.`;
}

/**
 * `input` names the argument by its path (`filter`, `pipeline[2]`), `problem`
 * is what is wrong with it, `accepted` is what would have been fine. None of
 * them may repeat a value the Agent sent: a key or an operator goes through
 * `echoKey` first.
 */
export function invalidInputText(input: string, problem: string, accepted: string): string {
  return `${input}: ${sentence(problem)} ${sentence(accepted)}`;
}
