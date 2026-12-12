import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { log } from './log';
import {
  acceptLegacy,
  acceptOffer,
  dismissLegacy,
  dismissOffer,
  findLegacy,
  findOffer,
  type AcceptResult,
  type LegacyParse,
} from './drafts/protocol';
import {
  SCRATCH,
  makeEnvelope,
  parseEnvelope,
  recordKey,
  type DraftCodec,
  type DraftEnvelope,
  type DraftFeature,
} from './drafts/records';
import { draftSession } from './drafts/session';
import { isStorageFull, roomNeeded, storageErrorReason } from './drafts/storage';

/**
 * Keeps an Ollivanders editor's unsaved work in this browser, per tab
 * (PLAN-43). The rules:
 *
 * - **One record per tab, editor and workspace.** A workspace is the scratch
 *   editor, a saved document (by id) or, for Variant, the tab's whole
 *   workbench. Two tabs on the same editor never write the same key, and
 *   saving, clearing or discarding touches only this tab's record for the
 *   workspace on screen.
 * - **The record mirrors the buffer** on a 500 ms debounce: content worth
 *   keeping (`keep`) is written, a buffer with nothing worth keeping removes
 *   the record. Hiding or leaving the page, unmounting and switching workspace
 *   flush what is on screen at once, and a flush only ever writes, never
 *   removes: under StrictMode it runs before the page's restore has landed.
 * - **This tab's own record comes back silently** (a reload, a Back, a return
 *   from another tool, a tab the browser discarded and reloads): the page
 *   calls `hydrate(workspace)` before any write for that workspace can
 *   happen, and applies what it returns.
 * - **Another tab's record is only ever offered** (`useDraftOffer`), once that
 *   tab has left, and restoring it takes a copy: the tab may come back.
 * - **Full browser storage** makes room by removing departed tabs' oldest
 *   drafts, then writes what is on screen again.
 *
 * Nothing is read or written until the tab's identity is settled
 * (`useDraftsReady`): a duplicated tab starts with a copy of its original's.
 */

/** True once this tab's draft identity is settled and drafts can be read. */
export function useDraftsReady(): boolean {
  const session = draftSession();
  return useSyncExternalStore(
    session.subscribe,
    () => session.ready,
    () => false,
  );
}

/**
 * This tab's own record for a workspace, for a page that builds its initial
 * state from it (Variant, rendered only once drafts are ready). The page
 * still calls `hydrate` in an effect to arm the mirror.
 */
export function readOwnDraft<P>(
  feature: DraftFeature,
  workspace: string,
  codec: DraftCodec<P>,
): DraftEnvelope<P> | null {
  const me = draftSession().me();
  if (!me) return null;
  try {
    return ownRecord(feature, me.tab, workspace, codec);
  } catch {
    // Deliberately silent: the same storage failure is reported by the hook's
    // `hydrate` and by every write it then attempts.
    return null;
  }
}

/**
 * This tab's record for a workspace: a write still waiting for room if there
 * is one (the newest work there, which an editor that left did not get to
 * store), else what is stored. Throws when storage cannot be read.
 */
function ownRecord<P>(
  feature: DraftFeature,
  tab: string,
  workspace: string,
  codec: DraftCodec<P>,
): DraftEnvelope<P> | null {
  const session = draftSession();
  const parts = { feature, tab, workspace };
  const key = recordKey(feature, tab, workspace);
  const waiting = session.unwrittenFor(key);
  if (waiting !== undefined) {
    const payload = codec(waiting);
    if (payload !== null) return makeEnvelope(parts, payload, session.now());
  }
  return parseEnvelope(session.local.get(key), codec, parts);
}

interface Options<P> {
  feature: DraftFeature;
  /** The workspace on screen, or null while there is none (a document still loading). */
  workspace: string | null;
  /** What to keep: memoize it, so the debounce restarts only when it changes. */
  payload: P;
  /** The buffer holds something worth keeping (scratch: not blank; saved document: changed). */
  keep: boolean;
  codec: DraftCodec<P>;
}

