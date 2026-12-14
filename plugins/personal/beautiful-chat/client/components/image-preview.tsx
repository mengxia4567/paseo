import React, { useEffect, useMemo, useState } from "react";
import { View, Text, Pressable, Image, StyleSheet } from "react-native";
import { Glyph } from "./glyph";
import { radius } from "./theme-tokens";
import type { ExtendedThemeTokens } from "./theme-tokens";
import { unselectable } from "./selection";

interface ImagePreviewProps {
  /** The label the reply or tool call gave: alt text, file name or URL. */
  path: string;
  /**
   * An inline `data:` or `blob:` URI carried by the timeline, or null when the
   * timeline supplied no bytes. The renderer never asks the daemon to read a
   * file, and never fetches a remote URL on its own.
   */
  uri: string | null;
  tokens: ExtendedThemeTokens;
  /** Shown when `uri` is null, explaining why there is no picture. */
  note?: string;
  /** A user-initiated external open for an http(s) label. */
  onOpen?: () => void;
}

/** The tallest a thumbnail grows. Past this the image scales down to fit. */
const MAX_HEIGHT = 280;

interface ImageSize {
  width: number;
  height: number;
}

/**
 * A picture the timeline itself supplied as inline bytes, drawn as the image.
 *
 * A file path alone carries no bytes: reading it would need a daemon-side file
 * RPC, so the card shows the path and says the preview is unavailable. Remote
 * URLs are not fetched by the renderer either; the label can hand the URL to
 * the host's external opener on a press.
 */
export function ImagePreview({ path, uri, tokens, note, onOpen }: ImagePreviewProps) {
  const [shown, setShown] = useState(true);
  const [size, setSize] = useState<ImageSize | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setSize(null);
    setFailed(false);
    if (uri === null) return;
    let cancelled = false;
    Image.getSize(
      uri,
      (width, height) => {
        if (!cancelled) setSize({ width, height });
      },
      () => {
        if (!cancelled) setFailed(true);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [uri]);

  const styles = useMemo(
    () =>
      StyleSheet.create({
        container: {
          borderRadius: radius.block,
          borderWidth: 1,
          borderColor: tokens.borderSubtle,
          backgroundColor: tokens.surfaceCode,
          overflow: "hidden",
        },
        header: {
          flexDirection: "row",
          alignItems: "center",
          gap: 8,
          paddingHorizontal: 10,
          paddingVertical: 7,
          backgroundColor: tokens.surface2,
        },
        path: {
          fontFamily: tokens.fontMono,
          fontSize: tokens.codeFontSize,
          color: tokens.accent,
          textDecorationLine: "underline",
          flexShrink: 1,
          minWidth: 0,
        },
        plainPath: {
          fontFamily: tokens.fontMono,
          fontSize: tokens.codeFontSize,
          color: tokens.foregroundMuted,
          flexShrink: 1,
          minWidth: 0,
        },
        chips: { flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 0 },
        chip: {
          fontFamily: tokens.fontUi,
          fontSize: tokens.fs(10),
          color: tokens.foregroundSubtle,
          backgroundColor: tokens.surface1,
          paddingHorizontal: 6,
          paddingVertical: 1,
          borderRadius: radius.chip,
          ...unselectable,
        },
        eye: {
          flexDirection: "row",
          alignItems: "center",
          gap: 4,
          paddingHorizontal: 6,
          paddingVertical: 3,
          borderRadius: radius.block,
          backgroundColor: tokens.surface1,
        },
        eyeLabel: {
          fontFamily: tokens.fontUi,
          fontSize: tokens.fs(10),
          fontWeight: "500",
          color: tokens.foregroundMuted,
          ...unselectable,
        },
        spacer: { flex: 1, minWidth: 8 },
        // The checker tint is a flat wash rather than a pattern: a transparent
        // PNG needs something behind it, and a repeating background is not a
        // React Native style.
        canvas: {
          padding: 10,
          alignItems: "center",
          justifyContent: "center",
          backgroundColor: tokens.surface0,
        },
        image: { width: "100%", height: MAX_HEIGHT },
        message: {
          fontFamily: tokens.fontUi,
          fontSize: tokens.fs(11.5),
          color: tokens.foregroundMuted,
          padding: 10,
        },
      }),
    [tokens],
  );

  const chips: string[] = [];
  if (size) chips.push(`${size.width} × ${size.height}`);

  // Size from the image's own pixels: a box sized by width alone letterboxes a
  // tall image inside empty sides, and a fixed height blows a 32 px icon up to
  // eight times its size. Height leads, width follows the ratio, and the
  // container clamps anything too wide.
  const ratio = size ? size.width / size.height : null;
  const frame =
    ratio !== null && size
      ? {
          height: Math.min(MAX_HEIGHT, size.height),
          aspectRatio: ratio,
          maxWidth: "100%" as const,
        }
      : styles.image;

  return (
    <View style={styles.container}>
      <View style={styles.header}>
        <Glyph name="Image" size={13} color={tokens.foregroundMuted} />
        {onOpen ? (
          <Pressable accessibilityRole="link" accessibilityLabel={`Open ${path}`} onPress={onOpen}>
            <Text style={styles.path} numberOfLines={1}>
              {path}
            </Text>
          </Pressable>
        ) : (
          <Text selectable style={styles.plainPath} numberOfLines={1}>
            {path}
          </Text>
        )}
        <View style={styles.spacer} />
        <View style={styles.chips}>
          {chips.map((chip) => (
            <Text key={chip} style={styles.chip}>
              {chip}
            </Text>
          ))}
        </View>
        {uri !== null && !failed ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={shown ? "Hide the image" : "Show the image"}
            onPress={() => setShown((previous) => !previous)}
            style={styles.eye}
          >
            <Glyph name={shown ? "Eye" : "EyeOff"} size={12} color={tokens.foregroundMuted} />
            <Text style={styles.eyeLabel}>{shown ? "Hide" : "Show"}</Text>
          </Pressable>
        ) : null}
      </View>

      {uri === null ? (
        <Text style={styles.message}>{note ?? "The timeline supplied no image bytes."}</Text>
      ) : failed ? (
        <Text style={styles.message}>The inline image could not be decoded.</Text>
      ) : shown ? (
        <View style={styles.canvas}>
          <Image source={{ uri }} style={frame} resizeMode="contain" accessibilityLabel={path} />
        </View>
      ) : null}
    </View>
  );
}
