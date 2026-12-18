import { useMemo } from 'react';
import { copyText } from '../../core/copy';
import { notify } from '../../core/notify';
import { saveText } from '../../core/saveBlob';
import { Button } from '../../core/ui/Button';
import { Input } from '../../core/ui/Field';
import { CloseIcon, DownloadIcon } from '../../core/ui/icons';
import raw from './data/gitignore.json?raw';
import type { GitignoreData, GitignoreTemplate } from './data/types';
import {
  composeGitignore,
  filterTemplates,
  groupTemplates,
  hasLoneCarriageReturn,
} from './boilerplate';
import { SnapshotFooter } from './SnapshotFooter';

let parsed: GitignoreData | null = null;

/**
 * The snapshot, parsed the first time the pane shows and kept. It arrives as
 * text (`?raw`, every `/` escaped for the standalone guard) because parsing a
 * JSON string is cheaper than evaluating the same data as a literal.
 */
function snapshot(): GitignoreData {
  parsed ??= JSON.parse(raw) as GitignoreData;
  return parsed;
}

const GROUPS: { group: GitignoreTemplate['group']; legend: string }[] = [
  { group: 'root', legend: 'Languages and frameworks' },
  { group: 'global', legend: 'Global: operating systems, editors and tools' },
];

export interface GitignorePaneProps {
  query: string;
  onQuery: (query: string) => void;
  /** Template ids, in the order picked. */
  selected: string[];
  onSelected: (selected: string[]) => void;
}

/**
 * The `.gitignore` pane (PLAN-47): templates picked in an order, combined
 * verbatim in that order. Native checkboxes in two labelled groups, so the
 * list is keyboard- and screen-reader-complete without a custom combobox. The
 * page holds the filter and the picks, so switching files keeps them.
 */
export function GitignorePane({
  query,
  onQuery: setQuery,
  selected,
  onSelected: setSelected,
}: GitignorePaneProps) {
  const data = snapshot();

  const groups = useMemo(() => groupTemplates(data.templates), [data]);
  const byId = useMemo(
    () => new Map(data.templates.map((template) => [template.id, template])),
    [data],
  );
  const matching = useMemo(
    () => new Set(filterTemplates(query, data.templates).map((template) => template.id)),
    [query, data],
  );
  // An id a refresh removed is dropped quietly: its template is gone.
  const picked = useMemo(() => selected.filter((id) => byId.has(id)), [selected, byId]);
  const text = useMemo(() => composeGitignore(picked, data.templates), [picked, data]);

  const toggle = (id: string, on: boolean) => {
    const rest = picked.filter((other) => other !== id);
    setSelected(on ? [...rest, id] : rest);
  };

  const copy = async () => {
    if (!text) return;
    if (await copyText(text)) notify.ok('Copied the .gitignore');
    else notify.error('Could not reach the clipboard — select the text and copy it by hand.');
  };

  // octet-stream, not text/plain: Chromium adds `.txt` to a text download with
  // no extension of its own, and drops a leading dot whatever the type.
  const download = () => {
    if (text) saveText(text, '.gitignore', 'application/octet-stream');
  };

  return (
    <div className="boil-pair">
      <div className="boil-picker">
        <Input
          label="Filter templates"
          type="search"
          placeholder="Swift, macOS, JetBrains…"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />

        <div className="boil-picked">
          <span className="caption" aria-live="polite">
            {picked.length === 0 ? 'None picked yet' : `${picked.length} picked, in this order`}
          </span>
          {picked.length > 0 && (
            <Button variant="ghost" size="sm" onClick={() => setSelected([])}>
              Clear
            </Button>
          )}
        </div>
        {picked.length > 0 && (
          <ol className="boil-chips" aria-label="Picked templates, in order">
            {picked.map((id) => {
              const template = byId.get(id);
              return (
                <li key={id}>
                  <button
                    type="button"
                    className="chip chip--on boil-chip"
                    aria-label={`Remove ${template?.name ?? id}`}
                    onClick={() => toggle(id, false)}
                  >
                    {template?.name ?? id}
                    <CloseIcon size={12} />
                  </button>
                </li>
              );
            })}
          </ol>
        )}

        <div className="boil-list">
          {GROUPS.map(({ group, legend }) => {
            const shown = groups[group].filter((template) => matching.has(template.id));
            if (shown.length === 0) return null;
            return (
              <fieldset key={group} className="boil-group">
                <legend className="boil-group__legend">
                  {legend} <span className="boil-group__count">({shown.length})</span>
                </legend>
                {shown.map((template) => (
                  <label key={template.id} className="check-row boil-check">
                    <input
                      type="checkbox"
                      checked={picked.includes(template.id)}
                      onChange={(event) => toggle(template.id, event.target.checked)}
                    />
                    <span>{template.name}</span>
                  </label>
                ))}
              </fieldset>
            );
          })}
          {matching.size === 0 && (
            <p className="caption" role="status">
              No template matches “{query.trim()}”.
            </p>
          )}
        </div>
      </div>

      <div className="boil-result">
        <div className="boil-bar">
          <span className="boil-filename mono">.gitignore</span>
          <span className="boil-bar__spacer" />
          <Button size="sm" onClick={copy} disabled={!text}>
            Copy
          </Button>
          <Button variant="ghost" size="sm" onClick={download} disabled={!text}>
            <DownloadIcon size={16} /> Download
          </Button>
        </div>
        {text ? (
          <pre
            className="boil-output mono"
            role="region"
            tabIndex={0}
            aria-label="The combined .gitignore"
          >
            {text}
          </pre>
        ) : (
          <p className="boil-empty caption">
            Pick templates on the left: they are combined here in the order you pick them.
          </p>
        )}
        <p className="caption">
          Each template is copied as GitHub publishes it. A pattern two templates share appears
          twice, which is harmless: nothing is removed, because a later line can undo an earlier
          one.
        </p>
        {hasLoneCarriageReturn(text) && (
          <p className="caption">
            macOS’s <code>Icon</code> pattern holds a carriage return that copying and pasting can
            turn into a line break. Download keeps it exact.
          </p>
        )}
        <p className="caption">
          Browsers save a download without its leading dot, so it may arrive as{' '}
          <code>gitignore</code>: rename it <code>.gitignore</code>.
        </p>
        <SnapshotFooter
          what="Templates"
          source={data.source}
          generatedAt={data.generatedAt}
          terms="CC0"
        />
      </div>
    </div>
  );
}