export interface Hydration<P> {
  own: DraftEnvelope<P> | null;
  /** False when this activation was already hydrated (StrictMode's second effect): apply nothing. */
  first: boolean;
}

export interface WorkspaceDraft<P> {
  ready: boolean;
  /**
   * Read this tab's own record for `workspace` and arm the mirror for it.
   * Call it before the first render that shows the workspace (or in the effect
   * of that render), then apply `own` if `first`.
   */
  hydrate: (workspace: string) => Hydration<P>;
  /** Remove this tab's record for a workspace (default: the one on screen), after a save, New, Clear or discard. */
  clear: (workspace?: string) => void;
  /** Why the last write failed, until one succeeds. */
  writeError: string | null;
}

interface Rendered<P> {
  workspace: string | null;
  payload: P;
  keep: boolean;
  hydrated: boolean;
}

const MIRROR_DEBOUNCE_MS = 500;

export function useWorkspaceDraft<P>({
  feature,
  workspace,
  payload,
  keep,
  codec,
}: Options<P>): WorkspaceDraft<P> {
  const session = draftSession();
  const ready = useDraftsReady();
  const [writeError, setWriteError] = useState<string | null>(null);
  const writeErrorRef = useRef<string | null>(null);
  const codecRef = useRef(codec);
  codecRef.current = codec;
  const hydration = useRef<{ workspace: string; own: DraftEnvelope<P> | null } | null>(null);
  const last = useRef<Rendered<P> | null>(null);
  const cleared = useRef<{ workspace: string; json: string } | null>(null);
  const wrote = useRef(false);

  const reportError = useCallback(
    (action: string, error: unknown) => {
      const reason = storageErrorReason(error);
      if (writeErrorRef.current !== reason) {
        log.warn(`drafts: ${feature} could not ${action} a draft (${reason})`, {
          module: 'drafts',
        });
      }
      writeErrorRef.current = reason;
      // `hydrate` can run during a render (Variant reads its draft in a state
      // initializer), where a state update is not allowed.
      queueMicrotask(() => setWriteError(reason));
    },
    [feature],
  );

  // A write that waited for room landed: no longer failing.
  const written = useCallback(() => {
    if (writeErrorRef.current === null) return;
    writeErrorRef.current = null;
    setWriteError(null);
  }, []);

  const persist = useRef<
    (workspace: string, payload: P, keep: boolean, mayRemove: boolean) => void
  >(() => undefined);
  persist.current = (target, value, worthKeeping, mayRemove) => {
    const me = session.me();
    if (!me) return;
    const key = recordKey(feature, me.tab, target);
    const done = cleared.current;
    if (done && done.workspace === target && done.json === JSON.stringify(value)) {
      session.dropUnwritten(key);
      return;
    }
    const parts = { feature, tab: me.tab, workspace: target };
    const envelope = (payload: unknown) =>
      JSON.stringify(makeEnvelope(parts, payload, session.now()));
    const raw = worthKeeping ? envelope(value) : null;
    try {
      if (raw !== null) {
        session.local.set(key, raw);
        session.dropUnwritten(key);
        if (done?.workspace === target) cleared.current = null;
        written();
        if (!wrote.current) {
          wrote.current = true;
          // A draft of our own: a good moment to prune departed tabs' old ones.
          session.requestSweep();
        }
      } else if (mayRemove) {
        session.dropUnwritten(key);
        session.local.remove(key);
      }
    } catch (error) {
      reportError(raw !== null ? 'save' : 'remove', error);
      // Full: kept by the session, for every editor in this tab, and written
      // once departed tabs' oldest drafts have made room.
      if (raw !== null && isStorageFull(error))
        session.writeWhenRoom(
          key,
          { payload: value, envelope, written },
          roomNeeded(session.local, key, raw),
        );
    }
  };

  // What was last on screen, written at once: on leaving, hiding, unmounting
  // or switching workspace. Only ever writes. A workspace counts as hydrated
  // if it was when shown, or is now (hydrated after its last render, with
  // nothing re-rendered since).
  const flushLast = useRef(() => undefined as void);
  flushLast.current = () => {
    const left = last.current;
    if (!left?.workspace || !left.keep) return;
    if (left.hydrated || hydration.current?.workspace === left.workspace)
      persist.current(left.workspace, left.payload, true, false);
  };

  useEffect(() => {
    session.registerFeature(feature, { codec: (raw) => codecRef.current(raw) });
  }, [session, feature]);

  // A workspace left behind: flush its last buffer under its own key, and make
  // the next one hydrate afresh. The cleanup runs before this commit's other
  // effects, so `last` still holds what the left workspace showed.
  useEffect(() => {
    if (hydration.current && hydration.current.workspace !== workspace) hydration.current = null;
    return () => flushLast.current();
  }, [workspace]);

  useEffect(() => {
    last.current = {
      workspace,
      payload,
      keep,
      hydrated: workspace !== null && hydration.current?.workspace === workspace,
    };
  });

  useEffect(() => {
    if (!ready || workspace === null) return;
    const id = window.setTimeout(() => {
      if (hydration.current?.workspace !== workspace) return;
      persist.current(workspace, payload, keep, true);
    }, MIRROR_DEBOUNCE_MS);
    return () => window.clearTimeout(id);
  }, [ready, workspace, payload, keep]);

  useEffect(() => {
    const flush = () => flushLast.current();
    const unregister = session.registerFlusher(flush);
    return () => {
      unregister();
      flush();
    };
  }, [session]);

  const hydrate = useCallback(
    (target: string): Hydration<P> => {
      const current = hydration.current;
      if (current?.workspace === target) return { own: current.own, first: false };
      const me = session.me();
      if (!me) return { own: null, first: false };
      let own: DraftEnvelope<P> | null = null;
      try {
        own = ownRecord(feature, me.tab, target, codecRef.current);
      } catch (error) {
        reportError('read', error);
      }
      hydration.current = { workspace: target, own };
      cleared.current = null;
      return { own, first: true };
    },
    [session, feature, reportError],
  );

  const clear = useCallback(
    (target?: string) => {
      const me = session.me();
      const which = target ?? hydration.current?.workspace ?? last.current?.workspace ?? null;
      if (!me || !which) return;
      session.dropUnwritten(recordKey(feature, me.tab, which));
      try {
        session.local.remove(recordKey(feature, me.tab, which));
      } catch (error) {
        reportError('remove', error);
      }
      const shown = last.current;
      // Until the buffer changes, nothing writes this workspace back: a save
      // that flips to the saved document must not resurrect the scratch draft.
      cleared.current = {
        workspace: which,
        json: shown?.workspace === which ? JSON.stringify(shown.payload) : '',
      };
    },
    [session, feature, reportError],
  );

  return { ready, hydrate, clear, writeError };
}

