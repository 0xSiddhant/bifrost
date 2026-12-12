import { useSyncExternalStore } from 'react';
import type { ThemeMode } from './resolve';

/**
 * The applied theme's `mode` (`dark` | `light`, docs/THEME-SPEC.md), live
 * (PLAN-46): Edda's GitHub surface picks GitHub's light or dark palette by
 * the theme, not by the operating system, so a dark theme on a light OS
 * still gets GitHub's dark one.
 *
 * The engine writes the mode to `<html>` as `color-scheme` beside
 * `data-theme`, and so does index.html's replay before any script has
 * loaded; this reads it there, and follows `data-theme` the way
 * `useMermaidDiagrams` does. Before any theme is applied the stylesheet's own
 * `color-scheme` answers.
 */
export function readThemeMode(): ThemeMode {
  const root = document.documentElement;
  const scheme = root.style.colorScheme || getComputedStyle(root).colorScheme;
  return /\blight\b/.test(scheme) && !/\bdark\b/.test(scheme) ? 'light' : 'dark';
}

function subscribe(onChange: () => void): () => void {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['data-theme'],
  });
  return () => observer.disconnect();
}

export function useThemeMode(): ThemeMode {
  return useSyncExternalStore(subscribe, readThemeMode, () => 'dark');
}
