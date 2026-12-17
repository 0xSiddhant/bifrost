import { lazy, Suspense, useCallback, useState, type ComponentType } from 'react';
import { withChunkTimeout } from '../../../core/chunkError';
import { log } from '../../../core/log';
import { Button } from '../../../core/ui/Button';
import { ChunkBoundary } from '../../../core/ui/ChunkBoundary';
import { useToolState } from '../useToolState';

type Pane = 'gitignore' | 'license';

const PANES: { id: Pane; label: string }[] = [
  { id: 'gitignore', label: '.gitignore' },
  { id: 'license', label: 'License' },
];

/**
 * Each pane's chunk, which carries its bundled data (about 46 kB and 127 kB
 * gzipped), so neither is paid for until its tab is shown. Offline mode warms
 * the same two imports (`app/offlineWarmLoad.ts`).
 */
export const BOILERPLATE_PANE_CHUNKS: Record<Pane, () => Promise<ComponentType>> = {
  gitignore: () => import('./boilerplate/GitignorePane').then((module) => module.GitignorePane),
  license: () => import('./boilerplate/LicensePane').then((module) => module.LicensePane),
};

/**
 * A fresh lazy pane. React keeps a rejected `lazy()` for good, so a retry
 * builds a new one (`core/guide/GuideButton.tsx` does the same).
 */
function lazyPane(pane: Pane) {
  return lazy(() =>
    withChunkTimeout(BOILERPLATE_PANE_CHUNKS[pane]()).then((component) => ({ default: component })),
  );
}

/**
 * Boilerplate (PLAN-47): a `.gitignore` combined from GitHub's templates, or a
 * licence filled in as GitHub fills it. The text is a snapshot bundled with
 * the page (`./bifrost boilerplate` refreshes it), so the tool contacts
 * nothing: it works offline, on a LAN with no internet, and spends none of
 * GitHub's shared 60-an-hour limit.
 */
export function BoilerplateTool() {
  const [pane, setPane] = useToolState<Pane>('boilerplate.pane', 'gitignore');
  const [panes, setPanes] = useState(() => ({
    gitignore: lazyPane('gitignore'),
    license: lazyPane('license'),
  }));
  const [failed, setFailed] = useState<Record<Pane, boolean>>({ gitignore: false, license: false });
  const [attempt, setAttempt] = useState(0);

  const chunkFailed = useCallback(
    (error: Error) => {
      log.warn(`toolbox: the boilerplate ${pane} pane could not be loaded: ${error.message}`, {
        module: 'toolbox',
      });
      setFailed((current) => ({ ...current, [pane]: true }));
    },
    [pane],
  );

  const retry = () => {
    setPanes((current) => ({ ...current, [pane]: lazyPane(pane) }));
    setFailed((current) => ({ ...current, [pane]: false }));
    setAttempt((count) => count + 1);
  };

  const Current = panes[pane];
  const label = PANES.find((option) => option.id === pane)?.label ?? pane;

  return (
    <>
      <div className="tool-bar">
        <div className="tool-chiprow" role="group" aria-label="File to make">
          {PANES.map((option) => (
            <Button
              key={option.id}
              variant={option.id === pane ? 'primary' : 'ghost'}
              size="sm"
              aria-pressed={option.id === pane}
              onClick={() => setPane(option.id)}
            >
              {option.label}
            </Button>
          ))}
        </div>
      </div>

      {failed[pane] ? (
        <div className="tool-binary">
          <p className="tool-binary__note" role="status">
            The {label} templates could not be loaded. Check the connection and try again; if it
            keeps failing, reload the page.
          </p>
          <Button size="sm" onClick={retry}>
            Try again
          </Button>
        </div>
      ) : (
        <ChunkBoundary key={`${pane}-${attempt}`} onChunkError={chunkFailed}>
          <Suspense fallback={<p className="caption">Loading the {label} templates…</p>}>
            <Current />
          </Suspense>
        </ChunkBoundary>
      )}
    </>
  );
}
