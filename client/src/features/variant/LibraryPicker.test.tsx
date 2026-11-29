// @vitest-environment jsdom
/**
 * Variant's runestone picker (PLAN-08) and JSON Lines (PLAN-44): a JSONL
 * runestone is listed with the reason it cannot be compared, and never loaded.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}

const wire = vi.hoisted(() => ({
  listRunestones: vi.fn(),
  fetchRunestone: vi.fn(),
}));
vi.mock('../../core/runestone', () => wire);

import { LibraryPicker } from './LibraryPicker';

const summary = (id: string, name: string, format: string) => ({
  id,
  name,
  slug: `${name.toLowerCase().replace(/\s+/g, '-')}-${id}`,
  authorDeviceId: null,
  sizeBytes: 10,
  createdAt: 0,
  modifiedAt: 0,
  format,
});

describe('LibraryPicker', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    vi.clearAllMocks();
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
  });

  it('lists a JSONL runestone with its reason, and never loads it', async () => {
    wire.listRunestones.mockResolvedValue([
      summary('aaa111', 'Settings', 'json'),
      summary('bbb222', 'Events', 'jsonl'),
    ]);
    wire.fetchRunestone.mockResolvedValue({
      ...summary('aaa111', 'Settings', 'json'),
      content: '{}',
    });
    const onPick = vi.fn();
    await act(async () => {
      root.render(<LibraryPicker open side="left" onPick={onPick} onClose={() => {}} />);
    });

    const rows = [...container.querySelectorAll<HTMLButtonElement>('.variant-picker__list button')];
    const events = rows.find((row) => row.textContent?.includes('Events'));
    expect(events?.disabled).toBe(true);
    expect(events?.textContent).toContain('JSONL — JSONL holds one value per line');
    await act(async () => {
      events?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(wire.fetchRunestone).not.toHaveBeenCalled();

    const settings = rows.find((row) => row.textContent?.includes('Settings'));
    expect(settings?.disabled).toBe(false);
    await act(async () => {
      settings?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(wire.fetchRunestone).toHaveBeenCalledWith('settings-aaa111');
    expect(onPick).toHaveBeenCalledTimes(1);
  });
});