// ── offers: another tab's draft, or the one saved before this update ─────────

export interface DraftOffer<P> {
  kind: 'tab' | 'legacy';
  payload: P;
  savedAt: number;
}

interface OfferOptions<P> {
  feature: DraftFeature;
  workspace: string | null;
  /** This activation found no draft of its own and no hand-off: an offer may be shown. */
  eligible: boolean;
  codec: DraftCodec<P>;
  /** Whether a payload is worth offering (not blank, not the editor's skeleton). */
  worth: (payload: P) => boolean;
  /** The pre-PLAN-43 single-slot draft, scratch only. */
  legacy?: LegacyParse<P>;
  /**
   * What the person can change on screen. A restore stands down if it changes
   * while the restore runs: that is newer work, and is never replaced.
   */
  buffer: unknown;
}

export interface OfferState<P> {
  offer: DraftOffer<P> | null;
  busy: boolean;
  error: string | null;
  /**
   * Transfer the offered draft into this tab; resolves to it, or null when it
   * could not be taken, when the buffer changed meanwhile (that work stays),
   * or when the page has moved to another workspace meanwhile (the draft then
   * waits there, as this tab's own).
   */
  accept: () => Promise<P | null>;
  /** Not this one: not offered again, here or in another tab. The draft itself stays where it is. */
  dismiss: () => void;
}

