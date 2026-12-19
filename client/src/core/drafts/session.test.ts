// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { memoryBackend } from './coordinator';
import { findOffer } from './protocol';
import { SCRATCH, leftKey, makeEnvelope, parseDeparture, recordKey } from './records';
import { createTestSession } from './testing';
import { memoryStorage } from './storage';
import { textDraftCodec } from './documents';
import type { DraftSession } from './session';

describe('DraftSession (PLAN-43)', () => {
  const sessions: DraftSession[] = [];
  afterEach(() => {
    for (const session of sessions.splice(0)) session.stop();
    localStorage.clear();
  });

  const start = (overrides: Parameters<typeof createTestSession>[0] = {}) => {
    const session = createTestSession(overrides);
    sessions.push(session);
    session.start();
    return session;
  };

  it('flushes every editor, then records leaving, when the page is unloaded', () => {
    const session = start();
    const me = session.me();
    if (!me) throw new Error('not ready');
    const order: string[] = [];
    session.registerFlusher(() => {
      order.push('flush');
      expect(localStorage.getItem(leftKey(me.tab))).toBeNull();
    });
    window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: false }));
    order.push('after');
    expect(order).toEqual(['flush', 'after']);
    expect(parseDeparture(localStorage.getItem(leftKey(me.tab)))).toMatchObject({
      instance: session.identity.instance,
    });
  });

  it('flushes without recording a departure for the back/forward cache or a hidden tab', () => {
    const session = start();
    const me = session.me();
    if (!me) throw new Error('not ready');
    const flushes = vi.fn();
    session.registerFlusher(flushes);
    window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    expect(flushes).toHaveBeenCalledTimes(2);
    expect(localStorage.getItem(leftKey(me.tab))).toBeNull();
  });

  it('clears its own earlier departure the moment it is back, even with no IndexedDB', async () => {
    vi.useFakeTimers();
    try {
      const tabStore = memoryStorage({ 'bifrost.tab.id': 'tab-back' });
      localStorage.setItem(leftKey('tab-back'), JSON.stringify({ instance: 'old', at: 1 }));
      // A channel nobody answers on: the reload keeps its id after the wait.
      const quiet = { onmessage: null, postMessage: () => undefined, close: () => undefined };
      const reloaded = start({ session: tabStore, backend: null, openChannel: () => quiet });
      expect(reloaded.ready).toBe(false);
      vi.advanceTimersByTime(300);
      expect(reloaded.me()?.tab).toBe('tab-back');
      expect(localStorage.getItem(leftKey('tab-back'))).toBeNull();
      expect(await reloaded.coordinated()).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('sweeps once, shortly after the last request, and not when another tab leaves', async () => {
    vi.useFakeTimers();
    try {
      const session = start();
      const sweeps = vi.spyOn(session, 'sweepNow').mockResolvedValue(0);
      session.requestSweep();
      vi.advanceTimersByTime(1_500);
      session.requestSweep();
      vi.advanceTimersByTime(1_999);
      expect(sweeps).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(sweeps).toHaveBeenCalledTimes(1);
      // A departed tab's drafts are kept for days: its leaving schedules nothing.
      window.dispatchEvent(
        new StorageEvent('storage', {
          key: leftKey('tab-gone'),
          newValue: '{"instance":"x","at":1}',
        }),
      );
      vi.advanceTimersByTime(60 * 60_000);
      expect(sweeps).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('drops a write waiting for room once this page has given its id up to a twin', async () => {
    const session = start();
    await session.coordinated();
    const me = session.me();
    if (!me) throw new Error('not ready');
    const key = recordKey('runestone', me.tab, SCRATCH);
    let release: () => void = () => undefined;
    const made = new Promise<void>((resolve) => {
      release = resolve;
    });
    vi.spyOn(session, 'makeRoom').mockImplementation(async () => {
      await made;
      return 1;
    });
    const written = vi.fn();
    session.writeWhenRoom(key, { payload: 'x', envelope: () => 'raw', written }, 1);
    expect(session.unwrittenFor(key)).toBe('x');
    // A late twin answered: this page took a new id, and the old one is the twin's.
    session.identity.tab = 'tab-new';
    release();
    for (let i = 0; i < 5; i += 1) await Promise.resolve();
    expect(localStorage.getItem(key)).toBeNull();
    expect(session.unwrittenFor(key)).toBeUndefined();
    expect(written).not.toHaveBeenCalled();
  });

  it('asks again whether a twin holds its id when it wakes or becomes visible', () => {
    const sent: unknown[] = [];
    const channel = {
      onmessage: null,
      postMessage: (m: unknown) => sent.push(m),
      close: () => undefined,
    };
    const session = start({ openChannel: () => channel });
    expect(session.ready).toBe(true);
    sent.length = 0;
    document.dispatchEvent(new Event('resume'));
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    expect(sent).toEqual([
      expect.objectContaining({ t: 'probe', tab: session.me()?.tab }),
      expect.objectContaining({ t: 'probe', tab: session.me()?.tab }),
    ]);
  });

  it('makes a departed tab’s draft offerable to another tab at once', async () => {
    const clock = 5_000_000;
    const backend = memoryBackend();
    const closing = start({ backend, now: () => clock });
    const other = start({ backend, now: () => clock, target: null, doc: null });
    const closingMe = closing.me();
    const otherMe = other.me();
    if (!closingMe || !otherMe) throw new Error('not ready');
    await closing.coordinated();
    await other.coordinated();
    localStorage.setItem(
      recordKey('runestone', closingMe.tab, SCRATCH),
      JSON.stringify(
        makeEnvelope(
          { feature: 'runestone', tab: closingMe.tab, workspace: SCRATCH },
          { title: 't', text: 'left behind', baseline: null },
          clock,
        ),
      ),
    );
    // Offered at once: a tab that left may have been discarded, and comes
    // back for the draft, so restoring takes a copy and nothing waits.
    window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: false }));
    const ctx = await other.coordinated();
    if (!ctx) throw new Error('no coordination');
    const found = await findOffer(ctx, otherMe, 'runestone', SCRATCH, textDraftCodec, () => true);
    expect(found.offer?.envelope.payload.text).toBe('left behind');
  });
});
