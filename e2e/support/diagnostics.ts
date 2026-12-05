import type { BrowserContext, ConsoleMessage } from '@playwright/test';

/**
 * What a failing journey prints into the CI log.
 *
 * CI uploads a Playwright report for a failing shard, but it can only be read
 * by downloading it, and a failure that never reproduces locally (the JSONL
 * journey's "Line 2 copied" toast, 2026-12) left nothing in the log but the
 * assertion. So every guarded context also keeps:
 *
 * - the browser console, the last few lines of every type (the guard only
 *   records errors, and only to fail on them);
 * - a record of each clipboard write, through a pass-through probe on
 *   `Clipboard.prototype.writeText` and `Document.prototype.execCommand`: how it
 *   ended, and whether the document had focus and user activation at the time,
 *   which are the two things Chromium checks before it allows one.
 *
 * On a failure, fixtures.ts prints those with the visible status and alert
 * messages of every open page.
 */

/** One clipboard write the page attempted, as the probe saw it. */
export interface ClipboardCall {
  api: 'clipboard.writeText' | 'execCommand';
  /** `ok`, `pending`, `rejected <name>: <message>`, or `copy returned <bool>`. */
  outcome: string;
  hasFocus: boolean;
  /** `navigator.userActivation.isActive`; null where the browser has no such API. */
  userActivation: boolean | null;
  visibility: string;
  /** Milliseconds since the page started (`performance.now()`). */
  at: number;
}

export interface PageDiagnostics {
  url: string;
  messages: { role: string; text: string }[];
  clipboard: ClipboardCall[];
  /** Set when the page could not be read (closed, busy, navigating). */
  error?: string;
}

export interface ConsoleLine {
  type: string;
  text: string;
  url: string;
}

/** The globals the probe touches; a page's window, or a stand-in in a unit test. */
export interface ProbeTarget {
  __e2eClipboard?: ClipboardCall[];
  document: { hasFocus(): boolean; visibilityState: string };
  navigator: { userActivation?: { isActive: boolean } };
  performance: { now(): number };
  Clipboard?: { prototype: { writeText?: (text: string) => Promise<void> } };
  Document?: { prototype: { execCommand?: (command: string, ...rest: unknown[]) => boolean } };
}

const CONSOLE_KEPT = 30;

/**
 * Wraps the page's two ways of writing to the clipboard so each attempt is
 * recorded on `window.__e2eClipboard`, then passes the call through unchanged:
 * same arguments, same `this`, same result or rejection. The state is read
 * synchronously, before any await, which is when the browser checks it.
 *
 * Runs in the page as an init script (`addInitScript` serializes it), so it
 * may use nothing from this module's scope.
 */
export function installClipboardProbe(target?: ProbeTarget): void {
  const win = target ?? (globalThis as unknown as ProbeTarget);
  const calls: ClipboardCall[] = [];
  win.__e2eClipboard = calls;
  const note = (api: ClipboardCall['api'], outcome: string): ClipboardCall => {
    const call: ClipboardCall = {
      api,
      outcome,
      hasFocus: win.document.hasFocus(),
      userActivation: win.navigator.userActivation?.isActive ?? null,
      visibility: win.document.visibilityState,
      at: Math.round(win.performance.now()),
    };
    calls.push(call);
    // A literal, not a constant: this runs in the page and sees nothing of this module.
    if (calls.length > 20) calls.shift();
    return call;
  };

  const clipboard = win.Clipboard?.prototype;
  const writeText = clipboard?.writeText;
  if (clipboard && writeText) {
    clipboard.writeText = function (this: unknown, text: string): Promise<void> {
      const call = note('clipboard.writeText', 'pending');
      return writeText.call(this, text).then(
        () => {
          call.outcome = 'ok';
        },
        (error: unknown) => {
          call.outcome = `rejected ${error instanceof Error ? `${error.name}: ${error.message}` : String(error)}`;
          throw error;
        },
      );
    };
  }

  const doc = win.Document?.prototype;
  const execCommand = doc?.execCommand;
  if (doc && execCommand) {
    doc.execCommand = function (this: unknown, command: string, ...rest: unknown[]): boolean {
      const result = execCommand.call(this, command, ...rest);
      if (command === 'copy' || command === 'cut')
        note('execCommand', `${command} returned ${String(result)}`);
      return result;
    };
  }
}

type TestStatus = 'passed' | 'failed' | 'timedOut' | 'skipped' | 'interrupted';

