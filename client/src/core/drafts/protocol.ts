import type { CoordBackend, CoordTx } from './coordinator';
import {
  KEEP_CLOSED_MS,
  LEFT_PREFIX,
  RECORD_PREFIX,
  RELOAD_WINDOW_MS,
  TOMBSTONE_KEEP_MS,
  departureValue,
  hashText,
  leftKey,
  makeEnvelope,
  parseDeparture,
  parseEnvelope,
  parseRecordKey,
  recordKey,
  type Departure,
  type DraftCodec,
  type DraftEnvelope,
  type DraftFeature,
  type RecordKeyParts,
} from './records';
import { STORAGE_FULL, storageErrorReason, type DraftStorage } from './storage';

/**
 * The cross-tab half of PLAN-43: which tabs have left, offering a departed
 * tab's draft to another tab exactly once, pruning old drafts, and recovering
 * the four pre-PLAN-43 single-slot drafts.
 *
 * **Departed, not closed.** No browser event tells a closing tab from one
 * that is reloading, navigating to another site, or being discarded to save
 * memory: Chrome fires the same `pagehide(persisted=false)` for all of them,
 * and a discarded tab, like a session the browser restores, comes back later
 * under the same tab id. So a tab counts as departed when (1) it left a
 * departure marker naming its page lifetime (written last, at `pagehide` with
 * `persisted === false`, after its drafts were flushed) and (2) the IndexedDB
 * registry still names that same lifetime: a reload, a Back navigation or a
 * returning tab registers a new one the moment it starts. A frozen or killed
 * tab, or one in the back/forward cache, writes no marker.
 *
 * **Nothing is taken from a departed tab** (owner, 2026-12-12), because it may
 * come back. Another tab is offered its draft at once, and a restore copies
 * it: the draft stays under its own tab, hidden from further offers, and is
 * that tab's again if it returns. A departed tab's drafts go only after
 * `KEEP_CLOSED_MS`, or sooner when browser storage is full and a tab needs
 * room for what is on screen (`makeRoom`).
 */

export { KEEP_CLOSED_MS, RELOAD_WINDOW_MS, TOMBSTONE_KEEP_MS } from './records';
/**
 * A claim older than this is assumed abandoned (its tab died mid-transfer) and
 * is reconciled: completed if its destination verifies, released if not. A
 * transfer takes milliseconds; neither outcome deletes the only copy.
 */
export const CLAIM_LEASE_MS = 30_000;

export interface ProtocolContext {
  local: DraftStorage;
  backend: CoordBackend;
  now: () => number;
}

export interface Me {
  tab: string;
  instance: string;
}

interface TabEntry {
  instance: string;
  at: number;
}

interface GoneEntry {
  phase: 'claimed' | 'done';
  reason: 'transferred' | 'pruned';
  /** The source tab's page lifetime this decision was made about. */
  srcInstance: string;
  at: number;
  by?: string;
  instance?: string;
  dest?: string;
  hash?: string;
  /** Where the claimed draft stands in newest-first order, to settle its workspace once done. */
  order?: Mark;
}

interface LegacyJournal {
  phase: 'claimed' | 'consumed';
  by: string;
  instance: string;
  dest: string;
  /** Hash of the legacy key's raw value this journal is about. */
  hash: string;
  /** Hash of the payload written to `dest`, to verify it later. */
  payloadHash: string;
  at: number;
}

const tabEntryKey = (tab: string) => `tab:${tab}`;
const goneKey = (key: string) => `gone:${key}`;
const legacyJournalKey = (feature: DraftFeature) => `legacy:${feature}`;
/** A departed tab's draft someone dismissed: not offered again, in any tab. */
const dismissedKey = (key: string) => `dismissed:${key}`;
/** The pre-update draft someone dismissed, by the hash of its raw value. */
const legacyDismissedKey = (feature: DraftFeature) => `dismissed-legacy:${feature}`;
/** An editor and workspace whose newest departed draft was settled (restored or dismissed). */
const settledKey = (feature: DraftFeature, workspace: string) => `settled:${feature}:${workspace}`;

/** A draft's place in newest-first order: its tab's departure, then its save, then its key. */
interface Mark {
  at: number;
  savedAt: number;
  key: string;
}

function asMark(value: unknown): Mark | null {
  const mark = value as Partial<Mark> | undefined;
  return mark &&
    typeof mark.at === 'number' &&
    typeof mark.savedAt === 'number' &&
    typeof mark.key === 'string'
    ? (mark as Mark)
    : null;
}

/** Negative when `a` comes first newest-first: the latest departure, then the latest save, then key order. */
const byNewest = (a: Mark, b: Mark): number =>
  b.at - a.at || b.savedAt - a.savedAt || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);

const markOf = (candidate: Candidate): Mark => ({
  at: candidate.departure.at,
  savedAt: candidate.savedAt,
  key: candidate.record.key,
});

/**
 * The newest departed draft for an editor and workspace was restored or
 * dismissed: from now on nothing that left at or before it is offered there
 * (newest wins, owner 2026-11-26). Kept apart from the draft itself, because
 * room-making may prune that draft, and its tab may come back, while older
 * ones stay for their own tabs (Codex on #141). Only ever moves forward.
 */
