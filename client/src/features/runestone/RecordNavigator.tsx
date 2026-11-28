import { useEffect, useState, type FormEvent } from 'react';
import { Button } from '../../core/ui/Button';
import { ChevronLeftIcon, ChevronRightIcon } from '../../core/ui/icons';

/**
 * The Record Navigator (PLAN-44): a JSONL document's own map. It addresses
 * physical lines, not parsed values — a blank or broken line is still a line
 * here, so the numbers match the editor's gutter and every error stays
 * reachable. The page decides what "the current line" is: the editor cursor's
 * line in Code view, the one picked here in Tree view.
 */
export interface RecordNavigatorProps {
  /** The current line, one-based. */
  line: number;
  /** Every physical line, valid or not. */
  lineCount: number;
  invalidCount: number;
  /** Is the current line a valid record (so it can be copied and shown as a tree)? */
  lineValid: boolean;
  /** Move to a line; only ever called with one from 1 to `lineCount`. */
  onGo(line: number): void;
  onCopyRecord(): void;
}

export function RecordNavigator({
  line,
  lineCount,
  invalidCount,
  lineValid,
  onGo,
  onCopyRecord,
}: RecordNavigatorProps) {
  const [entry, setEntry] = useState('');
  const [error, setError] = useState<string | null>(null);

  // A range error is about the entry that caused it; moving on clears it.
  useEffect(() => setError(null), [line]);

  // Only a whole number in range moves; anything else says the range and
  // leaves the cursor where it is. Checked against the count now, so an entry
  // typed before an edit removed lines is refused rather than clamped.
  const goToEntry = (event: FormEvent) => {
    event.preventDefault();
    const typed = entry.trim();
    const target = /^\d+$/.test(typed) ? Number(typed) : Number.NaN;
    if (!Number.isSafeInteger(target) || target < 1 || target > lineCount) {
      setError(
        lineCount === 1 ? 'This document has only line 1' : `Enter a line from 1 to ${lineCount}`,
      );
      return;
    }
    setError(null);
    setEntry('');
    onGo(target);
  };

  const valid = lineCount - invalidCount;
  return (
    <div className="rune-records" role="group" aria-label="Record navigator">
      <div className="rune-records__move">
        <Button
          size="sm"
          variant="ghost"
          aria-label="Previous line"
          disabled={line <= 1}
          onClick={() => onGo(line - 1)}
        >
          <ChevronLeftIcon size={14} />
        </Button>
        <span className="rune-records__where" aria-live="polite">
          Line <strong className="mono">{line}</strong> of {lineCount}
          {!lineValid && <span className="rune-records__bad"> · not a valid record</span>}
        </span>
        <Button
          size="sm"
          variant="ghost"
          aria-label="Next line"
          disabled={line >= lineCount}
          onClick={() => onGo(line + 1)}
        >
          <ChevronRightIcon size={14} />
        </Button>
      </div>
      <form className="rune-records__goto" onSubmit={goToEntry}>
        <input
          className="rune-records__input mono"
          inputMode="numeric"
          aria-label="Go to line"
          placeholder="Line"
          value={entry}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? 'rune-records-error' : undefined}
          onChange={(event) => {
            setEntry(event.target.value);
            setError(null);
          }}
        />
        <Button size="sm" variant="ghost" type="submit">
          Go
        </Button>
      </form>
      <span className="rune-records__counts caption">
        {valid} valid · {invalidCount} invalid
      </span>
      <Button
        size="sm"
        variant="ghost"
        disabled={!lineValid}
        title={lineValid ? 'Copy this line’s record' : 'This line is not a valid record'}
        onClick={onCopyRecord}
      >
        Copy record
      </Button>
      {error && (
        <span id="rune-records-error" className="rune-records__error" role="alert">
          {error}
        </span>
      )}
    </div>
  );
}
