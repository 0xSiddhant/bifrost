/**
 * Identifier case conversion (PLAN-18).
 *
 * Everything runs through one word split (`splitWords` in `core/textCase`,
 * which every download's file name uses too), so the tool answers "what are the
 * words here?" once and every form is a join. That is what lets
 * `HTTPResponseCode` and `http_response_code` produce identical output — a
 * per-form regex would get the acronym right in some columns and wrong in
 * others.
 */

import { camelCase, capitalize, splitWords } from '../../../core/textCase';

export interface CaseForms {
  camel: string;
  pascal: string;
  snake: string;
  kebab: string;
  constant: string;
  title: string;
  sentence: string;
  slug: string;
  lower: string;
  upper: string;
}

const lower = (word: string) => word.toLowerCase();

/**
 * A URL/filename slug: ASCII only, diacritics folded rather than dropped
 * (`Crème Brûlée` → `creme-brulee`, not `crme-brle`).
 *
 * Runs through the same word split as every other form, so `HTTPResponseCode`
 * slugs to `http-response-code`. Slugging the raw string instead — the obvious
 * implementation — has no separators to work with in a camelCase input and
 * returns the whole thing as one word, which is exactly what live verification
 * caught.
 */
export function slugify(input: string): string {
  return splitWords(input.normalize('NFD').replace(/\p{M}/gu, ''))
    .map((word) => word.toLowerCase().replace(/[^a-z0-9]/g, ''))
    .filter(Boolean)
    .join('-');
}

export function convertCase(input: string): CaseForms {
  const words = splitWords(input);
  const empty = words.length === 0;
  return {
    camel: camelCase(input),
    pascal: words.map(capitalize).join(''),
    snake: words.map(lower).join('_'),
    kebab: words.map(lower).join('-'),
    constant: words.map((w) => w.toUpperCase()).join('_'),
    title: words.map(capitalize).join(' '),
    sentence: empty ? '' : [capitalize(words[0] ?? ''), ...words.slice(1).map(lower)].join(' '),
    slug: slugify(input),
    lower: words.map(lower).join(' '),
    upper: words.map((w) => w.toUpperCase()).join(' '),
  };
}
