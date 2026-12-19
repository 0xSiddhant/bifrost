import type { Token, Tokens } from 'marked';

/**
 * GitHub's five callouts ("alerts", PLAN-46) in Bifrost's own renderer:
 *
 * ```md
 * > [!NOTE]
 * > Useful information.
 * ```
 *
 * renders as GitHub's own markup, class names included, so one set of rules
 * describes both this output and GitHub's (the recorded fixtures pin them
 * together, `alerts.test.ts`):
 *
 * ```html
 * <div class="markdown-alert markdown-alert-note"><p class="markdown-alert-title">Note</p><p>Useful information.</p>
 * </div>
 * ```
 *
 * The rule is GitHub's, as its API answered for each case on 2026-12-12
 * (`__fixtures__/github/callouts.md`): a **top-level** blockquote whose first
 * line is exactly `[!TYPE]`, in any case, with only spaces or tabs after it,
 * and with something after that line. Text after the marker on its line, a
 * marker that is not first, an unknown type, a marker with nothing after it,
 * and a callout inside a list or another blockquote all stay plain
 * blockquotes. GitHub's icon is an inline `<svg>`; it is left out here (the
 * sanitizer and the export would have to carry it), and the tone and the
 * title say what it says.
 */

export interface AlertType {
  /** The marker's word, upper case: `NOTE`. */
  marker: string;
  /** The class GitHub gives it: `markdown-alert-note`. */
  className: string;
  /** The title GitHub writes above the body: `Note`. */
  title: string;
}

export const ALERT_TYPES: readonly AlertType[] = [
  { marker: 'NOTE', className: 'markdown-alert-note', title: 'Note' },
  { marker: 'TIP', className: 'markdown-alert-tip', title: 'Tip' },
  { marker: 'IMPORTANT', className: 'markdown-alert-important', title: 'Important' },
  { marker: 'WARNING', className: 'markdown-alert-warning', title: 'Warning' },
  { marker: 'CAUTION', className: 'markdown-alert-caution', title: 'Caution' },
];

/** The marker line: up to three spaces of indent, the marker, then only blanks. */
const MARKER_LINE = /^ {0,3}\[!([a-z]+)\][ \t]*$/i;

/** A blockquote token that is a callout carries its type here. */
export type AlertBlockquote = Tokens.Blockquote & { alert?: AlertType };

/** The type a paragraph's first line names, or null when it is not a marker line. */
export function alertTypeOf(firstLine: string): AlertType | null {
  const match = MARKER_LINE.exec(firstLine);
  if (!match) return null;
  const word = (match[1] ?? '').toUpperCase();
  return ALERT_TYPES.find((type) => type.marker === word) ?? null;
}

/**
 * The paragraph's inline tokens with the marker line taken off, or null when
 * its tokens do not line up with a plain-text marker line (a `[!note]: …`
 * link definition makes the marker a link, for one): then it is no callout.
 *
 * marked gives the marker either a text token of its own (`[!NOTE]`, then a
 * `br` for trailing spaces) or the start of one that runs on past the line
 * (`[!NOTE]\nnote body`), which is split at its first newline.
 */
function stripMarkerLine(tokens: Token[]): Token[] | null {
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index] as Token;
    if (token.type === 'br') return tokens.slice(index + 1);
    if (token.type !== 'text' && token.type !== 'escape') return null;
    const newline = token.raw.indexOf('\n');
    if (newline === -1) continue;
    const text = (token as Tokens.Text).text;
    const rest: Tokens.Text = {
      ...(token as Tokens.Text),
      raw: token.raw.slice(newline + 1),
      text: text.slice(text.indexOf('\n') + 1),
    };
    return rest.raw === '' ? tokens.slice(index + 1) : [rest, ...tokens.slice(index + 1)];
  }
  // The paragraph is the marker line and nothing more.
  return [];
}

/** Has a block token anything to show? A blank `space` token has not. */
const shows = (token: Token) => token.type !== 'space';

/**
 * Turn each top-level callout blockquote into one the renderer draws as a
 * callout: it gets its `alert` type, and its first paragraph loses the marker
 * line (the whole paragraph, when that line was all of it). Only the root
 * list is walked, which is what "top-level" means: a blockquote inside a list
 * item or another blockquote is never reached. Mutates `tokens`; returns it.
 */
export function markAlerts<T extends Token[]>(tokens: T): T {
  for (const token of tokens) {
    if (token.type !== 'blockquote') continue;
    const quote = token as AlertBlockquote;
    const first = quote.tokens[0];
    if (!first || first.type !== 'paragraph') continue;
    const paragraph = first as Tokens.Paragraph;
    const [firstLine = '', ...restLines] = paragraph.text.split('\n');
    const type = alertTypeOf(firstLine);
    if (!type) continue;
    const inline = stripMarkerLine(paragraph.tokens);
    if (inline === null) continue;
    const following = quote.tokens.slice(1);
    // `> [!NOTE]` with nothing after it is a plain quote on GitHub.
    if (inline.length === 0 && !following.some(shows)) continue;
    quote.alert = type;
    quote.tokens =
      inline.length === 0
        ? following
        : [{ ...paragraph, text: restLines.join('\n'), tokens: inline }, ...following];
  }
  return tokens;
}

/** The callout's HTML around its already-rendered body. */
export function renderAlert(type: AlertType, body: string): string {
  return `<div class="markdown-alert ${type.className}"><p class="markdown-alert-title">${type.title}</p>${body}</div>\n`;
}