function settle(tx: CoordTx, parts: RecordKeyParts, mark: Mark): void {
  const key = settledKey(parts.feature, parts.workspace);
  const current = asMark(tx.get(key));
  if (!current || byNewest(mark, current) < 0) tx.put(key, mark);
}

interface Dismissal {
  /** The source tab's page lifetime (a tab draft), or the raw value's hash (legacy). */
  about: string;
  at: number;
}

function asDismissal(value: unknown): Dismissal | null {
  const entry = value as Partial<Dismissal> | undefined;
  return entry && typeof entry.about === 'string' ? (entry as Dismissal) : null;
}

interface Candidate {
  record: StoredRecord;
  departure: Departure;
  savedAt: number;
}

/** Newest first: the latest departure, then the latest save, then key order. */
const newestFirst = (a: Candidate, b: Candidate): number => byNewest(markOf(a), markOf(b));

/** Any stored payload, for verifying a destination by hash. */
const anyPayload: DraftCodec<unknown> = (raw) => (raw === undefined ? null : raw);
const payloadHash = (payload: unknown): string => hashText(JSON.stringify(payload));

function asTabEntry(value: unknown): TabEntry | null {
  const entry = value as Partial<TabEntry> | undefined;
  return entry && typeof entry.instance === 'string' ? (entry as TabEntry) : null;
}
function asGone(value: unknown): GoneEntry | null {
  const entry = value as Partial<GoneEntry> | undefined;
  return entry && (entry.phase === 'claimed' || entry.phase === 'done')
    ? (entry as GoneEntry)
    : null;
}
function asJournal(value: unknown): LegacyJournal | null {
  const entry = value as Partial<LegacyJournal> | undefined;
  return entry && (entry.phase === 'claimed' || entry.phase === 'consumed')
    ? (entry as LegacyJournal)
    : null;
}

interface StoredRecord {
  key: string;
  parts: RecordKeyParts;
}

function listRecords(local: DraftStorage): StoredRecord[] {
  const found: StoredRecord[] = [];
  for (const key of local.keys()) {
    if (!key.startsWith(RECORD_PREFIX)) continue;
    const parts = parseRecordKey(key);
    if (parts) found.push({ key, parts });
  }
  return found.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}

function tabFromLeftKey(key: string): string | null {
  try {
    return decodeURIComponent(key.slice(LEFT_PREFIX.length));
  } catch {
    return null;
  }
}

/** Every departed tab whose departure the registry confirms (no newer lifetime since). */
function confirmedDepartures(tx: CoordTx, local: DraftStorage): Map<string, Departure> {
  const departed = new Map<string, Departure>();
  for (const key of local.keys()) {
    if (!key.startsWith(LEFT_PREFIX)) continue;
    const tab = tabFromLeftKey(key);
    const departure = parseDeparture(local.get(key));
    if (!tab || !departure) continue;
    const entry = asTabEntry(tx.get(tabEntryKey(tab)));
    // No registry entry: the tab never registered (no IndexedDB there), so its
    // departure cannot be confirmed. Fail closed.
    if (entry && entry.instance === departure.instance) departed.set(tab, departure);
  }
  return departed;
}

/** True when the source tab has not started a new page lifetime since `srcInstance`. */
function notReclaimed(tx: CoordTx, tab: string, srcInstance: string): boolean {
  return asTabEntry(tx.get(tabEntryKey(tab)))?.instance === srcInstance;
}

function tryRemove(local: DraftStorage, key: string): boolean {
  try {
    local.remove(key);
    return true;
  } catch {
    // The caller keeps the tombstone or journal that hides the value instead.
    return false;
  }
}

/**
 * Claims whose tab died mid-transfer: complete them if the copy landed,
 * release them if not. Either way the source stays where it is.
 */
function reconcileClaims(tx: CoordTx, local: DraftStorage, now: number): void {
  for (const key of tx.keys()) {
    if (!key.startsWith('gone:')) continue;
    const gone = asGone(tx.get(key));
    if (!gone || gone.phase !== 'claimed' || now - gone.at <= CLAIM_LEASE_MS) continue;
    const destParts = gone.dest ? parseRecordKey(gone.dest) : null;
    const dest =
      destParts && gone.dest ? parseEnvelope(local.get(gone.dest), anyPayload, destParts) : null;
    if (dest && payloadHash(dest.payload) === gone.hash) {
      tx.put(key, { ...gone, phase: 'done', at: now } satisfies GoneEntry);
      const sourceParts = parseRecordKey(key.slice('gone:'.length));
      const order = asMark(gone.order);
      if (sourceParts && order) settle(tx, sourceParts, order);
    } else {
      tx.del(key);
    }
  }
}

/**
 * Start of a page lifetime: from now on this tab's earlier departure means
 * nothing. `stillCurrent` is asked inside the transaction: a tab that gave its
 * id up to a live twin while this waited must not write the twin's entry.
 */
