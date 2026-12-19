// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readThemeMode, useThemeMode } from './useThemeMode';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}

/** What the engine does on apply: the mode first, then the id. */
const applyTheme = (id: string, mode: 'dark' | 'light') => {
  document.documentElement.style.colorScheme = mode;
  document.documentElement.setAttribute('data-theme', id);
};

function Probe() {
  return <span>{useThemeMode()}</span>;
}

describe('useThemeMode', () => {
  let container: HTMLDivElement;
  let root: Root;
  let renders = 0;

  function Counting() {
    renders += 1;
    return <Probe />;
  }

  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    renders = 0;
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    document.documentElement.removeAttribute('style');
    document.documentElement.removeAttribute('data-theme');
  });

  it('follows a theme change without a reload', async () => {
    applyTheme('aurora', 'dark');
    await act(async () => root.render(<Probe />));
    expect(container.textContent).toBe('dark');

    await act(async () => applyTheme('daybreak', 'light'));
    expect(container.textContent).toBe('light');

    await act(async () => applyTheme('yule', 'dark'));
    expect(container.textContent).toBe('dark');
  });

  it('does not re-render for a theme of the same mode', async () => {
    applyTheme('aurora', 'dark');
    await act(async () => root.render(<Counting />));
    const before = renders;
    await act(async () => applyTheme('yule', 'dark'));
    expect(renders).toBe(before);
  });

  it("falls back to the stylesheet's colour scheme before any theme is applied", () => {
    expect(readThemeMode()).toBe('dark');
    const sheet = document.createElement('style');
    sheet.textContent = ':root { color-scheme: light; }';
    document.head.append(sheet);
    try {
      expect(readThemeMode()).toBe('light');
    } finally {
      sheet.remove();
    }
  });
});
