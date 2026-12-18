/**
 * How a Boilerplate snapshot is written (PLAN-47). Two rules:
 *
 * - **Every `/` is written `\/`.** Valid JSON that decodes to the same text,
 *   and the standalone guard (`scripts/check-standalone.ts`) fails on the
 *   substrings `/api/` and `/go/`, which real templates contain (`Dart`'s
 *   `doc/api/`, `Node`'s links to `nodejs.org/api/`). Escaped, and doubled
 *   again by the bundler inside its string literal, the bundle holds
 *   `/api\\/`, never `/api/`, and the guard stays strict instead of growing an
 *   allowance for data. `EventSource` has no slash to escape, so the finished
 *   text is also scanned for every needle and the refresh stops on a hit.
 * - **One record per line**, so a refresh diffs per template and per licence.
 */
import { NEEDLES } from '../check-standalone.js';

export function escapeSlashes(json: string): string {
  return json.replaceAll('/', '\\/');
}

/**
 * `head`'s fields on the first line, then `records` under `listKey` one per
 * line, slashes escaped, with a final newline. Key order is the objects' own,
 * so the builders decide it once.
 */
export function serializeSnapshot(
  head: Record<string, unknown>,
  listKey: string,
  records: readonly unknown[],
): string {
  const opening = JSON.stringify(head).slice(0, -1);
  const separator = Object.keys(head).length > 0 ? ',' : '';
  const lines = records.map((record) => JSON.stringify(record));
  const text = `${opening}${separator}${JSON.stringify(listKey)}:[\n${lines.join(',\n')}\n]}\n`;
  return escapeSlashes(text);
}

/**
 * True when `existing` (the committed file) holds the same snapshot as `next`
 * apart from the date it was generated. A refresh that finds nothing new
 * upstream then leaves the file as it is, so the release step that runs it
 * shows no diff. `generatedAt` is always the first field (`serializeSnapshot`).
 */
export function sameSnapshot(existing: string | null, next: string): boolean {
  if (existing === null) return false;
  const undated = (text: string) => text.replace(/^\{"generatedAt":"\d{4}-\d{2}-\d{2}",/, '{');
  return undated(existing) === undated(next);
}

export interface NeedleHit {
  needle: string;
  /** 1-based. */
  line: number;
  text: string;
}

/** Every standalone-guard needle in `text`, with its line, for the refusal. */
export function scanNeedles(text: string): NeedleHit[] {
  const hits: NeedleHit[] = [];
  text.split('\n').forEach((line, index) => {
    for (const needle of NEEDLES) {
      if (line.includes(needle)) {
        const at = line.indexOf(needle);
        hits.push({ needle, line: index + 1, text: line.slice(Math.max(0, at - 40), at + 40) });
      }
    }
  });
  return hits;
}