export async function registerLifetime(
  ctx: ProtocolContext,
  me: Me,
  stillCurrent: () => boolean = () => true,
): Promise<boolean> {
  return ctx.backend.run((tx) => {
    if (!stillCurrent()) return false;
    tx.put(tabEntryKey(me.tab), { instance: me.instance, at: ctx.now() } satisfies TabEntry);
    // Decisions about this tab's records were about an earlier lifetime.
    for (const key of tx.keys()) {
      if (!key.startsWith('gone:')) continue;
      const parts = parseRecordKey(key.slice('gone:'.length));
      if (parts?.tab === me.tab) tx.del(key);
    }
    tryRemove(ctx.local, leftKey(me.tab));
    return true;
  });
}

/**
 * This page gave up a tab id it had registered (a live twin kept it): remove
 * the entry if it still names this page, so the twin's lifetime is the one on
 * record. The twin re-registers itself as well; whichever lands last is right.
 */
export async function releaseLifetime(ctx: ProtocolContext, former: Me): Promise<void> {
  await ctx.backend.run((tx) => {
    if (asTabEntry(tx.get(tabEntryKey(former.tab)))?.instance === former.instance)
      tx.del(tabEntryKey(former.tab));
  });
}

/** Written last at `pagehide` (not persisted): synchronous, after every flush. */
export function writeDeparture(local: DraftStorage, me: Me, at: number): void {
  local.set(leftKey(me.tab), departureValue(me.instance, at));
}

export interface FoundOffer<P> {
  key: string;
  envelope: DraftEnvelope<P>;
  /** The departed tab's page lifetime, for `dismissOffer`. */
  srcInstance: string;
}

export interface OfferSearch<P> {
  offer: FoundOffer<P> | null;
  /**
   * When to look again: the offered tab left so recently that it may be
   * reloading, and the offer should go if it comes back.
   */
  recheckAt: number | null;
}

/**
 * The one draft a blank tab may be offered for this editor and workspace: the
 * newest (latest departure, then latest save) of a departed tab, offered at
 * once. Once that one has been restored somewhere, claimed or dismissed,
 * nothing older is offered: the newest draft wins (owner, 2026-11-26), and
 * the older ones wait for their own tabs. A departure inside the reload
 * window comes with `recheckAt`.
 */
export async function findOffer<P>(
  ctx: ProtocolContext,
  me: Me,
  feature: DraftFeature,
  workspace: string,
  codec: DraftCodec<P>,
  worth: (payload: P) => boolean,
): Promise<OfferSearch<P>> {
  return ctx.backend.run((tx) => {
    const now = ctx.now();
    reconcileClaims(tx, ctx.local, now);
    const departed = confirmedDepartures(tx, ctx.local);
    const candidates: (Candidate & { envelope: DraftEnvelope<P> })[] = [];
    for (const record of listRecords(ctx.local)) {
      const { parts } = record;
      if (parts.feature !== feature || parts.workspace !== workspace || parts.tab === me.tab)
        continue;
      const departure = departed.get(parts.tab);
      if (!departure) continue;
      const envelope = parseEnvelope(ctx.local.get(record.key), codec, parts);
      if (!envelope || !worth(envelope.payload)) continue;
      candidates.push({ record, departure, savedAt: envelope.savedAt, envelope });
    }
    const newest = candidates.sort(newestFirst)[0];
    if (!newest) return { offer: null, recheckAt: null };
    const mark = asMark(tx.get(settledKey(feature, workspace)));
    if (mark && byNewest(markOf(newest), mark) >= 0) return { offer: null, recheckAt: null };
    const { record, departure } = newest;
    if (tx.get(goneKey(record.key)) !== undefined) return { offer: null, recheckAt: null };
    if (asDismissal(tx.get(dismissedKey(record.key)))?.about === departure.instance)
      return { offer: null, recheckAt: null };
    return {
      offer: { key: record.key, envelope: newest.envelope, srcInstance: departure.instance },
      recheckAt: now - departure.at < RELOAD_WINDOW_MS ? departure.at + RELOAD_WINDOW_MS : null,
    };
  });
}

/**
 * Not this one: a departed tab's draft the person dismissed is not offered
 * again, in this tab or any other, while that tab stays away. The draft
 * itself stays where it is (pruned by the usual rules); a tab that comes back
 * starts a new lifetime, and its drafts count afresh.
 */
export async function dismissOffer(
  ctx: ProtocolContext,
  sourceKey: string,
  srcInstance: string,
): Promise<void> {
  await ctx.backend.run((tx) => {
    tx.put(dismissedKey(sourceKey), { about: srcInstance, at: ctx.now() } satisfies Dismissal);
    const parts = parseRecordKey(sourceKey);
    const departure = parts ? confirmedDepartures(tx, ctx.local).get(parts.tab) : undefined;
    const envelope = parts ? parseEnvelope(ctx.local.get(sourceKey), anyPayload, parts) : null;
    if (parts && envelope && departure?.instance === srcInstance)
      settle(tx, parts, { at: departure.at, savedAt: envelope.savedAt, key: sourceKey });
  });
}

/**
 * Make about `need` characters of room when browser storage is full: the
 * session's `makeRoom`. Resolves to what was freed, 0 when nothing could go.
 */
