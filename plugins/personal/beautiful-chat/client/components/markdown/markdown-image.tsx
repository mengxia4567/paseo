import React from "react";
import { isImagePath } from "../../image-path";
import { ImagePreview } from "../image-preview";
import { openLink } from "../open-link";
import type { ExtendedThemeTokens } from "../theme-tokens";

interface MarkdownImageProps {
  src: string;
  alt: string;
  tokens: ExtendedThemeTokens;
  /** The agent's working directory, for a relative path. */
  cwd: string | null;
}

/** Where the bytes of a markdown image come from. */
type ImageSource =
  /** Inline bytes the timeline already carries: a `data:` or `blob:` URI. */
  | { kind: "inline"; uri: string }
  /** A remote URL. The renderer never fetches it; a press hands it to the host. */
  | { kind: "remote"; uri: string }
  /** A path on the daemon machine. The renderer cannot read it. */
  | { kind: "file"; path: string }
  | { kind: "none" };

const FILE_SCHEME = /^file:\/\//i;
const WINDOWS_DRIVE = /^\/[A-Za-z]:[\\/]/;

/**
 * Sorts a markdown image target into something drawable.
 *
 * Only an inline `data:` or `blob:` payload is drawn by the renderer: those
 * bytes belong to the timeline item itself. A `file://` path or a bare image
 * path would need a daemon-side file read, so it stays text. An http(s) URL is
 * not fetched by the renderer either; the card offers it to the host's
 * external opener instead.
 */
export function resolveImageSource(src: string): ImageSource {
  const trimmed = src.trim();
  if (trimmed === "") return { kind: "none" };

  if (/^data:image\//i.test(trimmed) || /^blob:/i.test(trimmed)) {
    return { kind: "inline", uri: trimmed };
  }

  if (/^https?:\/\//i.test(trimmed)) {
    return { kind: "remote", uri: trimmed };
  }

  if (FILE_SCHEME.test(trimmed)) {
    let path = trimmed.replace(FILE_SCHEME, "");
    try {
      path = decodeURIComponent(path);
    } catch {
      // A stray `%` that is not an escape: keep the raw path as a label.
    }
    // `file:///C:/x` carries a leading slash that is not part of the path.
    if (WINDOWS_DRIVE.test(path)) path = path.slice(1);
    return path === "" ? { kind: "none" } : { kind: "file", path };
  }

  if (isImagePath(trimmed)) return { kind: "file", path: trimmed };
  return { kind: "none" };
}

/** The last path segment, for the card header of a hashed temp file. */
function baseName(path: string): string {
  return path.split(/[/\\]/).pop() || path;
}

/**
 * A markdown image, drawn only when the timeline carried the bytes inline.
 *
 * Providers often surface pictures as `![Image](file:///path)`, but a plugin
 * renderer has no file access and this one deliberately avoids a daemon file
 * RPC. Such a target keeps its path as a label rather than turning into a
 * broken image. Inline `data:`/`blob:` payloads still render as pictures.
 */
export function MarkdownImage({ src, alt, tokens }: MarkdownImageProps) {
  const source = resolveImageSource(src);

  if (source.kind === "none") {
    // Nothing drawable: the alt text is what a reader gets, as in plain markdown.
    return (
      <ImagePreview
        path={alt || src}
        uri={null}
        tokens={tokens}
        note="No inline image was supplied."
      />
    );
  }

  // The daemon names a materialized image by its content hash, which tells a
  // reader nothing; the alt text is the better label when the model gave one.
  const generic = alt === "" || alt.toLowerCase() === "image";

  if (source.kind === "inline") {
    return <ImagePreview path={generic ? "Image" : alt} uri={source.uri} tokens={tokens} />;
  }

  if (source.kind === "remote") {
    return (
      <ImagePreview
        path={alt || source.uri}
        uri={null}
        tokens={tokens}
        note="Remote images are not loaded in the thread. Open the link to view it."
        onOpen={() => openLink(source.uri)}
      />
    );
  }

  return (
    <ImagePreview
      path={generic ? baseName(source.path) : alt}
      uri={null}
      tokens={tokens}
      note="The renderer does not read files from the host. Open the path in the workspace to view it."
    />
  );
}
