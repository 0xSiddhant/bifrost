import { beforeEach, describe, expect, it } from 'vitest';
import { memoryBackend } from './coordinator';
import { textDraftCodec, legacyTextParse, type TextDraft } from './documents';
import {
  CLAIM_LEASE_MS,
  KEEP_CLOSED_MS,
  RELOAD_WINDOW_MS,
  acceptLegacy,
  acceptOffer,
  dismissLegacy,
  dismissOffer,
  findLegacy,
  findOffer,
  makeRoom,
  registerLifetime,
  releaseLifetime,
  sweep,
  writeDeparture,
  type Me,
  type ProtocolContext,
} from './protocol';
import { SCRATCH, leftKey, makeEnvelope, recordKey, type DraftFeature } from './records';
import { memoryStorage } from './storage';

const A: Me = { tab: 'tab-a', instance: 'a1' };
const B: Me = { tab: 'tab-b', instance: 'b1' };
const C: Me = { tab: 'tab-c', instance: 'c1' };
const D: Me = { tab: 'tab-d', instance: 'd1' };
const runestone = { runestone: { codec: textDraftCodec as (raw: unknown) => unknown } };

const draft = (text: string, title = 'T'): TextDraft => ({ title, text, baseline: null });
const worth = (payload: TextDraft) => payload.text.trim() !== '';
const LEGACY = legacyTextParse((text) => text.trim() === '');