export type MakeRoom = (need: number) => Promise<number>;

export type AcceptResult<P> =
  | { status: 'ok'; payload: P; savedAt: number; warning?: string }
  | { status: 'gone' }
  /** This tab already holds a draft for the workspace: never overwritten, the offer stays put. */
  | { status: 'own' }
  | { status: 'failed'; reason: string };

/** True when this tab already holds a readable record at `dest`. */
function holdsOwn(local: DraftStorage, dest: string, parts: RecordKeyParts): boolean {
  return parseEnvelope(local.get(dest), anyPayload, parts) !== null;
}

/** Write `payload` as this tab's record and read it back; null on success, else why not. */
function writeVerified(local: DraftStorage, key: string, raw: string): string | null {
  try {
    local.set(key, raw);
    if (local.get(key) === raw) return null;
    tryRemove(local, key);
    return 'the copy did not read back';
  } catch (error) {
    return storageErrorReason(error);
  }
}

/**
 * What a restore holds once it has claimed a draft: where the copy goes, and
 * how to read, release and complete the claim (a departed tab's `gone:`
 * entry, or the pre-update draft's journal).
 */
interface Transfer<P, E> {
  dest: string;
  destParts: RecordKeyParts;
  claimed: { payload: P; savedAt: number };
  /**
   * The claim now: 'done' when another tab's reconciliation completed it for
   * this one; 'taken' when another tab's claim on the same draft replaced
   * it; 'lost' when it is gone and nothing records where the draft went.
   */
  claim: (tx: CoordTx) => 'done' | 'taken' | 'lost' | { held: E };
  /** Drop this lifetime's claim, if it still holds it. */
  release: (tx: CoordTx) => void;
  /**
   * Mark the claim done. Returns what removes the source once that has
   * committed (true when removed or no longer there), or null when the
   * source stays (a departed tab's draft always does).
   */
  complete: (tx: CoordTx, held: E) => (() => boolean) | null;
  /** The claimed draft is still where it was offered from. */
  sourceKept: () => boolean;
  /** Said when `complete`'s removal of the source failed. */
  keptSourceWarning?: string;
}

/**
 * Write this tab's copy of a claimed draft, verify it, and complete the
 * claim. This tab's own newer work wins over the restore, up to the moment
 * the transfer completes: a record of its own at the destination (the mirror
 * can write while a claim is awaited), or a buffer that changed on screen
 * since the restore began (`unchanged` false; the mirror is debounced and may
 * not have written yet). Then the restore stands down: the claim is
 * released, the source stays where it was, and the copy this restore wrote is
 * removed.
 *
 * No step leaves the draft nowhere. A departed tab's draft is never removed
 * by a restore; the pre-update draft's old key is removed only after the
 * transaction that marks the transfer done has committed (localStorage does
 * not roll back with IndexedDB). This tab's copy is removed only while
 * another copy is known to exist: the source, or another tab's claim on the
 * same draft. A restore that cannot stand down without losing the draft
 * completes instead, and a change that lands after the transfer completed
 * gives way to the draft the person asked for. Where it cannot tell, it keeps
 * a second copy rather than none.
 */