interface HeldOffer<P> extends DraftOffer<P> {
  key: string | null;
  workspace: string;
  /** The departed tab's page lifetime (a tab offer), to dismiss it. */
  srcInstance: string | null;
  /** The old value's hash (a legacy offer), to dismiss it. */
  hash: string | null;
}

/**
 * At most one offer at a time, in the plan's order: a departed tab's draft
 * for this workspace, shown at once (and withdrawn if that tab turns out to
 * be reloading and comes back), else (scratch only) the draft saved before
 * this update. The page decides eligibility: its own draft and a hand-off
 * come first.
 */
export function useDraftOffer<P>({
  feature,
  workspace,
  eligible,
  codec,
  worth,
  legacy,
  buffer,
}: OfferOptions<P>): OfferState<P> {
  const session = draftSession();
  const ready = useDraftsReady();
  const [held, setHeld] = useState<HeldOffer<P> | null>(null);
  const [busy, setBusy] = useState(false);
  // Set before the first await, so a second click finds it at once.
  const busyRef = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const spec = useRef({ codec, worth, legacy });
  spec.current = { codec, worth, legacy };
  const dismissedFor = useRef<string | null>(null);
  // The workspace on screen now, read after an accept's awaits.
  const shown = useRef(workspace);
  shown.current = workspace;
  const onScreen = useRef(buffer);
  onScreen.current = buffer;

  useEffect(() => {
    setHeld(null);
    setError(null);
    if (!ready || workspace === null || !eligible || dismissedFor.current === workspace) return;
    let cancelled = false;
    let timer: number | null = null;
    let release: (() => void) | null = null;
    let shownKey: string | null = null;

    // Shown, replaced or withdrawn; the record on offer is kept from this
    // tab's own sweep and from making room.
    const show = (next: HeldOffer<P> | null) => {
      if (next?.key && next.key === shownKey) return;
      release?.();
      release = next?.key ? session.protect(next.key) : null;
      shownKey = next?.key ?? null;
      setHeld(next);
    };

    const search = async () => {
      timer = null;
      const ctx = await session.coordinated();
      const me = session.me();
      if (!ctx || !me || cancelled || dismissedFor.current === workspace) return;
      if (busyRef.current) {
        // A restore under way settles the offer; look again after it.
        timer = window.setTimeout(() => void search(), 500);
        return;
      }
      const { codec: decode, worth: worthOffering, legacy: legacyParse } = spec.current;
      try {
        const found = await findOffer(ctx, me, feature, workspace, decode, worthOffering);
        if (cancelled) return;
        if (found.offer) {
          show({
            kind: 'tab',
            key: found.offer.key,
            workspace,
            payload: found.offer.envelope.payload,
            savedAt: found.offer.envelope.savedAt,
            srcInstance: found.offer.srcInstance,
            hash: null,
          });
          // Its tab left moments ago and may be reloading: look again once it
          // cannot be, and the offer goes if the tab came back.
          if (found.recheckAt !== null)
            timer = window.setTimeout(
              () => void search(),
              Math.max(50, found.recheckAt - ctx.now() + 50),
            );
          return;
        }
        if (legacyParse && workspace === SCRATCH) {
          const old = await findLegacy(ctx, feature, legacyParse);
          if (cancelled) return;
          if (old && worthOffering(old.payload)) {
            show({
              kind: 'legacy',
              key: null,
              workspace,
              payload: old.payload,
              savedAt: old.savedAt,
              srcInstance: null,
              hash: old.hash,
            });
            return;
          }
        }
        show(null);
      } catch (failure) {
        session.warnOnce(
          `offer:${feature}`,
          `drafts: ${feature} could not look for another tab's draft (${storageErrorReason(failure)})`,
        );
      }
    };
    void search();
    return () => {
      cancelled = true;
      if (timer !== null) window.clearTimeout(timer);
      release?.();
    };
  }, [session, feature, ready, workspace, eligible]);

  const accept = useCallback(async (): Promise<P | null> => {
    const offer = held;
    if (!offer || busyRef.current) return null;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    // Compared by content, so a re-render that rebuilds an equal buffer is
    // not mistaken for an edit.
    const before = JSON.stringify(onScreen.current);
    // Kept from this tab's sweep and room-making until the restore is over,
    // whatever becomes of the offer on screen (Codex on #141).
    const unprotect = offer.key ? session.protect(offer.key) : () => undefined;
    try {
      const ctx = await session.coordinated();
      const me = session.me();
      if (!ctx || !me) {
        setError('This browser cannot hand drafts between tabs right now.');
        return null;
      }
      // A write of this tab's own still waiting for room there is newer work
      // too, and the restore stands down for it.
      const mine = recordKey(feature, me.tab, offer.workspace);
      const unchanged = () =>
        JSON.stringify(onScreen.current) === before && session.unwrittenFor(mine) === undefined;
      // Full: room is made while the draft is claimed, so nothing takes it.
      const room = (need: number) => session.makeRoom(need);
      const result: AcceptResult<P> =
        offer.kind === 'tab' && offer.key
          ? await acceptOffer(ctx, me, offer.key, spec.current.codec, unchanged, room)
          : spec.current.legacy
            ? await acceptLegacy(
                ctx,
                me,
                feature,
                offer.workspace,
                spec.current.legacy,
                unchanged,
                room,
              )
            : { status: 'gone' };
      if (result.status === 'ok') {
        if (result.warning)
          log.warn(`drafts: ${feature} restore: ${result.warning}`, { module: 'drafts' });
        setHeld(null);
        dismissedFor.current = offer.workspace;
        // Taken into this tab's record for the offer's workspace. If the page
        // moved on meanwhile, it waits there and comes back with that
        // workspace, rather than landing in whatever is on screen now.
        return shown.current === offer.workspace ? result.payload : null;
      }
      if (result.status === 'own') {
        // Typed here after the offer appeared, or while it was being taken:
        // that newer work stays, and so does the other draft, where it was.
        setHeld(null);
        dismissedFor.current = offer.workspace;
        return null;
      }
      if (result.status === 'gone') {
        setHeld(null);
        setError('That draft is no longer available — another tab may have restored it.');
        return null;
      }
      log.warn(`drafts: ${feature} could not restore a draft (${result.reason})`, {
        module: 'drafts',
      });
      setError(`The draft could not be restored: ${result.reason}. It is still kept.`);
      return null;
    } finally {
      unprotect();
      busyRef.current = false;
      setBusy(false);
    }
  }, [session, feature, held]);

  const dismiss = useCallback(() => {
    if (!held) return;
    dismissedFor.current = held.workspace;
    setHeld(null);
    setError(null);
    // Remembered beyond this visit, so the same draft is not offered on every
    // load. Best effort: if it cannot be recorded, it is offered again later.
    const offer = held;
    void (async () => {
      try {
        const ctx = await session.coordinated();
        if (!ctx) return;
        if (offer.kind === 'tab' && offer.key && offer.srcInstance)
          await dismissOffer(ctx, offer.key, offer.srcInstance);
        else if (offer.kind === 'legacy' && offer.hash)
          await dismissLegacy(ctx, feature, offer.hash);
      } catch (failure) {
        session.warnOnce(
          `dismiss:${feature}`,
          `drafts: ${feature} could not remember a dismissed draft (${storageErrorReason(failure)})`,
        );
      }
    })();
  }, [session, feature, held]);

  const offer =
    held && held.workspace === workspace
      ? { kind: held.kind, payload: held.payload, savedAt: held.savedAt }
      : null;
  return { offer, busy, error, accept, dismiss };
}
