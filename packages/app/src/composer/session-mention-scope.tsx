import { useEffect, useRef, type ComponentProps, type ReactNode } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import X from "lucide-react-native/icons/x";
import { Button } from "@/components/ui/button";
import { FormTextInput } from "@/components/ui/form-field";
import type { EditingTextInputHandle } from "@/components/ui/text-input";
import { TOUCH_TARGET } from "@/components/ui/control-sizing";
import { useIsCompactFormFactor } from "@/constants/layout";
import type { Theme } from "@/styles/theme";
import type { SessionMentionPanel } from "./session-mention";

export interface SessionMentionScopeBarProps {
  panel: SessionMentionPanel;
  projectTitle: string;
  workspaceTitle: string;
  pendingProjectTitle: string;
  onOpenProjects: () => void;
  onOpenWorkspaces: () => void;
  onBack: () => void;
}

export function SessionMentionToolbar({
  children,
  onClose,
}: {
  children: ReactNode;
  onClose?: () => void;
}) {
  const { t } = useTranslation();
  const compact = useIsCompactFormFactor();
  return (
    <View style={styles.toolbar}>
      <View style={styles.sourcePicker}>{children}</View>
      <Button
        size="sm"
        variant="outline"
        leftIcon={X}
        style={compact ? styles.touchClose : undefined}
        onPress={onClose}
        accessibilityLabel={t("common.actions.close")}
        testID="composer-session-mention-close"
      />
    </View>
  );
}

export function SessionMentionSearch({
  panel,
  query,
  onQueryChange,
  onKeyPress,
}: {
  panel: SessionMentionPanel;
  query: string;
  onQueryChange: (query: string) => void;
  onKeyPress: ComponentProps<typeof FormTextInput>["onKeyPress"];
}) {
  const { t } = useTranslation();
  const inputRef = useRef<EditingTextInputHandle>(null);
  useEffect(() => {
    const input = inputRef.current;
    if (input && input.getText() !== query) input.replaceText(query);
  }, [query]);
  const labels = {
    projects: t("workspace.sessionOrganization.searchMentionProjects"),
    workspaces: t("workspace.sessionOrganization.searchMentionWorkspaces"),
    sessions: t("workspace.sessionOrganization.searchMentionSessions"),
  };
  const label = labels[panel];
  return (
    <FormTextInput
      ref={inputRef}
      key={panel}
      size="sm"
      initialValue={query}
      placeholder={label}
      accessibilityLabel={label}
      testID="composer-session-mention-search"
      autoCapitalize="none"
      autoCorrect={false}
      onChangeText={onQueryChange}
      onKeyPress={onKeyPress}
      frameStyle={styles.search}
    />
  );
}

export function SessionMentionScopeBar({
  panel,
  projectTitle,
  workspaceTitle,
  pendingProjectTitle,
  onOpenProjects,
  onOpenWorkspaces,
  onBack,
}: SessionMentionScopeBarProps) {
  const { t } = useTranslation();
  const compact = useIsCompactFormFactor();
  const buttonStyle = compact ? styles.touchButton : styles.button;
  if (panel === "sessions") {
    return (
      <View style={styles.row}>
        <Button
          size="sm"
          variant="outline"
          numberOfLines={1}
          style={buttonStyle}
          onPress={onOpenProjects}
          testID="composer-session-mention-project"
        >
          {t("workspace.sessionOrganization.projectScope", { name: projectTitle })}
        </Button>
        <Button
          size="sm"
          variant="outline"
          numberOfLines={1}
          style={buttonStyle}
          onPress={onOpenWorkspaces}
          testID="composer-session-mention-workspace"
        >
          {t("workspace.sessionOrganization.workspaceScope", { name: workspaceTitle })}
        </Button>
      </View>
    );
  }

  const heading =
    panel === "projects"
      ? t("workspace.sessionOrganization.chooseProject")
      : pendingProjectTitle || t("workspace.sessionOrganization.chooseProject");
  return (
    <View style={styles.row}>
      <Button
        size="sm"
        variant="outline"
        style={compact ? styles.touchButton : undefined}
        onPress={onBack}
        testID="composer-session-mention-back"
      >
        {t("workspace.sessionOrganization.back")}
      </Button>
      <Text style={styles.heading} numberOfLines={1}>
        {heading}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create((theme: Theme) => ({
  toolbar: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  sourcePicker: { flex: 1, minWidth: 0 },
  touchClose: { minHeight: TOUCH_TARGET, minWidth: TOUCH_TARGET },
  row: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: theme.spacing[2],
    paddingTop: theme.spacing[2],
    paddingHorizontal: theme.spacing[1],
  },
  button: {
    maxWidth: "100%",
    flexShrink: 1,
  },
  touchButton: {
    maxWidth: "100%",
    flexShrink: 1,
    minHeight: TOUCH_TARGET,
  },
  heading: {
    flexShrink: 1,
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.semibold,
  },
  search: {
    marginVertical: theme.spacing[2],
    marginHorizontal: theme.spacing[1],
  },
}));