async function finishTransfer<P, E>(
  ctx: ProtocolContext,
  t: Transfer<P, E>,
  unchanged: () => boolean,
  room?: MakeRoom,
): Promise<AcceptResult<P>> {
  const own = () => holdsOwn(ctx.local, t.dest, t.destParts);
  const release = () =>
    ctx.backend.run(t.release).catch(() => {
      // The lease runs out and reconciliation releases it: this tab's copy of
      // the claimed draft is not there, so the source stays.
    });

  // Asked again with nothing awaited between this and the write: the claim's
  // transaction gave the mirror, and the person, time to act.
  if (!unchanged() || own()) {
    await release();
    return { status: 'own' };
  }
  const raw = JSON.stringify(makeEnvelope(t.destParts, t.claimed.payload, t.claimed.savedAt));
  let writeFailure = writeVerified(ctx.local, t.dest, raw);
  // Full: room is made while the claim is held, a round at a time until the
  // copy fits or nothing more can go. Every tab's room-making and sweep pass
  // over a claimed draft, so none can take the one being restored, here or
  // in another tab (Codex on #141).
  while (writeFailure === STORAGE_FULL && room) {
    if ((await room(t.dest.length + raw.length)) === 0) break;
    if (!unchanged() || own()) {
      await release();
      return { status: 'own' };
    }
    writeFailure = writeVerified(ctx.local, t.dest, raw);
  }
  if (writeFailure) {
    await release();
    return { status: 'failed', reason: writeFailure };
  }
  const ours = () => ctx.local.get(t.dest) === raw;
  const dropCopy = () => {
    if (ours()) tryRemove(ctx.local, t.dest);
  };
  /** Newer work here, and the restore can step aside without losing the draft. */
  const standDown = () => (!unchanged() || (!ours() && own())) && t.sourceKept();
  /** This tab's copy, put back if something removed it, but never over a draft of its own. */
  const restoreCopy = () => (ours() || own() ? null : writeVerified(ctx.local, t.dest, raw));

  let outcome: 'taken' | 'lost' | 'own' | { failed: string } | { done: (() => boolean) | null };
  try {
    outcome = await ctx.backend.run((tx) => {
      const claim = t.claim(tx);
      // Stalled past the lease, another tab's reconciliation found this tab's
      // copy verified and completed the transfer for it: that is success.
      if (claim === 'done') return { done: null };
      if (claim === 'taken' || claim === 'lost') return claim;
      if (standDown()) {
        dropCopy();
        t.release(tx);
        return 'own';
      }
      // Removed meanwhile (a mirror tick armed before the restore, with
      // nothing worth keeping on screen): put it back before completing.
      const failure = restoreCopy();
      if (failure) {
        t.release(tx);
        return { failed: failure };
      }
      return { done: t.complete(tx, claim.held) };
    });
  } catch (error) {
    // Nothing of the completing transaction committed, and the source was
    // not touched. The claim still names this tab: reconciliation completes
    // it while this tab's copy is there, or releases it once it is not.
    if (standDown()) {
      dropCopy();
      return { status: 'own' };
    }
    restoreCopy();
    return {
      status: 'ok',
      payload: t.claimed.payload,
      savedAt: t.claimed.savedAt,
      warning: `the transfer could not be marked complete (${storageErrorReason(error)})`,
    };
  }
  if (outcome === 'taken' || (outcome === 'lost' && t.sourceKept())) {
    // Another tab holds the draft, or its source still does: this tab's
    // copy would be a second one.
    dropCopy();
    return own() ? { status: 'own' } : { status: 'gone' };
  }
  if (outcome === 'lost') {
    // The claim is gone and so is the source, with nothing to say where the
    // draft went (pruned while this tab stalled, or cleared by its own tab
    // after coming back). This tab's copy may be the only one left: it
    // stays, and is shown.
    restoreCopy();
    return { status: 'ok', payload: t.claimed.payload, savedAt: t.claimed.savedAt };
  }
  if (outcome === 'own') return { status: 'own' };
  if ('failed' in outcome) return { status: 'failed', reason: outcome.failed };
  const removed = outcome.done ? outcome.done() : true;
  return {
    status: 'ok',
    payload: t.claimed.payload,
    savedAt: t.claimed.savedAt,
    ...(removed || !t.keptSourceWarning ? {} : { warning: t.keptSourceWarning }),
  };
}

/**
 * Copy a departed tab's draft into this tab, once: claim it, write and verify
 * this tab's copy, then mark the claim done. The source stays where it is,
 * hidden from further offers, so a tab that was only discarded still finds
 * its draft when it comes back. A failed write releases the claim; a lost
 * claim removes the copy, so two tabs never both restore it. `unchanged` says
 * whether the buffer on screen is still what it was when the person chose to
 * restore: see `finishTransfer`.
 */
export async function acceptOffer<P>(
  ctx: ProtocolContext,
  me: Me,
  sourceKey: string,
  codec: DraftCodec<P>,
  unchanged: () => boolean = () => true,
  room?: MakeRoom,
): Promise<AcceptResult<P>> {
  const source = parseRecordKey(sourceKey);
  if (!source) return { status: 'gone' };
  const destParts: RecordKeyParts = { ...source, tab: me.tab };
  const dest = recordKey(source.feature, me.tab, source.workspace);
  const tombstone = goneKey(sourceKey);

  let claimed: DraftEnvelope<P> | 'own' | null;
  try {
    claimed = await ctx.backend.run((tx) => {
      const now = ctx.now();
      reconcileClaims(tx, ctx.local, now);
      // This tab's own draft for the workspace is never overwritten: it was
      // typed after the offer appeared, and is newer work than the offer.
      if (!unchanged() || holdsOwn(ctx.local, dest, destParts)) return 'own' as const;
      // A tab that came back (it was reloading) keeps its draft to itself.
      const departure = confirmedDepartures(tx, ctx.local).get(source.tab);
      if (!departure) return null;
      if (tx.get(tombstone) !== undefined) return null;
      const envelope = parseEnvelope(ctx.local.get(sourceKey), codec, source);
      if (!envelope) return null;
      tx.put(tombstone, {
        phase: 'claimed',
        reason: 'transferred',
        srcInstance: departure.instance,
        at: now,
        by: me.tab,
        instance: me.instance,
        dest,
        hash: payloadHash(envelope.payload),
        order: { at: departure.at, savedAt: envelope.savedAt, key: sourceKey },
      } satisfies GoneEntry);
      return envelope;
    });
  } catch (error) {
    return { status: 'failed', reason: `draft coordination failed (${storageErrorReason(error)})` };
  }
  if (claimed === 'own') return { status: 'own' };
  if (!claimed) return { status: 'gone' };
  const claimedHash = payloadHash(claimed.payload);

  return finishTransfer(
    ctx,
    {
      dest,
      destParts,
      claimed,
      claim: (tx) => {
        const gone = asGone(tx.get(tombstone));
        if (gone?.instance === me.instance && gone.dest === dest) {
          if (gone.phase === 'done') return 'done';
          if (gone.phase === 'claimed') return { held: gone };
        }
        // Another tab's claim on this same draft; anything else (a prune, a
        // later lifetime's draft) says nothing about where this one went.
        if (gone?.instance && gone.instance !== me.instance && gone.hash === claimedHash)
          return 'taken';
        return 'lost';
      },
      release: (tx) => {
        const gone = asGone(tx.get(tombstone));
        if (gone?.phase === 'claimed' && gone.instance === me.instance) tx.del(tombstone);
      },
      complete: (tx, gone) => {
        // Done, and hidden from further offers; the source stays with its tab.
        tx.put(tombstone, { ...gone, phase: 'done', at: ctx.now() } satisfies GoneEntry);
        const order = asMark(gone.order);
        if (order) settle(tx, source, order);
        return null;
      },
      sourceKept: () => ctx.local.get(sourceKey) !== null,
    },
    unchanged,
    room,
  );
}

