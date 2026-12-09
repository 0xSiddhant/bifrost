/**
 * A script's name, read from its own code: what Loki's download is called.
 *
 * The first function or class the code names, in source order: a function
 * declaration, a function or arrow bound to a name (`const add = (a, b) => …`),
 * or a class. Failing those, the first variable declared at the top level, so
 * a loop counter or a callback's local never names the file. A one-character
 * name says nothing about a file and is passed over. `null` when nothing
 * qualifies, and the caller picks its own fallback.
 *
 * Comments, strings, templates and regex literals are masked first (`scanJs`),
 * so `// function fake` names nothing. Only the head of a long script is read:
 * its name is near the top, and the page asks on every keystroke.
 */

import { scanJs } from './scan';

const READ_LIMIT = 64 * 1024;

const IDENT = String.raw`[\p{ID_Start}_$][\p{ID_Continue}$‌‍]*`;
const BINDING = String.raw`\b(?:const|let|var)\s+(${IDENT})`;

/** Each captures the name it gives; the earliest match across them wins. */
const NAMED_CODE = [
  new RegExp(String.raw`\bfunction\b\s*\*?\s*(${IDENT})`, 'gu'),
  new RegExp(
    String.raw`${BINDING}\s*=\s*(?:async\b\s*)?(?:function\b|\([^()]*\)\s*=>|${IDENT}\s*=>)`,
    'gu',
  ),
  new RegExp(String.raw`\bclass\s+(?!extends\b)(${IDENT})`, 'gu'),
];
const VARIABLE = new RegExp(BINDING, 'gu');

const NESTING: Readonly<Record<string, number>> = {
  '{': 1,
  '(': 1,
  '[': 1,
  '}': -1,
  ')': -1,
  ']': -1,
};

const meaningful = (name: string | undefined): name is string =>
  name !== undefined && [...name].length > 1;

/** The source with every non-code segment reduced to a space. */
function codeOnly(source: string): string {
  return scanJs(source)
    .map((segment) =>
      segment.type === 'code' ? source.slice(segment.start, segment.end) : ' ',
    )
    .join('');
}

function firstNamedCode(code: string): string | null {
  let best: { index: number; name: string } | null = null;
  for (const pattern of NAMED_CODE) {
    for (const match of code.matchAll(pattern)) {
      if (best && match.index >= best.index) break;
      if (meaningful(match[1])) {
        best = { index: match.index, name: match[1] };
        break;
      }
    }
  }
  return best?.name ?? null;
}

function firstTopLevelVariable(code: string): string | null {
  let depth = 0;
  let at = 0;
  for (const match of code.matchAll(VARIABLE)) {
    for (; at < match.index; at += 1) depth += NESTING[code[at] ?? ''] ?? 0;
    if (depth <= 0 && meaningful(match[1])) return match[1];
  }
  return null;
}

export function scriptName(source: string): string | null {
  const code = codeOnly(source.slice(0, READ_LIMIT));
  return firstNamedCode(code) ?? firstTopLevelVariable(code);
}
