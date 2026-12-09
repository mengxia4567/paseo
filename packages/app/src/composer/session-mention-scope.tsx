import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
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
}));