export interface SweepFeature {
  codec: DraftCodec<unknown>;
}

/** A departed tab's valid draft, and what was decided about it. */
interface DepartedDraft extends Candidate {
  /** Restored somewhere or dismissed: its text is elsewhere, or was turned down. */
  settled: boolean;
  /** A claim on it is live: mid-transfer. */
  claimed: boolean;
  /** What removing it frees, in characters. */
  size: number;
}

/**
 * Every departed tab's draft that could be pruned: never this tab's own, one
 * this tab is offering right now (`protect`), or a corrupt or unknown record,
 * which is never deleted.
 */
function departedDrafts(
  tx: CoordTx,
  local: DraftStorage,
  me: Me,
  features: Partial<Record<DraftFeature, SweepFeature>>,
  protect: ReadonlySet<string>,
): DepartedDraft[] {
  const departed = confirmedDepartures(tx, local);
  const found: DepartedDraft[] = [];
  for (const record of listRecords(local)) {
    if (record.parts.tab === me.tab || protect.has(record.key)) continue;
    const departure = departed.get(record.parts.tab);
    const spec = features[record.parts.feature];
    if (!departure || !spec) continue;
    const raw = local.get(record.key);
    const envelope = parseEnvelope(raw, spec.codec, record.parts);
    if (!envelope || raw === null) continue;
    const gone = asGone(tx.get(goneKey(record.key)));
    const dismissal = asDismissal(tx.get(dismissedKey(record.key)));
    found.push({
      record,
      departure,
      savedAt: envelope.savedAt,
      settled: gone?.phase === 'done' || dismissal?.about === departure.instance,
      claimed: gone?.phase === 'claimed',
      size: record.key.length + raw.length,
    });
  }
  return found;
}

/** Remove a departed tab's draft, leaving a tombstone in case the removal does not take. */
function prune(tx: CoordTx, local: DraftStorage, entry: DepartedDraft, now: number): boolean {
  tx.put(goneKey(entry.record.key), {
    phase: 'done',
    reason: 'pruned',
    srcInstance: entry.departure.instance,
    at: now,
  } satisfies GoneEntry);
  return tryRemove(local, entry.record.key);
}

/**
 * Tombstones and dismissals whose record is gone, decisions about a tab that
 * came back, and departed tabs with nothing left to decide about.
 */
function housekeeping(tx: CoordTx, local: DraftStorage, now: number): void {
  const present = new Set(listRecords(local).map((record) => record.key));
  for (const key of tx.keys()) {
    if (key.startsWith('dismissed:') && !present.has(key.slice('dismissed:'.length))) tx.del(key);
  }
  for (const key of tx.keys()) {
    if (!key.startsWith('gone:')) continue;
    const gone = asGone(tx.get(key));
    if (!gone || gone.phase !== 'done') continue;
    const source = key.slice('gone:'.length);
    if (present.has(source)) {
      // Restored elsewhere: hidden from offers while its tab stays away. A
      // tab that came back owns it again (its registration clears this too).
      const parts = parseRecordKey(source);
      if (parts && !notReclaimed(tx, parts.tab, gone.srcInstance)) tx.del(key);
      continue;
    }
    // The record is gone. The decision is kept a while longer: a claimant
    // that stalled past its lease must still find what became of it.
    if (now - gone.at > TOMBSTONE_KEEP_MS) tx.del(key);
  }
  // A workspace's decision, once no departed draft that left at or before it
  // is left there to hold back.
  const departed = confirmedDepartures(tx, local);
  for (const key of tx.keys()) {
    if (!key.startsWith('settled:')) continue;
    const mark = asMark(tx.get(key));
    const held = [...present].some((recordKey) => {
      const parts = parseRecordKey(recordKey);
      const departure = parts ? departed.get(parts.tab) : undefined;
      return (
        parts !== null &&
        departure !== undefined &&
        settledKey(parts.feature, parts.workspace) === key &&
        mark !== null &&
        departure.at <= mark.at
      );
    });
    if (!held) tx.del(key);
  }
  for (const [tab, departure] of departed) {
    if (now - departure.at < RELOAD_WINDOW_MS) continue;
    const hasRecords = [...present].some((key) => parseRecordKey(key)?.tab === tab);
    const hasClaims = tx
      .keys()
      .some((key) => key.startsWith('gone:') && parseRecordKey(key.slice(5))?.tab === tab);
    if (hasRecords || hasClaims) continue;
    if (tryRemove(local, leftKey(tab))) tx.del(tabEntryKey(tab));
  }
}