/**
 * Whether a test's diagnostics should be printed, decided in `afterEach`,
 * while its pages are still open. The guard (guard-fixture.ts) fails a test
 * only at fixture teardown, after this hook, so a test whose assertions passed
 * but whose guard holds a violation reads `passed` here and fails anyway: it is
 * reported. A test expected to fail (`test.fail`, the guard's own harness
 * tests) still reads `passed` here, and the guard failing it is what it expects:
 * it is not. Violations held back as navigation cancels are settled only at
 * teardown, so a failure from those alone is not seen here.
 */
export function shouldReport(
  status: TestStatus | undefined,
  expectedStatus: TestStatus,
  pendingViolations: number,
): boolean {
  const outcome = status === 'passed' && pendingViolations > 0 ? 'failed' : status;
  return outcome !== expectedStatus && outcome !== 'passed' && outcome !== 'skipped';
}

/** What one test keeps: the contexts it guarded and their recent console lines. */
export class DiagnosticsLog {
  readonly contexts: BrowserContext[] = [];
  readonly console: ConsoleLine[] = [];
}

export async function attachDiagnostics(
  context: BrowserContext,
  log: DiagnosticsLog,
): Promise<void> {
  log.contexts.push(context);
  await context.addInitScript(installClipboardProbe);
  context.on('console', (message: ConsoleMessage) => {
    log.console.push({
      type: message.type(),
      text: message.text(),
      url: message.page()?.url() ?? '',
    });
    if (log.console.length > CONSOLE_KEPT) log.console.shift();
  });
}

const READ_TIMEOUT_MS = 5_000;

/** The visible status/alert messages and the clipboard record of every open page. */
export async function collectDiagnostics(log: DiagnosticsLog): Promise<PageDiagnostics[]> {
  const pages = log.contexts
    .flatMap((context) => context.pages())
    .filter((page) => !page.isClosed());
  return Promise.all(
    pages.map(async (page): Promise<PageDiagnostics> => {
      const read = page.evaluate(() => {
        const shown = (element: Element) => {
          const box = element.getBoundingClientRect();
          return box.width > 0 || box.height > 0;
        };
        const messages = [...document.querySelectorAll('[role="status"], [role="alert"]')]
          .filter(shown)
          .map((element) => ({
            role: element.getAttribute('role') ?? '',
            text: (element.textContent ?? '').replace(/\s+/g, ' ').trim(),
          }))
          .filter((message) => message.text !== '');
        const clipboard = (globalThis as { __e2eClipboard?: unknown[] }).__e2eClipboard ?? [];
        return { url: location.href, messages, clipboard };
      });
      const timeout = new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error(`no answer in ${READ_TIMEOUT_MS} ms`)), READ_TIMEOUT_MS),
      );
      try {
        const result = await Promise.race([read, timeout]);
        return { ...result, clipboard: result.clipboard as ClipboardCall[] };
      } catch (error) {
        return { url: page.url(), messages: [], clipboard: [], error: String(error) };
      }
    }),
  );
}

const clip = (text: string, max = 300): string =>
  text.length > max ? `${text.slice(0, max)}…` : text;

/** The block printed into the log for a failing test. */
export function formatDiagnostics(
  title: string,
  pages: PageDiagnostics[],
  consoleLines: ConsoleLine[],
): string {
  const lines = [`── diagnostics: ${title} ──`];
  if (pages.length === 0) lines.push('no page was open');
  pages.forEach((page, index) => {
    lines.push(
      `page ${index + 1}: ${page.url}${page.error ? ` (could not be read: ${page.error})` : ''}`,
    );
    lines.push(
      page.messages.length > 0
        ? `  visible messages: ${page.messages.map((message) => `[${message.role}] ${clip(message.text)}`).join(' | ')}`
        : '  visible messages: none',
    );
    if (page.clipboard.length === 0) {
      lines.push('  clipboard writes: none');
    } else {
      lines.push('  clipboard writes (oldest first):');
      for (const call of page.clipboard) {
        lines.push(
          `    ${call.api} → ${call.outcome} (at ${call.at} ms; document focused: ${call.hasFocus}; ` +
            `user activation: ${call.userActivation ?? 'unknown'}; ${call.visibility})`,
        );
      }
    }
  });
  lines.push(
    consoleLines.length > 0
      ? `last ${consoleLines.length} console messages (oldest first):`
      : 'console messages: none',
  );
  for (const line of consoleLines) {
    lines.push(`  [${line.type}] ${clip(line.text)}${line.url ? `  (${line.url})` : ''}`);
  }
  return lines.join('\n');
}
