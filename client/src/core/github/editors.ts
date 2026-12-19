import { FORMAT_FILE, JSON_FORMATS } from '../json';

/**
 * Which editor opens which file (PLAN-45): one table for a drop's extension
 * test, a URL import's, and the refusal that names the right editor for a file
 * of another type. The picker's `accept` lists the same extensions.
 */

export type EditorId = 'runestone' | 'edda' | 'groot' | 'atlas';

export interface EditorFiles {
  id: EditorId;
  /** As the nav names it. */
  editor: string;
  /** Its unsaved route, the one `?from=` opens. */
  path: string;
  /** Lower-case extensions with their dot. */
  extensions: readonly string[];
  /** For refusals: ".json, .jsonc and .jsonl files". */
  label: string;
}

const listed = (extensions: readonly string[]): string => {
  const head = extensions.slice(0, -1).join(', ');
  const last = extensions[extensions.length - 1] ?? '';
  return `${head ? `${head} and ` : ''}${last} files`;
};

const files = (id: EditorId, editor: string, extensions: readonly string[]): EditorFiles => ({
  id,
  editor,
  path: `/${id}`,
  extensions,
  label: listed(extensions),
});

export const EDITOR_FILES: Record<EditorId, EditorFiles> = {
  runestone: files(
    'runestone',
    'Runestone',
    JSON_FORMATS.map((format) => FORMAT_FILE[format].extension),
  ),
  edda: files('edda', 'Edda', ['.md', '.markdown', '.txt']),
  groot: files('groot', 'Groot', ['.yaml', '.yml']),
  atlas: files('atlas', 'Atlas', ['.xml', '.plist']),
};

/** Does this editor open a file of this name? The same test its drop uses. */
export function editorAccepts(id: EditorId, name: string): boolean {
  const lower = name.toLowerCase();
  return EDITOR_FILES[id].extensions.some((extension) => lower.endsWith(extension));
}

/** The editor that opens a file of this name, if any does. */
export function editorFor(name: string): EditorFiles | null {
  return (
    (Object.keys(EDITOR_FILES) as EditorId[])
      .filter((id) => editorAccepts(id, name))
      .map((id) => EDITOR_FILES[id])[0] ?? null
  );
}