/**
 * Prune departed tabs' drafts once they are older than `KEEP_CLOSED_MS`
 * (owner, 2026-12-12): a tab that only looks closed (discarded, or in a
 * session the browser will restore) may come back for them until then. A
 * draft mid-transfer is left for its claim to settle.
 */
export async function sweep(
  ctx: ProtocolContext,
  me: Me,
  features: Partial<Record<DraftFeature, SweepFeature>>,
  protect: ReadonlySet<string> = new Set(),
): Promise<number> {
  return ctx.backend.run((tx) => {
    const now = ctx.now();
    reconcileClaims(tx, ctx.local, now);
    let pruned = 0;
    for (const entry of departedDrafts(tx, ctx.local, me, features, protect)) {
      if (entry.claimed || now - entry.departure.at < KEEP_CLOSED_MS) continue;
      prune(tx, ctx.local, entry, now);
      pruned += 1;
    }
    housekeeping(tx, ctx.local, now);
    return pruned;
  });
}

/**
 * Browser storage is full and this tab needs about `need` more characters to
 * keep what is on screen: free them from departed tabs' drafts, whatever
 * their age (owner, 2026-12-12). In order: settled ones (restored somewhere,
 * or dismissed); then ones no tab can be offered, older than the newest for
 * their editor and workspace; then the newest, which another tab may be
 * offering right now (Codex on #141). Oldest departure first within each.
 * The same drafts are spared as by the sweep, and one mid-transfer. Returns
 * the characters freed: 0 when nothing could go.
 */
export async function makeRoom(
  ctx: ProtocolContext,
  me: Me,
  features: Partial<Record<DraftFeature, SweepFeature>>,
  need: number,
  protect: ReadonlySet<string> = new Set(),
): Promise<number> {
  return ctx.backend.run((tx) => {
    const now = ctx.now();
    reconcileClaims(tx, ctx.local, now);
    const drafts = departedDrafts(tx, ctx.local, me, features, protect);
    const slot = (entry: DepartedDraft) =>
      `${entry.record.parts.feature}\u0000${entry.record.parts.workspace}`;
    const newest = new Map<string, DepartedDraft>();
    for (const entry of drafts) {
      const current = newest.get(slot(entry));
      if (!current || newestFirst(entry, current) < 0) newest.set(slot(entry), entry);
    }
    const rank = (entry: DepartedDraft) =>
      entry.settled ? 0 : newest.get(slot(entry)) !== entry ? 1 : 2;
    const order = drafts
      .filter((entry) => !entry.claimed)
      .sort((a, b) => rank(a) - rank(b) || newestFirst(b, a));
    let freed = 0;
    for (const entry of order) {
      if (freed >= need) break;
      if (prune(tx, ctx.local, entry, now)) freed += entry.size;
    }
    return freed;
  });
}

// ── legacy single-slot drafts (before PLAN-43) ─────────────────────────────

export const LEGACY_KEYS: Partial<Record<DraftFeature, string>> = {
  runestone: 'bifrost.runestone.draft',
  edda: 'bifrost.edda.draft',
  groot: 'bifrost.groot.draft',
  atlas: 'bifrost.atlas.draft',
};

export interface LegacyParse<P> {
  /** The old record's raw JSON → this editor's payload, or null when invalid or blank. */
  parse: (raw: string) => { payload: P; savedAt: number } | null;
}

export interface LegacyOffer<P> {
  payload: P;
  savedAt: number;
  /** Hash of the old key's raw value, for `dismissLegacy`. */
  hash: string;
}

function reconcileLegacy(
  tx: CoordTx,
  local: DraftStorage,
  feature: DraftFeature,
  legacyKey: string,
  now: number,
): void {
  const journal = asJournal(tx.get(legacyJournalKey(feature)));
  if (!journal) return;
  const raw = local.get(legacyKey);
  if (journal.phase === 'consumed') {
    // Consumed and gone: nothing left to remember. A value an older tab wrote
    // since has another hash and is offered on its own merits.
    if (raw === null) tx.del(legacyJournalKey(feature));
    else if (hashText(raw) === journal.hash) tryRemove(local, legacyKey);
    return;
  }
  if (now - journal.at <= CLAIM_LEASE_MS) return;
  const destParts = parseRecordKey(journal.dest);
  const dest = destParts ? parseEnvelope(local.get(journal.dest), anyPayload, destParts) : null;
  if (dest && payloadHash(dest.payload) === journal.payloadHash) {
    tx.put(legacyJournalKey(feature), {
      ...journal,
      phase: 'consumed',
      at: now,
    } satisfies LegacyJournal);
    if (raw !== null && hashText(raw) === journal.hash) tryRemove(local, legacyKey);
  } else {
    tx.del(legacyJournalKey(feature));
  }
}