describe('draft protocol (PLAN-43)', () => {
  let clock: number;
  let local: ReturnType<typeof memoryStorage>;
  let backend: ReturnType<typeof memoryBackend>;
  let ctx: ProtocolContext;

  const put = (
    me: Me,
    text: string,
    workspace = SCRATCH,
    feature: DraftFeature = 'runestone',
    savedAt = clock,
  ) =>
    local.set(
      recordKey(feature, me.tab, workspace),
      JSON.stringify(makeEnvelope({ feature, tab: me.tab, workspace }, draft(text), savedAt)),
    );
  const read = (me: Me, workspace = SCRATCH, feature: DraftFeature = 'runestone') =>
    local.get(recordKey(feature, me.tab, workspace));
  const textOf = (me: Me, workspace = SCRATCH, feature: DraftFeature = 'runestone') => {
    const raw = read(me, workspace, feature);
    return raw === null ? null : (JSON.parse(raw) as { payload: TextDraft }).payload.text;
  };
  const leave = (me: Me) => writeDeparture(local, me, clock);
  const offerFor = (me: Me, workspace = SCRATCH) =>
    findOffer(ctx, me, 'runestone', workspace, textDraftCodec, worth);

  beforeEach(async () => {
    clock = 1_000_000;
    local = memoryStorage();
    backend = memoryBackend();
    ctx = { local, backend, now: () => clock };
    for (const me of [A, B, C]) await registerLifetime(ctx, me);
  });

  describe('isolation', () => {
    it('keys every tab, editor and workspace apart', () => {
      put(A, 'a-scratch');
      put(B, 'b-scratch');
      put(A, 'a-doc', 'doc:1');
      put(A, 'a-edda', SCRATCH, 'edda');
      expect([textOf(A), textOf(B), textOf(A, 'doc:1'), textOf(A, SCRATCH, 'edda')]).toEqual([
        'a-scratch',
        'b-scratch',
        'a-doc',
        'a-edda',
      ]);
    });
  });

  describe('departed', () => {
    it('offers nothing from a tab that never left', async () => {
      put(A, 'live work');
      clock += RELOAD_WINDOW_MS * 10;
      expect((await offerFor(B)).offer).toBeNull();
    });

    it('offers the newest departed draft, not the first in key order', async () => {
      // tab-b sorts before tab-c; tab-c left later, with newer work.
      put(B, 'older');
      leave(B);
      clock += 1000;
      put(C, 'newer');
      leave(C);
      clock += RELOAD_WINDOW_MS;
      expect((await offerFor(A)).offer?.envelope.payload.text).toBe('newer');
    });

    it('offers a departed tab’s draft at once, saying when to look again while it may be reloading', async () => {
      put(A, 'closing');
      leave(A);
      const early = await offerFor(B);
      expect(early.offer?.envelope.payload.text).toBe('closing');
      expect(early.recheckAt).toBe(clock + RELOAD_WINDOW_MS);
      clock += RELOAD_WINDOW_MS;
      const later = await offerFor(B);
      expect(later.offer?.envelope.payload.text).toBe('closing');
      expect(later.recheckAt).toBeNull();
    });

    it('withdraws the offer when its tab comes back: it was only reloading', async () => {
      put(A, 'reloading');
      leave(A);
      expect((await offerFor(B)).offer).not.toBeNull();
      await registerLifetime(ctx, { tab: A.tab, instance: 'a2' });
      expect((await offerFor(B)).offer).toBeNull();
      const key = recordKey('runestone', A.tab, SCRATCH);
      expect(await acceptOffer(ctx, B, key, textDraftCodec)).toEqual({ status: 'gone' });
      expect(textOf(A)).toBe('reloading');
      expect(read(B)).toBeNull();
    });

    it('never treats a reloaded tab as departed: its new lifetime is registered', async () => {
      put(A, 'reloading');
      leave(A);
      await registerLifetime(ctx, { tab: A.tab, instance: 'a2' });
      // Even if B still sees the old marker (a stale read), the registry disagrees.
      writeDeparture(local, A, clock);
      clock += RELOAD_WINDOW_MS * 10;
      expect((await offerFor(B)).offer).toBeNull();
    });

    it('cannot confirm a tab that never registered (no IndexedDB there)', async () => {
      const ghost: Me = { tab: 'tab-ghost', instance: 'g1' };
      put(ghost, 'unconfirmed');
      leave(ghost);
      clock += RELOAD_WINDOW_MS * 10;
      expect((await offerFor(B)).offer).toBeNull();
    });

    it('offers nothing older once the newest was restored or dismissed, and touches neither', async () => {
      await registerLifetime(ctx, D);
      put(B, 'older');
      leave(B);
      clock += 1000;
      put(C, 'newer');
      leave(C);
      const found = (await offerFor(A)).offer;
      expect(found?.envelope.payload.text).toBe('newer');
      await dismissOffer(ctx, found!.key, found!.srcInstance);
      expect((await offerFor(A)).offer).toBeNull();
      expect([textOf(B), textOf(C)]).toEqual(['older', 'newer']);
      // Restored instead: the same.
      backend.entries.delete(`dismissed:${found!.key}`);
      expect(await acceptOffer(ctx, A, found!.key, textDraftCodec)).toMatchObject({ status: 'ok' });
      expect((await offerFor(D)).offer).toBeNull();
      expect([textOf(B), textOf(C)]).toEqual(['older', 'newer']);
    });

    it('offers only the same workspace, never this tab’s own, and only what is worth it', async () => {
      put(A, 'other doc', 'doc:9');
      put(A, '   ');
      leave(A);
      expect((await offerFor(B)).offer).toBeNull();
      expect((await offerFor(B, 'doc:9')).offer?.envelope.payload.text).toBe('other doc');
      expect((await offerFor(A, 'doc:9')).offer).toBeNull();
    });

    it('picks the first eligible record in key order', async () => {
      put(C, 'from c');
      put(B, 'from b');
      leave(B);
      leave(C);
      expect((await offerFor(A)).offer?.key).toBe(recordKey('runestone', B.tab, SCRATCH));
    });

    it('ignores a corrupt record and leaves it in place', async () => {
      local.set(recordKey('runestone', B.tab, SCRATCH), '{"v":1,"broken":');
      leave(B);
      expect((await offerFor(A)).offer).toBeNull();
      expect(read(B)).toBe('{"v":1,"broken":');
    });
  });

  describe('transfer', () => {
    beforeEach(() => {
      put(B, 'closed work');
      leave(B);
    });

    it('copies the draft once: verified here, kept there, offered to nobody else', async () => {
      const key = recordKey('runestone', B.tab, SCRATCH);
      const result = await acceptOffer(ctx, A, key, textDraftCodec);
      expect(result).toMatchObject({ status: 'ok', payload: { text: 'closed work' } });
      expect(textOf(A)).toBe('closed work');
      expect(textOf(B)).toBe('closed work');
      expect((await offerFor(C)).offer).toBeNull();
      expect(await acceptOffer(ctx, C, key, textDraftCodec)).toEqual({ status: 'gone' });
    });

    it('hands the draft back to its tab when it comes back, however late (a discarded tab)', async () => {
      const key = recordKey('runestone', B.tab, SCRATCH);
      await acceptOffer(ctx, A, key, textDraftCodec);
      clock += KEEP_CLOSED_MS - 1;
      expect(await sweep(ctx, C, runestone)).toBe(0);
      await registerLifetime(ctx, { tab: B.tab, instance: 'b2' });
      expect(textOf(B)).toBe('closed work');
      expect(backend.entries.has(`gone:${key}`)).toBe(false);
      expect(textOf(A)).toBe('closed work');
    });

    it('never overwrites a draft this tab already holds for the workspace', async () => {
      const key = recordKey('runestone', B.tab, SCRATCH);
      put(A, 'typed here meanwhile');
      expect(await acceptOffer(ctx, A, key, textDraftCodec)).toEqual({ status: 'own' });
      expect(textOf(A)).toBe('typed here meanwhile');
      expect(textOf(B)).toBe('closed work');
      expect(backend.entries.has(`gone:${key}`)).toBe(false);
    });

    describe('this tab’s newer work, during the restore (Codex on #122)', () => {
      const key = () => recordKey('runestone', B.tab, SCRATCH);
      /** Run `then` right after the `n`th transaction commits, before the restore goes on. */
      const afterCommit = (n: number, then: () => void) => {
        const run = backend.run;
        let calls = 0;
        backend.run = async (work) => {
          const result = await run(work);
          calls += 1;
          if (calls === n) then();
          return result;
        };
        return () => {
          backend.run = run;
        };
      };
      /** Run `then` just before the `n`th transaction starts. */
      const beforeRun = (n: number, then: () => void) => {
        let calls = 0;
        backend.delay = async () => {
          calls += 1;
          if (calls === n) then();
        };
      };
      const offeredAgain = async () => (await offerFor(C)).offer?.key;

      it('never overwrites a draft the mirror wrote while the claim was committing', async () => {
        const restore = afterCommit(1, () => put(A, 'typed while restoring'));
        const result = await acceptOffer(ctx, A, key(), textDraftCodec);
        restore();
        expect(result).toEqual({ status: 'own' });
        expect(textOf(A)).toBe('typed while restoring');
        expect(textOf(B)).toBe('closed work');
        expect(backend.entries.has(`gone:${key()}`)).toBe(false);
        expect(await offeredAgain()).toBe(key());
      });

      it('stands down when the buffer changed on screen before the copy went in', async () => {
        let edited = false;
        const restore = afterCommit(1, () => {
          edited = true;
        });
        const result = await acceptOffer(ctx, A, key(), textDraftCodec, () => !edited);
        restore();
        expect(result).toEqual({ status: 'own' });
        expect(read(A)).toBeNull();
        expect(textOf(B)).toBe('closed work');
        expect(await offeredAgain()).toBe(key());
      });

      it('withdraws its copy when the buffer changed on screen before the transfer completed', async () => {
        let edited = false;
        beforeRun(2, () => {
          edited = true;
        });
        const result = await acceptOffer(ctx, A, key(), textDraftCodec, () => !edited);
        expect(result).toEqual({ status: 'own' });
        expect(read(A)).toBeNull();
        expect(textOf(B)).toBe('closed work');
        expect(await offeredAgain()).toBe(key());
      });

      it('keeps a draft the mirror wrote over the copy before the transfer completed', async () => {
        beforeRun(2, () => put(A, 'typed after the copy'));
        expect(await acceptOffer(ctx, A, key(), textDraftCodec)).toEqual({ status: 'own' });
        expect(textOf(A)).toBe('typed after the copy');
        expect(textOf(B)).toBe('closed work');
        expect(await offeredAgain()).toBe(key());
      });

      it('keeps a newer draft here when its claim was lost meanwhile', async () => {
        beforeRun(2, () => {
          backend.entries.delete(`gone:${key()}`);
          put(A, 'typed after the copy');
        });
        expect(await acceptOffer(ctx, A, key(), textDraftCodec)).toEqual({ status: 'own' });
        expect(textOf(A)).toBe('typed after the copy');
        expect(textOf(B)).toBe('closed work');
      });

      it('puts its copy back when an earlier mirror tick removed it, then completes', async () => {
        beforeRun(2, () => local.remove(recordKey('runestone', A.tab, SCRATCH)));
        const result = await acceptOffer(ctx, A, key(), textDraftCodec);
        expect(result).toMatchObject({ status: 'ok', payload: { text: 'closed work' } });
        expect(textOf(A)).toBe('closed work');
        expect(textOf(B)).toBe('closed work');
      });

      it('stands down when the buffer changed and the completing commit failed', async () => {
        let edited = false;
        beforeRun(2, () => {
          edited = true;
          backend.failNext = 1;
        });
        const result = await acceptOffer(ctx, A, key(), textDraftCodec, () => !edited);
        backend.delay = () => Promise.resolve();
        expect(result).toEqual({ status: 'own' });
        expect(read(A)).toBeNull();
        // The claim outlives the failed commit; past its lease, nothing here
        // matches it, so it is released and the draft is offered again.
        clock += CLAIM_LEASE_MS + 1;
        expect(await offeredAgain()).toBe(key());
        expect(textOf(B)).toBe('closed work');
      });

      /** The completing transaction's callback runs, its commit fails, then `then` runs. */
      const completingCommitFails = (then: () => void) => {
        const run = backend.run;
        let calls = 0;
        backend.run = async (work) => {
          calls += 1;
          if (calls !== 2) return run(work);
          backend.failNext = 1;
          try {
            return await run(work);
          } finally {
            then();
          }
        };
        return () => {
          backend.run = run;
        };
      };

      it('keeps the source when the completing commit fails after its callback ran (Codex on #122)', async () => {
        let edited = false;
        const restore = completingCommitFails(() => {
          edited = true;
        });
        const result = await acceptOffer(ctx, A, key(), textDraftCodec, () => !edited);
        restore();
        expect(result).toEqual({ status: 'own' });
        // The source is removed only after a commit, so it is still there.
        expect(textOf(B)).toBe('closed work');
        expect(read(A)).toBeNull();
        clock += CLAIM_LEASE_MS + 1;
        expect(await offeredAgain()).toBe(key());
      });

      it('keeps its copy, and completes, when the source vanished while it held the claim', async () => {
        let edited = false;
        beforeRun(2, () => {
          local.remove(key());
          edited = true;
        });
        const result = await acceptOffer(ctx, A, key(), textDraftCodec, () => !edited);
        expect(result).toMatchObject({ status: 'ok', payload: { text: 'closed work' } });
        expect(textOf(A)).toBe('closed work');
      });

      it('stands down when its tab came back after the transfer was completed for it (Codex on #122)', async () => {
        let calls = 0;
        backend.delay = async () => {
          calls += 1;
          if (calls !== 2) return;
          backend.delay = () => Promise.resolve();
          // Stalled past the lease: another tab's sweep completes the transfer
          // from this tab's copy; then the departed tab comes back, and its
          // new lifetime clears that record. Its draft is still with it.
          clock += CLAIM_LEASE_MS + 1;
          await sweep(ctx, C, runestone);
          await registerLifetime(ctx, { tab: B.tab, instance: 'b2' });
        };
        const result = await acceptOffer(ctx, A, key(), textDraftCodec);
        expect(result).toEqual({ status: 'gone' });
        expect(read(A)).toBeNull();
        expect(textOf(B)).toBe('closed work');
      });

      it('keeps its copy when the source went while it stalled, with nothing to say where', async () => {
        let calls = 0;
        backend.delay = async () => {
          calls += 1;
          if (calls !== 2) return;
          backend.delay = () => Promise.resolve();
          // Completed for it by another tab's sweep, then the tab came back
          // and cleared its draft: this tab's copy may be the only one.
          clock += CLAIM_LEASE_MS + 1;
          await sweep(ctx, C, runestone);
          await registerLifetime(ctx, { tab: B.tab, instance: 'b2' });
          local.remove(key());
        };
        const result = await acceptOffer(ctx, A, key(), textDraftCodec);
        expect(result).toMatchObject({ status: 'ok', payload: { text: 'closed work' } });
        expect(textOf(A)).toBe('closed work');
      });

      it('withdraws its copy when another tab’s claim on the same draft replaced its own', async () => {
        beforeRun(2, () => {
          const mine = backend.entries.get(`gone:${key()}`) as Record<string, unknown>;
          backend.entries.set(`gone:${key()}`, {
            ...mine,
            phase: 'done',
            by: C.tab,
            instance: C.instance,
            dest: recordKey('runestone', C.tab, SCRATCH),
          });
          local.remove(key());
          put(C, 'closed work');
        });
        expect(await acceptOffer(ctx, A, key(), textDraftCodec)).toEqual({ status: 'gone' });
        expect(read(A)).toBeNull();
        expect(textOf(C)).toBe('closed work');
      });

      it('never removes the source, so a tab that comes back mid-restore keeps its newer work', async () => {
        const run = backend.run;
        let calls = 0;
        backend.run = async (work) => {
          const result = await run(work);
          calls += 1;
          // Committed, not yet removed: the closed tab is back and has typed.
          if (calls === 2) put(B, 'came back with more');
          return result;
        };
        const result = await acceptOffer(ctx, A, key(), textDraftCodec);
        backend.run = run;
        expect(result).toMatchObject({ status: 'ok', payload: { text: 'closed work' } });
        expect(textOf(A)).toBe('closed work');
        expect(textOf(B)).toBe('came back with more');
      });
    });

    it('counts a transfer another tab completed for it during a stall as done, keeping the copy', async () => {
      const key = recordKey('runestone', B.tab, SCRATCH);
      let calls = 0;
      backend.delay = async () => {
        calls += 1;
        // Before this tab marks its claim done, it stalls past the lease and
        // another tab's sweep reconciles the claim from the verified copy.
        if (calls === 2) {
          clock += CLAIM_LEASE_MS + 1;
          await sweep(ctx, C, runestone);
        }
      };
      const result = await acceptOffer(ctx, A, key, textDraftCodec);
      backend.delay = () => Promise.resolve();
      expect(result).toMatchObject({ status: 'ok', payload: { text: 'closed work' } });
      expect(textOf(A)).toBe('closed work');
      expect(textOf(B)).toBe('closed work');
      expect((await offerFor(C)).offer).toBeNull();
    });

    it('does not offer a dismissed draft again, in any tab, while its tab stays away', async () => {
      const found = (await offerFor(A)).offer;
      expect(found?.envelope.payload.text).toBe('closed work');
      await dismissOffer(ctx, found!.key, found!.srcInstance);
      expect((await offerFor(A)).offer).toBeNull();
      expect((await offerFor(C)).offer).toBeNull();
      // Dismissed, not deleted: the draft stays where it is.
      expect(textOf(B)).toBe('closed work');
      // The tab comes back and closes again: its draft counts afresh.
      const again: Me = { tab: B.tab, instance: 'b2' };
      await registerLifetime(ctx, again);
      clock += 1;
      writeDeparture(local, again, clock);
      expect((await offerFor(A)).offer?.envelope.payload.text).toBe('closed work');
    });

    it('lets exactly one of two racing tabs take it', async () => {
      const key = recordKey('runestone', B.tab, SCRATCH);
      const results = await Promise.all([
        acceptOffer(ctx, A, key, textDraftCodec),
        acceptOffer(ctx, C, key, textDraftCodec),
      ]);
      expect(results.map((result) => result.status).sort()).toEqual(['gone', 'ok']);
      expect([textOf(A), textOf(C)].filter((text) => text === 'closed work')).toHaveLength(1);
    });

    it('keeps the source and releases the claim when this tab cannot write', async () => {
      const key = recordKey('runestone', B.tab, SCRATCH);
      const quota = new DOMException('full', 'QuotaExceededError');
      const realSet = local.set;
      local.set = (k, v) => {
        if (k === recordKey('runestone', A.tab, SCRATCH)) throw quota;
        realSet(k, v);
      };
      expect(await acceptOffer(ctx, A, key, textDraftCodec)).toEqual({
        status: 'failed',
        reason: 'browser storage is full',
      });
      local.set = realSet;
      expect(read(B)).not.toBeNull();
      expect((await offerFor(C)).offer?.key).toBe(key);
    });

    it('makes room while holding its claim, so no room-making takes the draft (Codex on #141)', async () => {
      const key = recordKey('runestone', B.tab, SCRATCH);
      const dest = recordKey('runestone', A.tab, SCRATCH);
      await registerLifetime(ctx, D);
      put(D, 'older, can go');
      writeDeparture(local, D, clock - 1000);
      const realSet = local.set;
      local.set = (k, v) => {
        if (k === dest && read(D) !== null) throw new DOMException('full', 'QuotaExceededError');
        realSet(k, v);
      };
      const claims: unknown[] = [];
      const room = async (need: number) => {
        claims.push(backend.entries.get(`gone:${key}`));
        return makeRoom(ctx, A, runestone, need);
      };
      const result = await acceptOffer(ctx, A, key, textDraftCodec, () => true, room);
      local.set = realSet;
      expect(result).toMatchObject({ status: 'ok', payload: { text: 'closed work' } });
      expect(claims).toEqual([expect.objectContaining({ phase: 'claimed' })]);
      expect(read(D)).toBeNull();
      expect([textOf(A), textOf(B)]).toEqual(['closed work', 'closed work']);
    });

    it('keeps the draft, and offers it again, when no room can be made', async () => {
      const key = recordKey('runestone', B.tab, SCRATCH);
      const dest = recordKey('runestone', A.tab, SCRATCH);
      const realSet = local.set;
      local.set = (k, v) => {
        if (k === dest) throw new DOMException('full', 'QuotaExceededError');
        realSet(k, v);
      };
      const room = (need: number) => makeRoom(ctx, A, runestone, need);
      expect(await acceptOffer(ctx, A, key, textDraftCodec, () => true, room)).toEqual({
        status: 'failed',
        reason: 'browser storage is full',
      });
      local.set = realSet;
      expect(textOf(B)).toBe('closed work');
      expect((await offerFor(C)).offer?.key).toBe(key);
    });

    it('fails, touching nothing, when the claim cannot commit', async () => {
      backend.failNext = 1;
      const key = recordKey('runestone', B.tab, SCRATCH);
      const result = await acceptOffer(ctx, A, key, textDraftCodec);
      expect(result.status).toBe('failed');
      expect(read(A)).toBeNull();
      expect(read(B)).not.toBeNull();
    });

    it('withdraws its copy when its claim was lost meanwhile', async () => {
      const key = recordKey('runestone', B.tab, SCRATCH);
      // The claim commits, then (this tab frozen past the lease) is released
      // by reconciliation before the completing transaction runs.
      let calls = 0;
      backend.delay = async () => {
        calls += 1;
        if (calls === 2) backend.entries.delete(`gone:${key}`);
      };
      expect(await acceptOffer(ctx, A, key, textDraftCodec)).toEqual({ status: 'gone' });
      expect(read(A)).toBeNull();
      expect(read(B)).not.toBeNull();
    });

    it('leaves the source with a tab that came back mid-transfer', async () => {
      const key = recordKey('runestone', B.tab, SCRATCH);
      let calls = 0;
      backend.delay = async () => {
        calls += 1;
        if (calls === 2) backend.entries.set(`tab:${B.tab}`, { instance: 'b2', at: clock });
      };
      expect(await acceptOffer(ctx, A, key, textDraftCodec)).toMatchObject({ status: 'ok' });
      expect(read(B)).not.toBeNull();
    });

    it('shows the copy when only the completing commit fails, and finishes it later', async () => {
      const key = recordKey('runestone', B.tab, SCRATCH);
      let calls = 0;
      backend.delay = async () => {
        calls += 1;
        if (calls === 2) backend.failNext = 1;
      };
      const result = await acceptOffer(ctx, A, key, textDraftCodec);
      expect(result).toMatchObject({ status: 'ok', payload: { text: 'closed work' } });
      expect(result.status === 'ok' && result.warning).toBeTruthy();
      backend.delay = () => Promise.resolve();
      // Still claimed, so offered to nobody; past the lease, reconciliation completes it.
      expect((await offerFor(C)).offer).toBeNull();
      clock += CLAIM_LEASE_MS + 1;
      await sweep(ctx, C, {});
      expect(backend.entries.get(`gone:${key}`)).toMatchObject({ phase: 'done' });
      expect((await offerFor(C)).offer).toBeNull();
      expect(textOf(B)).toBe('closed work');
      expect(textOf(A)).toBe('closed work');
    });

    it('releases an abandoned claim whose copy never landed', async () => {
      const key = recordKey('runestone', B.tab, SCRATCH);
      backend.entries.set(`gone:${key}`, {
        phase: 'claimed',
        reason: 'transferred',
        srcInstance: B.instance,
        at: clock,
        by: A.tab,
        instance: A.instance,
        dest: recordKey('runestone', A.tab, SCRATCH),
        hash: 'x',
      });
      expect((await offerFor(C)).offer).toBeNull();
      clock += CLAIM_LEASE_MS + 1;
      expect((await offerFor(C)).offer?.key).toBe(key);
    });
  });

  describe('sweep: a departed tab keeps its drafts (owner, 2026-12-12)', () => {
    it('keeps them for the keep period whatever else is there, then prunes them', async () => {
      put(A, 'mine');
      put(B, 'closed scratch');
      put(B, 'closed doc edits', 'doc:1');
      leave(B);
      clock += 1000;
      put(C, 'newer');
      leave(C);
      clock += KEEP_CLOSED_MS - 1001;
      expect(await sweep(ctx, A, runestone)).toBe(0);
      expect([textOf(B), textOf(B, 'doc:1'), textOf(C)]).toEqual([
        'closed scratch',
        'closed doc edits',
        'newer',
      ]);
      clock += 1;
      expect(await sweep(ctx, A, runestone)).toBe(2);
      expect([read(B), read(B, 'doc:1'), textOf(C)]).toEqual([null, null, 'newer']);
      clock += 1000;
      expect(await sweep(ctx, A, runestone)).toBe(1);
      expect(read(C)).toBeNull();
      expect(textOf(A)).toBe('mine');
    });

    it('never prunes a tab that did not leave or came back, a draft on offer, one mid-transfer or a corrupt one', async () => {
      const open: Me = { tab: 'tab-open', instance: 'o1' };
      await registerLifetime(ctx, D);
      put(open, 'never left');
      put(B, 'offered');
      leave(B);
      put(C, 'reloaded');
      leave(C);
      await registerLifetime(ctx, { tab: C.tab, instance: 'c2' });
      local.set(recordKey('runestone', D.tab, SCRATCH), 'not json');
      writeDeparture(local, D, clock);
      const E: Me = { tab: 'tab-e', instance: 'e1' };
      await registerLifetime(ctx, E);
      put(E, 'being restored');
      leave(E);
      clock += KEEP_CLOSED_MS;
      backend.entries.set(`gone:${recordKey('runestone', E.tab, SCRATCH)}`, {
        phase: 'claimed',
        reason: 'transferred',
        srcInstance: E.instance,
        at: clock,
        by: A.tab,
        instance: A.instance,
        dest: recordKey('runestone', A.tab, SCRATCH),
        hash: 'x',
      });
      const protect = new Set([recordKey('runestone', B.tab, SCRATCH)]);
      expect(await sweep(ctx, A, runestone, protect)).toBe(0);
      expect([textOf(open), textOf(B), textOf(C), read(D), textOf(E)]).toEqual([
        'never left',
        'offered',
        'reloaded',
        'not json',
        'being restored',
      ]);
    });

    it('forgets departed tabs with nothing left, and their markers', async () => {
      leave(B);
      clock += RELOAD_WINDOW_MS;
      await sweep(ctx, A, runestone);
      expect(local.get(leftKey(B.tab))).toBeNull();
      expect(backend.entries.has(`tab:${B.tab}`)).toBe(false);
    });
  });

  describe('nothing older once the newest is settled, whatever becomes of it (Codex on #141)', () => {
    const E: Me = { tab: 'tab-e', instance: 'e1' };
    const olderKey = () => recordKey('runestone', B.tab, SCRATCH);
    /** B left with an older draft, C with a newer one; the newest is settled. */
    const settleNewest = async (how: 'dismiss' | 'restore') => {
      for (const me of [D, E]) await registerLifetime(ctx, me);
      put(B, 'older');
      leave(B);
      clock += 1000;
      put(C, 'newer');
      leave(C);
      const found = (await offerFor(A)).offer;
      expect(found?.envelope.payload.text).toBe('newer');
      if (how === 'dismiss') await dismissOffer(ctx, found!.key, found!.srcInstance);
      else
        expect(await acceptOffer(ctx, A, found!.key, textDraftCodec)).toMatchObject({
          status: 'ok',
        });
    };

    for (const how of ['dismiss', 'restore'] as const) {
      it(`offers nothing older after the newest, settled by a ${how}, is pruned to make room`, async () => {
        await settleNewest(how);
        expect(await makeRoom(ctx, A, runestone, 1)).toBeGreaterThan(0);
        expect([textOf(B), read(C)]).toEqual(['older', null]);
        expect((await offerFor(D)).offer).toBeNull();
      });
    }

    it('settles it too when another tab completes a stalled restore', async () => {
      for (const me of [D, E]) await registerLifetime(ctx, me);
      put(B, 'older');
      leave(B);
      clock += 1000;
      put(C, 'newer');
      leave(C);
      let calls = 0;
      backend.delay = async () => {
        calls += 1;
        // Stalled past the lease: another tab's sweep completes the transfer.
        if (calls === 2) {
          clock += CLAIM_LEASE_MS + 1;
          await sweep(ctx, D, runestone);
        }
      };
      const key = recordKey('runestone', C.tab, SCRATCH);
      expect(await acceptOffer(ctx, A, key, textDraftCodec)).toMatchObject({ status: 'ok' });
      backend.delay = () => Promise.resolve();
      await makeRoom(ctx, A, runestone, 1);
      expect(read(C)).toBeNull();
      expect((await offerFor(D)).offer).toBeNull();
    });

    it('offers nothing older after the newest’s tab comes back, and its next departure afresh', async () => {
      await settleNewest('dismiss');
      const back: Me = { tab: C.tab, instance: 'c2' };
      await registerLifetime(ctx, back);
      expect((await offerFor(D)).offer).toBeNull();
      clock += 1000;
      writeDeparture(local, back, clock);
      expect((await offerFor(D)).offer?.envelope.payload.text).toBe('newer');
    });

    it('offers a draft whose tab left after the newest was settled', async () => {
      await settleNewest('dismiss');
      clock += 1000;
      put(E, 'left later');
      leave(E);
      expect((await offerFor(D)).offer?.envelope.payload.text).toBe('left later');
    });

    it('forgets the decision once nothing older is left', async () => {
      await settleNewest('dismiss');
      await makeRoom(ctx, A, runestone, 10 ** 9);
      expect([read(B), read(C), local.get(olderKey())]).toEqual([null, null, null]);
      await sweep(ctx, A, runestone);
      expect([...backend.entries.keys()].filter((key) => key.startsWith('settled:'))).toEqual([]);
    });
  });

  describe('makeRoom: browser storage is full', () => {
    const size = (me: Me) => recordKey('runestone', me.tab, SCRATCH).length + read(me)!.length;

    it('frees departed tabs’ drafts, restored ones first, then the oldest, as much as asked', async () => {
      await registerLifetime(ctx, D);
      put(B, 'oldest');
      leave(B);
      clock += 1000;
      put(C, 'restored here');
      leave(C);
      clock += 1000;
      put(D, 'newest');
      leave(D);
      await acceptOffer(ctx, A, recordKey('runestone', C.tab, SCRATCH), textDraftCodec);
      const [sizeB, sizeC, sizeD] = [size(B), size(C), size(D)];
      expect(await makeRoom(ctx, A, runestone, 1)).toBe(sizeC);
      expect([textOf(B), read(C), textOf(D)]).toEqual(['oldest', null, 'newest']);
      expect(await makeRoom(ctx, A, runestone, 1)).toBe(sizeB);
      expect(read(B)).toBeNull();
      expect(await makeRoom(ctx, A, runestone, 10 ** 9)).toBe(sizeD);
      expect(await makeRoom(ctx, A, runestone, 10 ** 9)).toBe(0);
      expect(textOf(A)).toBe('restored here');
    });

    it('frees drafts no tab can be offered before the newest per editor and workspace (Codex on #141)', async () => {
      await registerLifetime(ctx, D);
      put(B, 'oldest, but the newest for doc:1', 'doc:1');
      leave(B);
      clock += 1000;
      put(C, 'older than the newest for scratch');
      leave(C);
      clock += 1000;
      put(D, 'the newest for scratch');
      leave(D);
      expect(await makeRoom(ctx, A, runestone, 1)).toBeGreaterThan(0);
      expect([textOf(B, 'doc:1'), read(C), textOf(D)]).toEqual([
        'oldest, but the newest for doc:1',
        null,
        'the newest for scratch',
      ]);
      // Then the oldest of the rest.
      await makeRoom(ctx, A, runestone, 1);
      expect(read(B, 'doc:1')).toBeNull();
      expect(textOf(D)).toBe('the newest for scratch');
    });

    it('never frees this tab’s own, an open tab’s, one on offer or one mid-transfer', async () => {
      const open: Me = { tab: 'tab-open', instance: 'o1' };
      put(A, 'mine');
      put(open, 'never left');
      put(B, 'offered');
      leave(B);
      put(C, 'being restored');
      leave(C);
      backend.entries.set(`gone:${recordKey('runestone', C.tab, SCRATCH)}`, {
        phase: 'claimed',
        reason: 'transferred',
        srcInstance: C.instance,
        at: clock,
        by: D.tab,
        instance: D.instance,
        dest: recordKey('runestone', D.tab, SCRATCH),
        hash: 'x',
      });
      const protect = new Set([recordKey('runestone', B.tab, SCRATCH)]);
      expect(await makeRoom(ctx, A, runestone, 10 ** 9, protect)).toBe(0);
      expect([textOf(A), textOf(open), textOf(B), textOf(C)]).toEqual([
        'mine',
        'never left',
        'offered',
        'being restored',
      ]);
    });
  });

  describe('legacy single-slot drafts', () => {
    const LEGACY_KEY = 'bifrost.runestone.draft';
    const old = (text: string) => JSON.stringify({ title: 'Old', text, savedAt: 5 });

    it('offers a pre-update draft with something in it, and nothing for a blank one', async () => {
      local.set(LEGACY_KEY, old('{"kept":1}'));
      expect(await findLegacy(ctx, 'runestone', LEGACY)).toMatchObject({
        payload: { title: 'Old', text: '{"kept":1}', baseline: null },
        savedAt: 5,
      });
      local.set(LEGACY_KEY, old('  '));
      expect(await findLegacy(ctx, 'runestone', LEGACY)).toBeNull();
      expect(await findLegacy(ctx, 'variant', LEGACY)).toBeNull();
    });

    it('is not offered again once dismissed, while the old key holds that value', async () => {
      local.set(LEGACY_KEY, old('{"kept":1}'));
      const found = await findLegacy(ctx, 'runestone', LEGACY);
      await dismissLegacy(ctx, 'runestone', found!.hash);
      expect(await findLegacy(ctx, 'runestone', LEGACY)).toBeNull();
      // Kept, not deleted; a different value is offered on its own merits.
      expect(local.get(LEGACY_KEY)).toBe(old('{"kept":1}'));
      local.set(LEGACY_KEY, old('{"other":2}'));
      expect((await findLegacy(ctx, 'runestone', LEGACY))?.payload.text).toBe('{"other":2}');
    });

    it('never overwrites this tab’s own scratch draft with it', async () => {
      local.set(LEGACY_KEY, old('{"kept":1}'));
      put(A, 'typed here meanwhile');
      expect(await acceptLegacy(ctx, A, 'runestone', SCRATCH, LEGACY)).toEqual({ status: 'own' });
      expect(textOf(A)).toBe('typed here meanwhile');
      expect(local.get(LEGACY_KEY)).toBe(old('{"kept":1}'));
    });

    it('never overwrites a draft the mirror wrote while the claim was committing', async () => {
      local.set(LEGACY_KEY, old('{"kept":1}'));
      const run = backend.run;
      let calls = 0;
      backend.run = async (work) => {
        const result = await run(work);
        calls += 1;
        if (calls === 1) put(A, 'typed while restoring');
        return result;
      };
      const result = await acceptLegacy(ctx, A, 'runestone', SCRATCH, LEGACY);
      backend.run = run;
      expect(result).toEqual({ status: 'own' });
      expect(textOf(A)).toBe('typed while restoring');
      expect(local.get(LEGACY_KEY)).toBe(old('{"kept":1}'));
      expect(backend.entries.has('legacy:runestone')).toBe(false);
    });

    it('keeps its copy when another tab completed it for this one and then cleared the journal', async () => {
      local.set(LEGACY_KEY, old('{"kept":1}'));
      let calls = 0;
      backend.delay = async () => {
        calls += 1;
        if (calls !== 2) return;
        backend.delay = () => Promise.resolve();
        clock += CLAIM_LEASE_MS + 1;
        // Completed for this tab from its copy (the old key goes), then
        // forgotten: consumed with the old key empty clears the journal.
        await findLegacy(ctx, 'runestone', LEGACY);
        await findLegacy(ctx, 'runestone', LEGACY);
      };
      const result = await acceptLegacy(ctx, A, 'runestone', SCRATCH, LEGACY);
      expect(result).toMatchObject({ status: 'ok', payload: { text: '{"kept":1}' } });
      expect(textOf(A)).toBe('{"kept":1}');
      expect(local.get(LEGACY_KEY)).toBeNull();
    });

    it('keeps the old key when the completing commit fails after its callback ran', async () => {
      local.set(LEGACY_KEY, old('{"kept":1}'));
      let edited = false;
      const run = backend.run;
      let calls = 0;
      backend.run = async (work) => {
        calls += 1;
        if (calls !== 2) return run(work);
        backend.failNext = 1;
        try {
          return await run(work);
        } finally {
          edited = true;
        }
      };
      const result = await acceptLegacy(ctx, A, 'runestone', SCRATCH, LEGACY, () => !edited);
      backend.run = run;
      expect(result).toEqual({ status: 'own' });
      expect(local.get(LEGACY_KEY)).toBe(old('{"kept":1}'));
      expect(read(A)).toBeNull();
    });

    it('withdraws its copy when the buffer changed on screen before the transfer completed', async () => {
      local.set(LEGACY_KEY, old('{"kept":1}'));
      let edited = false;
      let calls = 0;
      backend.delay = async () => {
        calls += 1;
        if (calls === 2) edited = true;
      };
      const result = await acceptLegacy(ctx, A, 'runestone', SCRATCH, LEGACY, () => !edited);
      backend.delay = () => Promise.resolve();
      expect(result).toEqual({ status: 'own' });
      expect(read(A)).toBeNull();
      expect(local.get(LEGACY_KEY)).toBe(old('{"kept":1}'));
      expect((await findLegacy(ctx, 'runestone', LEGACY))?.payload.text).toBe('{"kept":1}');
    });

    it('counts a transfer another tab completed for it during a stall as done', async () => {
      local.set(LEGACY_KEY, old('{"kept":1}'));
      let calls = 0;
      backend.delay = async () => {
        calls += 1;
        if (calls === 2) {
          clock += CLAIM_LEASE_MS + 1;
          await findLegacy(ctx, 'runestone', LEGACY);
        }
      };
      const result = await acceptLegacy(ctx, A, 'runestone', SCRATCH, LEGACY);
      backend.delay = () => Promise.resolve();
      expect(result).toMatchObject({ status: 'ok', payload: { text: '{"kept":1}' } });
      expect(textOf(A)).toBe('{"kept":1}');
    });

    it('moves it into one tab, once, and removes the old key only after the copy verifies', async () => {
      local.set(LEGACY_KEY, old('{"kept":1}'));
      const result = await acceptLegacy(ctx, A, 'runestone', SCRATCH, LEGACY);
      expect(result).toMatchObject({ status: 'ok', payload: { text: '{"kept":1}' } });
      expect(textOf(A)).toBe('{"kept":1}');
      expect(local.get(LEGACY_KEY)).toBeNull();
      expect(await findLegacy(ctx, 'runestone', LEGACY)).toBeNull();
      expect(await acceptLegacy(ctx, B, 'runestone', SCRATCH, LEGACY)).toEqual({ status: 'gone' });
    });

    it('lets exactly one of two racing tabs take it', async () => {
      local.set(LEGACY_KEY, old('{"kept":1}'));
      const results = await Promise.all([
        acceptLegacy(ctx, A, 'runestone', SCRATCH, LEGACY),
        acceptLegacy(ctx, B, 'runestone', SCRATCH, LEGACY),
      ]);
      expect(results.map((result) => result.status).sort()).toEqual(['gone', 'ok']);
      expect([read(A), read(B)].filter((raw) => raw !== null)).toHaveLength(1);
    });

    it('keeps the old key and offers it again when the copy cannot be written', async () => {
      local.set(LEGACY_KEY, old('{"kept":1}'));
      const realSet = local.set;
      local.set = (k, v) => {
        if (k.startsWith('bifrost.drafts.')) throw new DOMException('no', 'SecurityError');
        realSet(k, v);
      };
      expect(await acceptLegacy(ctx, A, 'runestone', SCRATCH, LEGACY)).toEqual({
        status: 'failed',
        reason: 'browser storage is blocked',
      });
      local.set = realSet;
      expect(local.get(LEGACY_KEY)).toBe(old('{"kept":1}'));
      expect(await findLegacy(ctx, 'runestone', LEGACY)).not.toBeNull();
    });

    it('reconciles an interrupted transfer: completed if the copy verified, released if not', async () => {
      local.set(LEGACY_KEY, old('{"kept":1}'));
      // Interrupted after the claim committed and the copy was written: the
      // completing transaction never commits (as if the tab were killed).
      let calls = 0;
      backend.delay = async () => {
        calls += 1;
        if (calls === 2) throw new Error('tab killed');
      };
      expect(await acceptLegacy(ctx, A, 'runestone', SCRATCH, LEGACY)).toMatchObject({
        status: 'ok',
        warning: 'the transfer could not be marked complete (tab killed)',
      });
      backend.delay = () => Promise.resolve();
      expect(local.get(LEGACY_KEY)).not.toBeNull();
      expect(await findLegacy(ctx, 'runestone', LEGACY)).toBeNull();
      clock += CLAIM_LEASE_MS + 1;
      expect(await findLegacy(ctx, 'runestone', LEGACY)).toBeNull();
      expect(local.get(LEGACY_KEY)).toBeNull();
      expect(textOf(A)).toBe('{"kept":1}');

      // Interrupted before the copy landed: released and offered again.
      local.set(LEGACY_KEY, old('{"second":2}'));
      backend.entries.set('legacy:runestone', {
        phase: 'claimed',
        by: B.tab,
        instance: B.instance,
        dest: recordKey('runestone', B.tab, SCRATCH),
        hash: 'whatever',
        payloadHash: 'nothing',
        at: clock,
      });
      expect(await findLegacy(ctx, 'runestone', LEGACY)).toBeNull();
      clock += CLAIM_LEASE_MS + 1;
      expect((await findLegacy(ctx, 'runestone', LEGACY))?.payload.text).toBe('{"second":2}');
    });

    it('never removes a value an older tab wrote after the copy was taken, and offers it anew', async () => {
      local.set(LEGACY_KEY, old('{"first":1}'));
      let calls = 0;
      backend.delay = async () => {
        calls += 1;
        // An old-version tab, still open, writes the slot mid-transfer.
        if (calls === 2) local.set(LEGACY_KEY, old('{"later":2}'));
      };
      expect(await acceptLegacy(ctx, A, 'runestone', SCRATCH, LEGACY)).toMatchObject({
        status: 'ok',
      });
      backend.delay = () => Promise.resolve();
      expect(local.get(LEGACY_KEY)).toBe(old('{"later":2}'));
      expect((await findLegacy(ctx, 'runestone', LEGACY))?.payload.text).toBe('{"later":2}');
    });
  });

  it('registers nothing for a page that yielded its id meanwhile, and releases only its own entry', async () => {
    // A page that gave its id up to a live twin before its registration ran.
    expect(await registerLifetime(ctx, { tab: B.tab, instance: 'late' }, () => false)).toBe(false);
    expect(backend.entries.get(`tab:${B.tab}`)).toMatchObject({ instance: B.instance });
    // One that registered first, then yielded: its entry goes, a twin's stays.
    await registerLifetime(ctx, { tab: C.tab, instance: 'yielder' });
    await releaseLifetime(ctx, { tab: C.tab, instance: 'yielder' });
    expect(backend.entries.has(`tab:${C.tab}`)).toBe(false);
    await releaseLifetime(ctx, { tab: B.tab, instance: 'someone else' });
    expect(backend.entries.get(`tab:${B.tab}`)).toMatchObject({ instance: B.instance });
  });

  it('a new lifetime clears its own departure and earlier decisions about its records', async () => {
    put(A, 'x');
    leave(A);
    backend.entries.set(`gone:${recordKey('runestone', A.tab, SCRATCH)}`, {
      phase: 'done',
      reason: 'pruned',
      srcInstance: A.instance,
      at: clock,
    });
    await registerLifetime(ctx, { tab: A.tab, instance: 'a2' });
    expect(local.get(leftKey(A.tab))).toBeNull();
    expect(backend.entries.has(`gone:${recordKey('runestone', A.tab, SCRATCH)}`)).toBe(false);
    expect(backend.entries.get(`tab:${A.tab}`)).toMatchObject({ instance: 'a2' });
  });
});
