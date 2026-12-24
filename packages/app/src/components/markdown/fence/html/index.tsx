import { useContext } from "react";
import { Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { HighlightedCodeBlock } from "@/components/highlighted-code-block";
import type { Theme } from "@/styles/theme";
import { MarkdownStreamingContext } from "../../streaming-context";
import { HtmlFenceHost } from "./host";

const MAX_HTML_PREVIEW_CHARS = 200_000;
const ThemedCodeBlock = withUnistyles(HighlightedCodeBlock);
const codeStyle = (theme: Theme) => ({
  inheritedStyles: {
    color: theme.colors.foreground,
    fontFamily: theme.fontFamily.mono,
    fontSize: theme.fontSize.code,
  },
  textStyle: { backgroundColor: theme.colors.surface2, padding: 12, borderRadius: 8 },
});

export function HtmlFence({ html }: { html: string }) {
  const { t } = useTranslation();
  const streaming = useContext(MarkdownStreamingContext);
  if (html.length > MAX_HTML_PREVIEW_CHARS) {
    return (
      <View testID="markdown-html-preview-too-large">
        <Text style={styles.notice}>{t("agentStream.workflow.htmlTooLarge")}</Text>
        <ThemedCodeBlock code={html} language="html" uniProps={codeStyle} />
      </View>
    );
  }
  if (streaming) {
    return <ThemedCodeBlock code={html} language="html" uniProps={codeStyle} />;
  }
  return <HtmlFenceHost html={html} />;
}

const styles = StyleSheet.create((theme) => ({
  notice: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    marginBottom: theme.spacing[2],
  },
}));
