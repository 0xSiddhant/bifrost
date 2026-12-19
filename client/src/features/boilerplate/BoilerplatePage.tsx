import { lazy, Suspense, useCallback, useState, type ComponentType } from 'react';
import { useSearchParams } from 'react-router-dom';
import { withChunkTimeout } from '../../core/chunkError';
import { log } from '../../core/log';
import { Button } from '../../core/ui/Button';
import { Card } from '../../core/ui/Card';
import { ChunkBoundary } from '../../core/ui/ChunkBoundary';
import { currentYear, type LicenseValues } from './boilerplate';
import type { GitignorePaneProps } from './GitignorePane';
import type { LicensePaneProps } from './LicensePane';
import './boilerplate.css';

type Pane = 'gitignore' | 'license';

const PANES: { id: Pane; label: string }[] = [
  { id: 'gitignore', label: '.gitignore' },
  { id: 'license', label: 'License' },
];

const DEFAULT_LICENSE = 'mit';

/**
 * Each pane's chunk, which carries its bundled data (about 46 kB and 127 kB
 * gzipped), so neither is paid for until its tab is shown. Offline mode warms
 * the same two imports with the page (`app/offlineWarmLoad.ts`).
 */
export const BOILERPLATE_PANE_CHUNKS = {
  gitignore: () => import('./GitignorePane').then((module) => module.GitignorePane),
  license: () => import('./LicensePane').then((module) => module.LicensePane),
} satisfies {
  gitignore: () => Promise<ComponentType<GitignorePaneProps>>;
  license: () => Promise<ComponentType<LicensePaneProps>>;
};

/**
 * A fresh lazy pane. React keeps a rejected `lazy()` for good, so a retry
 * builds a new one (`core/guide/GuideButton.tsx` does the same).
 */
function lazyGitignore() {
  return lazy(() =>
    withChunkTimeout(BOILERPLATE_PANE_CHUNKS.gitignore()).then((component) => ({
      default: component,
    })),
  );
}

function lazyLicense() {
  return lazy(() =>
    withChunkTimeout(BOILERPLATE_PANE_CHUNKS.license()).then((component) => ({
      default: component,
    })),
  );
}

/**
 * Boilerplate (PLAN-47): a `.gitignore` combined from GitHub's templates, or a
 * licence filled in as GitHub fills it, on a page of its own reached from
 * Diagon Alley (owner: the in-place panel was too cramped for a template list
 * and a whole licence). The text is a snapshot bundled with the page
 * (`./bifrost boilerplate` refreshes it), so it contacts nothing: it works
 * offline, on a LAN with no internet, and spends none of GitHub's limit.
 *
 * The file and the licence live in the URL (`?file=license&license=apache-2.0`),
 * so either is linkable and survives a reload; a query rather than a sub-path,
 * because the standalone site answers an unknown sub-path with a 404. The
 * picks and the fields live here, above both panes, so switching files
 * keeps them.
 */
export function BoilerplatePage() {
  const [params, setParams] = useSearchParams();
  const pane: Pane = params.get('file') === 'license' ? 'license' : 'gitignore';
  const licenseKey = params.get('license') ?? DEFAULT_LICENSE;

  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const [values, setValues] = useState<LicenseValues>(() => ({ year: currentYear() }));

  const [panes, setPanes] = useState(() => ({
    gitignore: lazyGitignore(),
    license: lazyLicense(),
  }));
  const [failed, setFailed] = useState<Record<Pane, boolean>>({ gitignore: false, license: false });
  const [attempt, setAttempt] = useState(0);

  /** Replaces the entry, so Back leaves the page rather than stepping through tabs. */
  const setParam = (key: 'file' | 'license', value: string | null) => {
    setParams(
      (current) => {
        const next = new URLSearchParams(current);
        if (value === null) next.delete(key);
        else next.set(key, value);
        return next;
      },
      { replace: true },
    );
  };

  const chunkFailed = useCallback(
    (error: Error) => {
      log.warn(`boilerplate: the ${pane} pane could not be loaded: ${error.message}`, {
        module: 'boilerplate',
      });
      setFailed((current) => ({ ...current, [pane]: true }));
    },
    [pane],
  );

  const retry = () => {
    setPanes((current) =>
      pane === 'gitignore'
        ? { ...current, gitignore: lazyGitignore() }
        : { ...current, license: lazyLicense() },
    );
    setFailed((current) => ({ ...current, [pane]: false }));
    setAttempt((count) => count + 1);
  };

  const label = PANES.find((option) => option.id === pane)?.label ?? pane;
  const Gitignore = panes.gitignore;
  const License = panes.license;

  return (
    <>
      <div className="page-head">
        <div>
          <span className="eyebrow eyebrow--violet">
            boilerplate · the files every repository starts with
          </span>
          <h2>Boilerplate</h2>
          <p>
            A <span className="mono">.gitignore</span> combined from GitHub’s templates, or a{' '}
            <span className="mono">LICENSE</span> filled in the way GitHub fills it. Both come
            bundled with this page, so nothing you pick or type leaves your browser.
          </p>
        </div>
      </div>

      <div className="stack boil-wrap">
        <Card className="boil-card">
          <div className="boil-bar">
            <div className="boil-switch" role="group" aria-label="File to make">
              {PANES.map((option) => (
                <Button
                  key={option.id}
                  variant={option.id === pane ? 'primary' : 'ghost'}
                  size="sm"
                  aria-pressed={option.id === pane}
                  onClick={() => setParam('file', option.id === 'gitignore' ? null : option.id)}
                >
                  {option.label}
                </Button>
              ))}
            </div>
          </div>

          {failed[pane] ? (
            <div className="boil-notice">
              <p className="boil-notice__text" role="status">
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
                {pane === 'gitignore' ? (
                  <Gitignore
                    query={query}
                    onQuery={setQuery}
                    selected={selected}
                    onSelected={setSelected}
                  />
                ) : (
                  <License
                    licenseKey={licenseKey}
                    onLicense={(key) => setParam('license', key === DEFAULT_LICENSE ? null : key)}
                    values={values}
                    onValues={setValues}
                  />
                )}
              </Suspense>
            </ChunkBoundary>
          )}
        </Card>
      </div>
    </>
  );
}
