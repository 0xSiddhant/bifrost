// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fileNameFor, saveBlob, saveText } from './saveBlob';

describe('fileNameFor', () => {
  it('names the file after the title in camelCase, with the extension', () => {
    expect(fileNameFor('Runed Draupnir', 'stone', '.json')).toBe('runedDraupnir.json');
    expect(fileNameFor('Völuspá notes', 'edda', '.md')).toBe('völuspáNotes.md');
    expect(fileNameFor('Realm map (draft) v2', 'groot', '.yaml')).toBe('realmMapDraftV2.yaml');
    expect(fileNameFor('ShoppingCart', 'loki', '.js')).toBe('shoppingCart.js');
  });

  it('drops path separators, reserved and control characters', () => {
    expect(fileNameFor('Realm/Midgard: notes?', 'stone', '.json')).toBe('realmMidgardNotes.json');
    expect(fileNameFor('a\u0000b\u001fc\u007fd\u009fe', 'stone', '.json')).toBe('aBCDE.json');
  });

  it('drops bidi controls, so a name reads as what it is', () => {
    expect(fileNameFor('invoice\u202Etxt.js', 'edda', '.md')).toBe('invoiceTxtJs.md');
    expect(fileNameFor('\u200e\u2066a\u2069\u200f', 'edda', '.md')).toBe('a.md');
  });

  it('drops leading dots, which would hide the file', () => {
    expect(fileNameFor('.env', 'stone', '.json')).toBe('env.json');
    expect(fileNameFor('../etc', 'stone', '.json')).toBe('etc.json');
  });

  it('falls back when no words are left', () => {
    expect(fileNameFor('', 'atlas', '.xml')).toBe('atlas.xml');
    expect(fileNameFor(' /\\: ', 'loki', '.js')).toBe('loki.js');
    expect(fileNameFor('...', 'groot', '.yaml')).toBe('groot.yaml');
  });

  it('can name a stem with no extension', () => {
    expect(fileNameFor('prod config', 'original', '')).toBe('prodConfig');
  });
});

/**
 * jsdom has no object URLs and does not download, so both are stood in for:
 * what is checked is what the browser is handed at the moment of the click.
 */
describe('saveBlob / saveText', () => {
  const created: Blob[] = [];
  const revoked: string[] = [];
  const clicks: { href: string; download: string; inDocument: boolean }[] = [];

  beforeEach(() => {
    created.length = 0;
    revoked.length = 0;
    clicks.length = 0;
    URL.createObjectURL = vi.fn((blob: Blob) => {
      created.push(blob);
      return `blob:test/${created.length}`;
    });
    URL.revokeObjectURL = vi.fn((url: string) => {
      revoked.push(url);
    });
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      clicks.push({ href: this.href, download: this.download, inDocument: this.isConnected });
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('clicks a download link that is in the document, then cleans up', () => {
    vi.useFakeTimers();
    const blob = new Blob([new Uint8Array([1, 2, 3])]);
    saveBlob(blob, 'out.bin');

    expect(created).toEqual([blob]);
    expect(clicks).toEqual([{ href: 'blob:test/1', download: 'out.bin', inDocument: true }]);
    // The link goes at once; the URL outlives the click, because WebKit
    // reads it after the click returns, and is released 40 s later.
    expect(document.querySelectorAll('a')).toHaveLength(0);
    vi.advanceTimersByTime(39_999);
    expect(revoked).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(revoked).toEqual(['blob:test/1']);
  });

  it('saves text under its name and media type', async () => {
    saveText('{"realm":"midgard"}', 'stone.json', 'application/json');

    expect(clicks).toEqual([{ href: 'blob:test/1', download: 'stone.json', inDocument: true }]);
    const [blob] = created;
    expect(blob?.type).toBe('application/json');
    expect(await blob?.text()).toBe('{"realm":"midgard"}');
  });

  it('keeps text byte-exact, including characters outside ASCII', async () => {
    const text = '# Völuspá 🌉\n';
    saveText(text, 'edda.md', 'text/markdown');
    // Plain arrays: jsdom's Blob and Node's TextEncoder build their
    // Uint8Arrays in different realms, which toEqual tells apart.
    const bytes = [...new Uint8Array(await (created[0] as Blob).arrayBuffer())];
    expect(bytes).toEqual([...new TextEncoder().encode(text)]);
  });
});
