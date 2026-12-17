import type { ReactNode } from 'react';
import type { SnapshotSource } from '../../data/types';

interface SnapshotFooterProps {
  /** What the snapshot holds, as the sentence's subject: "Templates". */
  what: string;
  source: SnapshotSource;
  generatedAt: string;
  /** The source's terms, after the date: "CC0". */
  terms: ReactNode;
}

/**
 * Where a Boilerplate snapshot came from and how old it is (PLAN-47): the
 * staleness of a bundled copy is stated rather than hidden. A link is not a
 * request; the page still contacts nothing until it is followed.
 */
export function SnapshotFooter({ what, source, generatedAt, terms }: SnapshotFooterProps) {
  return (
    <p className="caption boil-source">
      {what} from{' '}
      <a
        href={`https://github.com/${source.repo}/tree/${source.commit}`}
        target="_blank"
        rel="noreferrer noopener"
      >
        {source.repo} @ {source.commit.slice(0, 7)}
      </a>
      , as of {generatedAt} ({terms}). They are bundled with this page, so nothing you pick or type
      leaves your browser.
    </p>
  );
}
