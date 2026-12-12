/**
 * The few draft constants and helpers the first page load needs (PLAN-43):
 * every page starts the draft session, so a reloaded tab reclaims its id
 * wherever it lands. Everything else waits for an editor's chunk.
 */

export type DraftFeature = 'runestone' | 'edda' | 'groot' | 'atlas' | 'variant';

/**
 * A departure younger than this may be a reload still starting up (one
 * re-registers in about 300 ms). Its draft is offered at once all the same,
 * and looked at again once the departure is this old, so the offer goes if
 * the tab came back.
 */
export const RELOAD_WINDOW_MS = 3_000;
/**
 * A departed tab's drafts are kept this long, in case it comes back: Chrome
 * discarding a background tab, and a restored session, both leave a departure
 * behind and later return under the same tab id. Only full browser storage
 * removes one sooner.
 */
export const KEEP_CLOSED_MS = 30 * 24 * 60 * 60_000;
/** What was decided about a draft that is gone, kept this long for a claimant that stalled. */
export const TOMBSTONE_KEEP_MS = 10 * 60_000;

export const RECORD_PREFIX = 'bifrost.drafts.v1.r.';
export const LEFT_PREFIX = 'bifrost.drafts.v1.left.';

export const encodeKeyPart = (part: string): string =>
  encodeURIComponent(part).replace(/\./g, '%2E');

export function leftKey(tab: string): string {
  return `${LEFT_PREFIX}${encodeKeyPart(tab)}`;
}

/** What a closing tab leaves behind: which page lifetime left, and when. */
export interface Departure {
  instance: string;
  at: number;
}

/** Written last at `pagehide` (not persisted): synchronous, after every flush. */
export function departureValue(instance: string, at: number): string {
  return JSON.stringify({ instance, at } satisfies Departure);
}

/** A random id, from `getRandomValues` (not gated on a secure context, unlike `randomUUID`). */
export function randomId(): string {
  try {
    const bytes = new Uint8Array(10);
    crypto.getRandomValues(bytes);
    return Array.from(bytes, (b) => (b % 36).toString(36)).join('');
  } catch {
    // Deliberately silent: a browser without `crypto` still gets a usable id.
    return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
  }
}
