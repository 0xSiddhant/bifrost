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
 * A document's title as a file name: path separators, characters Windows
 * refuses in a name, and control characters are dropped, and `fallback`
 * stands in when nothing is left. `extension` carries its dot (`.json`).
 */
export function fileNameFor(title: string, fallback: string, extension: string): string {
  // eslint-disable-next-line no-control-regex
  const safe = title.replace(/[/\\:*?"<>|\u0000-\u001f]/g, '').trim();
  return `${safe || fallback}${extension}`;
}
