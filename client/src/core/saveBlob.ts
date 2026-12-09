/**
 * Client-side downloads: every feature that hands the person a file it
 * already holds saves it through here. The one mechanism a browser has for
 * that is an object URL on a temporary `<a download>`, and nothing is sent
 * anywhere, so it works the same in the hub and the standalone build.
 *
 * Two entry points for the two things callers hold — bytes (a Brotli result,
 * decoded Base64) and text with a type (an editor's export, a patch, a
 * theme) — and one implementation under both.
 */

/**
 * How long an object URL outlives its click. WebKit (Safari, and every iPhone
 * and iPad browser) reads a blob URL for `<a download>` after the click has
 * returned, and fails the download if the URL is already revoked; FileSaver.js
 * waits the same 40 s. Holding the blob that long costs only memory.
 */
const REVOKE_AFTER_MS = 40_000;

/** Saves bytes the page already holds, under `name`. */
export function saveBlob(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = name;
  // In the document before the click: older Firefox ignores a click on a
  // detached anchor.
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), REVOKE_AFTER_MS);
}

/** Saves text as a file of the given media type, under `name`. */
export function saveText(text: string, name: string, mime: string): void {
  saveBlob(new Blob([text], { type: mime }), name);
}

/**
 * What a file name may not carry: path separators, the characters Windows
 * refuses, C0 and C1 controls with DEL, and the bidi controls that make a name
 * read differently from what it is (`invoice\u202Etxt.js`).
 */
const UNSAFE_IN_NAME =
  // eslint-disable-next-line no-control-regex
  /[/\\:*?"<>|\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

/** `text` without the characters a file name may not carry, and trimmed. */
export function withoutUnsafe(text: string): string {
  return text.replace(UNSAFE_IN_NAME, '').trim();
}

/**
 * A document's title as a file name: unsafe characters are dropped, and so
 * are leading dots, which would hide the file; `fallback` stands in when
 * nothing is left. `extension` carries its dot (`.json`), or is empty.
 * Length needs no cap: a title is at most 80 characters, and an imported
 * one is already some file's name.
 */
export function fileNameFor(title: string, fallback: string, extension: string): string {
  const safe = withoutUnsafe(title).replace(/^[\s.]+/, '');
  return `${safe || fallback}${extension}`;
}
