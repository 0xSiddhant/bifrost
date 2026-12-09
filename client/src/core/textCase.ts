/**
 * Words and camelCase, shared by the toolbox's case converter (PLAN-18) and
 * every download's file name (`fileNameFor`), so a title pasted into the Case
 * tool gives the same camelCase its download is named with.
 */

/**
 * Split any of the usual conventions into words.
 *
 * The two boundary rules run in order and both are needed: the first cuts
 * `fooBar`, the second cuts the *tail* of a run of capitals (`HTTPResponse` →
 * `HTTP` + `Response`) rather than exploding it into single letters.
 *
 * Unicode-aware (`\p{L}`, not `A-Za-z`): with an ASCII class, `Crème` splits on
 * its own accent into `Cr` + `me`, so every form would mangle a word the user
 * typed correctly. Combining marks (`\p{M}`) belong to their word for the same
 * reason: a Devanagari vowel sign, or a decomposed accent, is part of the letter
 * before it.
 */
export function splitWords(input: string): string[] {
  return input
    .replace(/(\p{Ll}|\p{N})(\p{Lu})/gu, '$1 $2')
    .replace(/(\p{Lu}+)(\p{Lu}\p{Ll})/gu, '$1 $2')
    .split(/[^\p{L}\p{M}\p{N}]+/u)
    .filter(Boolean);
}

export const capitalize = (word: string) =>
  word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();

/** `Runed Draupnir` → `runedDraupnir`; empty when `input` has no words. */
export function camelCase(input: string): string {
  return splitWords(input)
    .map((word, index) => (index === 0 ? word.toLowerCase() : capitalize(word)))
    .join('');
}
