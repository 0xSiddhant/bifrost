// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { copyText } from './copy';

/**
 * copyText's three paths. The fallback is what every LAN device takes (plain
 * http has no navigator.clipboard), and since the Chromium journeys are granted
 * clipboard permission it is no longer exercised by them, so it is pinned here.
 */

type ExecCommand = (command: string) => boolean;

function setClipboard(writeText: ((text: string) => Promise<void>) | undefined): void {
  Object.defineProperty(navigator, 'clipboard', {
    value: writeText ? { writeText } : undefined,
    configurable: true,
  });
}

let execCommand: ReturnType<typeof vi.fn<ExecCommand>>;
let copied: string | undefined;

beforeEach(() => {
  copied = undefined;
  execCommand = vi.fn<ExecCommand>((command) => {
    // What the browser would copy: the selected text of the hidden textarea.
    if (command === 'copy') copied = document.querySelector('textarea')?.value;
    return true;
  });
  Object.defineProperty(document, 'execCommand', { value: execCommand, configurable: true });
});

afterEach(() => {
  setClipboard(undefined);
  document.body.replaceChildren();
});

function leftoverTextareas(): number {
  return document.querySelectorAll('textarea').length;
}

describe('copyText', () => {
  it('writes through the async Clipboard API when it is there and allowed', async () => {
    const writeText = vi.fn(async () => {});
    setClipboard(writeText);

    expect(await copyText('a record')).toBe(true);
    expect(writeText).toHaveBeenCalledWith('a record');
    expect(execCommand).not.toHaveBeenCalled();
  });

  it('falls back to execCommand on plain http, where navigator.clipboard is absent', async () => {
    setClipboard(undefined);

    expect(await copyText('from the LAN')).toBe(true);
    expect(execCommand).toHaveBeenCalledWith('copy');
    expect(copied).toBe('from the LAN');
    expect(leftoverTextareas()).toBe(0);
  });

  it('falls back to execCommand when the async API refuses', async () => {
    setClipboard(async () => {
      throw Object.assign(new Error('Write permission denied.'), { name: 'NotAllowedError' });
    });

    expect(await copyText('refused first')).toBe(true);
    expect(copied).toBe('refused first');
  });

  it('reports failure when execCommand refuses', async () => {
    setClipboard(undefined);
    execCommand.mockReturnValue(false);

    expect(await copyText('x')).toBe(false);
    expect(leftoverTextareas()).toBe(0);
  });

  it('reports failure when execCommand throws', async () => {
    setClipboard(undefined);
    execCommand.mockImplementation(() => {
      throw new Error('not allowed');
    });

    expect(await copyText('x')).toBe(false);
  });
});
