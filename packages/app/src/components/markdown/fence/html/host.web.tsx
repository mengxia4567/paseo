import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { FileHtmlPreview } from "@/file-panels/html-preview";

export function HtmlFenceHost({ html }: { html: string }) {
  return (
    <View style={styles.frame} testID="markdown-html-preview">
      <FileHtmlPreview html={html} testID="markdown-html-preview-frame" />
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  frame: {
    height: 360,
    overflow: "hidden",
    borderRadius: theme.borderRadius.lg,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface0,
  },
}));
