/**
 * Image file detection for the renderer.
 *
 * The plugin never reads a file from the daemon machine: a path can only be
 * shown as the text the timeline supplied. This module is limited to deciding
 * which icon a card draws and whether a path names a picture at all.
 */

/** Removes a trailing line or column selector. Keeps spaces and punctuation in names. */
function stripSelector(path: string): string {
  return path.trim().replace(/(?::\d+(?::\d+)?(?:-\d+(?::\d+)?)?|#L\d+(?:-L?\d+)?)$/, "");
}

/** File extensions worth marking as a picture rather than code. */
const IMAGE_EXTENSIONS = new Set([
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
  "avif",
  "bmp",
  "ico",
  "svg",
]);

/** True when this path names a file the chat marks as a picture. */
export function isImagePath(path: string | undefined): boolean {
  if (!path) return false;
  const clean = stripSelector(path);
  const dot = clean.lastIndexOf(".");
  if (dot <= 0) return false;
  return IMAGE_EXTENSIONS.has(clean.slice(dot + 1).toLowerCase());
}
