import { describe, expect, it } from 'vitest';
import {
  formatDiagnostics,
  installClipboardProbe,
  shouldReport,
  type ClipboardCall,
  type ProbeTarget,
} from './diagnostics.js';

/** A stand-in for the page's globals, with clipboard methods that fail the way Chromium's do. */
function fakePage(options: { focused: boolean; activation: boolean; execCommandResult: boolean }) {
  const blocked = Object.assign(new Error('Document is not focused.'), { name: 'NotAllowedError' });
  class Clipboard {
    async writeText(this: Clipboard, text: string): Promise<void> {
      if (!(this instanceof Clipboard)) throw new Error('called with the wrong this');
      if (text === 'ok') return;
      throw blocked;
    }
  }
  class Document {
    execCommand(this: Document, command: string): boolean {
      if (!(this instanceof Document)) throw new Error('called with the wrong this');
      return command === 'copy' ? options.execCommandResult : true;
    }
  }
  const target: ProbeTarget = {
    document: { hasFocus: () => options.focused, visibilityState: 'visible' },
    navigator: { userActivation: { isActive: options.activation } },
    performance: { now: () => 1234.4 },
    Clipboard,
    Document,
  };
  return { target, clipboard: new Clipboard(), document: new Document(), blocked };
}

describe('installClipboardProbe', () => {
  it('records a refused write with the state the browser checks, and still rejects', async () => {
    const page = fakePage({ focused: false, activation: true, execCommandResult: false });
    installClipboardProbe(page.target);

    await expect(page.clipboard.writeText('a record')).rejects.toBe(page.blocked);
    expect(page.document.execCommand('copy')).toBe(false);

    expect(page.target.__e2eClipboard).toEqual<ClipboardCall[]>([
      {
        api: 'clipboard.writeText',
        outcome: 'rejected NotAllowedError: Document is not focused.',
        hasFocus: false,
        userActivation: true,
        visibility: 'visible',
        at: 1234,
      },
      {
        api: 'execCommand',
        outcome: 'copy returned false',
        hasFocus: false,
        userActivation: true,
        visibility: 'visible',
        at: 1234,
      },
    ]);
  });

  it('passes results through unchanged and records only copy and cut commands', async () => {
    const page = fakePage({ focused: true, activation: false, execCommandResult: true });
    installClipboardProbe(page.target);

    await expect(page.clipboard.writeText('ok')).resolves.toBeUndefined();
    expect(page.document.execCommand('bold')).toBe(true);
    expect(page.document.execCommand('copy')).toBe(true);

    expect(page.target.__e2eClipboard?.map((call) => [call.api, call.outcome])).toEqual([
      ['clipboard.writeText', 'ok'],
      ['execCommand', 'copy returned true'],
    ]);
  });

  it('keeps only the most recent writes', async () => {
    const page = fakePage({ focused: true, activation: true, execCommandResult: true });
    installClipboardProbe(page.target);
    for (let i = 0; i < 25; i++) page.document.execCommand('copy');
    expect(page.target.__e2eClipboard).toHaveLength(20);
  });

  it('says so when the browser has no user-activation API', async () => {
    const page = fakePage({ focused: true, activation: true, execCommandResult: true });
    delete page.target.navigator.userActivation;
    installClipboardProbe(page.target);
    page.document.execCommand('copy');
    expect(page.target.__e2eClipboard?.[0]?.userActivation).toBeNull();
  });
});

describe('formatDiagnostics', () => {
  it('lists each page’s visible messages and clipboard writes, then the console', () => {
    const report = formatDiagnostics(
      'runestone jsonl › import → … → pensieve',
      [
        {
          url: 'http://127.0.0.1:4100/runestone',
          messages: [{ role: 'alert', text: 'Copy was blocked by the browser.' }],
          clipboard: [
            {
              api: 'clipboard.writeText',
              outcome: 'rejected NotAllowedError: Document is not focused.',
              hasFocus: false,
              userActivation: true,
              visibility: 'visible',
              at: 5120,
            },
          ],
        },
      ],
      [{ type: 'warning', text: 'something odd', url: 'http://127.0.0.1:4100/runestone' }],
    );
    expect(report.split('\n')).toEqual([
      '── diagnostics: runestone jsonl › import → … → pensieve ──',
      'page 1: http://127.0.0.1:4100/runestone',
      '  visible messages: [alert] Copy was blocked by the browser.',
      '  clipboard writes (oldest first):',
      '    clipboard.writeText → rejected NotAllowedError: Document is not focused. (at 5120 ms; document focused: false; user activation: true; visible)',
      'last 1 console messages (oldest first):',
      '  [warning] something odd  (http://127.0.0.1:4100/runestone)',
    ]);
  });

  it('says none rather than leaving a section out, and names a page it could not read', () => {
    const report = formatDiagnostics(
      't',
      [{ url: 'about:blank', messages: [], clipboard: [], error: 'Error: no answer in 5000 ms' }],
      [],
    );
    expect(report).toContain(
      'page 1: about:blank (could not be read: Error: no answer in 5000 ms)',
    );
    expect(report).toContain('  visible messages: none');
    expect(report).toContain('  clipboard writes: none');
    expect(report).toContain('console messages: none');
    expect(formatDiagnostics('t', [], [])).toContain('no page was open');
  });

  it('cuts a very long message', () => {
    const report = formatDiagnostics('t', [], [{ type: 'log', text: 'x'.repeat(1000), url: '' }]);
    expect(report).toContain(`[log] ${'x'.repeat(300)}…`);
  });
});

describe('shouldReport', () => {
  it('reports a failed assertion or a timeout', () => {
    expect(shouldReport('failed', 'passed', 0)).toBe(true);
    expect(shouldReport('timedOut', 'passed', 0)).toBe(true);
  });

  it('reports a test the guard will fail at teardown, though it reads passed here', () => {
    expect(shouldReport('passed', 'passed', 2)).toBe(true);
  });

  it('stays quiet for a clean pass and a skip', () => {
    expect(shouldReport('passed', 'passed', 0)).toBe(false);
    expect(shouldReport('skipped', 'skipped', 0)).toBe(false);
  });

  it('stays quiet for a test expected to fail, the guard harness included', () => {
    // test.fail whose guard fails it at teardown: reads passed here, as expected.
    expect(shouldReport('passed', 'failed', 1)).toBe(false);
    // test.fail that fails its own assertion.
    expect(shouldReport('failed', 'failed', 0)).toBe(false);
    // test.fail that will pass unexpectedly: Playwright reports that, and there is no page state to show.
    expect(shouldReport('passed', 'failed', 0)).toBe(false);
  });
});