/** The pre-update draft this editor may offer, or null (none, blank, claimed or consumed). */
export async function findLegacy<P>(
  ctx: ProtocolContext,
  feature: DraftFeature,
  legacy: LegacyParse<P>,
): Promise<LegacyOffer<P> | null> {
  const legacyKey = LEGACY_KEYS[feature];
  if (!legacyKey) return null;
  return ctx.backend.run((tx) => {
    reconcileLegacy(tx, ctx.local, feature, legacyKey, ctx.now());
    const raw = ctx.local.get(legacyKey);
    if (raw === null) {
      tx.del(legacyDismissedKey(feature));
      return null;
    }
    const parsed = legacy.parse(raw);
    if (!parsed) return null;
    const hash = hashText(raw);
    const journal = asJournal(tx.get(legacyJournalKey(feature)));
    if (journal?.phase === 'claimed') return null;
    if (journal?.phase === 'consumed' && journal.hash === hash) return null;
    if (asDismissal(tx.get(legacyDismissedKey(feature)))?.about === hash) return null;
    return { ...parsed, hash };
  });
}

/**
 * Not this one: the pre-update draft the person dismissed is not offered
 * again, in any tab, while the old key holds the same value. The value itself
 * stays (an older build may still read it); a different value is offered on
 * its own merits.
 */
export async function dismissLegacy(
  ctx: ProtocolContext,
  feature: DraftFeature,
  hash: string,
): Promise<void> {
  await ctx.backend.run((tx) => {
    tx.put(legacyDismissedKey(feature), { about: hash, at: ctx.now() } satisfies Dismissal);
  });
}

/**
 * Take the pre-update draft into this tab's scratch workspace, once: journal
 * the claim and its destination, write and verify the copy, then mark the
 * journal consumed and remove the old key. The old value is never removed
 * before this tab's copy has read back, and never if it changed meanwhile.
 * `unchanged`: as for `acceptOffer`.
 */
export async function acceptLegacy<P>(
  ctx: ProtocolContext,
  me: Me,
  feature: DraftFeature,
  workspace: string,
  legacy: LegacyParse<P>,
  unchanged: () => boolean = () => true,
  room?: MakeRoom,
): Promise<AcceptResult<P>> {
  const legacyKey = LEGACY_KEYS[feature];
  if (!legacyKey) return { status: 'gone' };
  const destParts: RecordKeyParts = { feature, tab: me.tab, workspace };
  const dest = recordKey(feature, me.tab, workspace);
  const journalKey = legacyJournalKey(feature);

  let claimed: { payload: P; savedAt: number; hash: string } | 'own' | null;
  try {
    claimed = await ctx.backend.run((tx) => {
      const now = ctx.now();
      reconcileLegacy(tx, ctx.local, feature, legacyKey, now);
      if (!unchanged() || holdsOwn(ctx.local, dest, destParts)) return 'own' as const;
      const raw = ctx.local.get(legacyKey);
      if (raw === null) return null;
      const parsed = legacy.parse(raw);
      if (!parsed) return null;
      const hash = hashText(raw);
      const journal = asJournal(tx.get(journalKey));
      if (journal?.phase === 'claimed') return null;
      if (journal?.phase === 'consumed' && journal.hash === hash) return null;
      tx.put(journalKey, {
        phase: 'claimed',
        by: me.tab,
        instance: me.instance,
        dest,
        hash,
        payloadHash: payloadHash(parsed.payload),
        at: now,
      } satisfies LegacyJournal);
      return { ...parsed, hash };
    });
  } catch (error) {
    return { status: 'failed', reason: `draft coordination failed (${storageErrorReason(error)})` };
  }
  if (claimed === 'own') return { status: 'own' };
  if (!claimed) return { status: 'gone' };
  const claimedHash = claimed.hash;
  /** The old key still holds the value that was claimed (an older build may write a new one). */
  const stillThere = () => {
    const current = ctx.local.get(legacyKey);
    return current !== null && hashText(current) === claimedHash;
  };

  return finishTransfer(
    ctx,
    {
      dest,
      destParts,
      claimed,
      claim: (tx) => {
        const journal = asJournal(tx.get(journalKey));
        if (journal?.instance === me.instance && journal.dest === dest) {
          if (journal.phase === 'consumed') return 'done';
          return { held: journal };
        }
        // A consumed journal is cleared once the old key is empty, so its
        // absence does not mean another tab has the value.
        if (journal && journal.instance !== me.instance && journal.hash === claimedHash)
          return 'taken';
        return 'lost';
      },
      release: (tx) => {
        const journal = asJournal(tx.get(journalKey));
        if (journal?.phase === 'claimed' && journal.instance === me.instance) tx.del(journalKey);
      },
      complete: (tx, journal) => {
        tx.put(journalKey, {
          ...journal,
          phase: 'consumed',
          at: ctx.now(),
        } satisfies LegacyJournal);
        return () => !stillThere() || tryRemove(ctx.local, legacyKey);
      },
      sourceKept: stillThere,
      keptSourceWarning: 'the old copy could not be removed; it will not be offered again',
    },
    unchanged,
    room,
  );
}
