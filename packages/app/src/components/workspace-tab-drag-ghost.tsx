import { useMemo } from "react";
import { Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import Layers from "lucide-react-native/icons/layers";
import {
  WorkspaceTabIcon,
  WorkspaceTabPresentationResolver,
} from "@/screens/workspace/workspace-tab-presentation";
import type { WorkspaceTabDescriptor } from "@/screens/workspace/workspace-tabs-types";
import type { WorkspaceRef } from "@/workspace/ref";
import type { WorkspaceTab } from "@/workspace-tabs/model";
import { useSessionOrganization } from "@/workspace-tabs/use-session-organization";
import type { Theme } from "@/styles/theme";

const ThemedGroupIcon = withUnistyles(Layers);
const mutedColorMapping = (theme: Theme) => ({ color: theme.colors.foregroundMuted });

/** The chip that follows the pointer while a tab is dragged. */
export function WorkspaceTabDragGhost({
  tabId,
  uiTabs,
  workspace,
}: {
  tabId: string;
  uiTabs: WorkspaceTab[];
  workspace: WorkspaceRef;
}) {
  const organization = useSessionOrganization(workspace.serverId, workspace.workspaceId);
  const group = organization.state.groups.find((candidate) => candidate.id === tabId);
  const tab = uiTabs.find((t) => t.tabId === tabId);
  const descriptor = useMemo<WorkspaceTabDescriptor | null>(
    () =>
      tab
        ? {
            key: tab.tabId,
            tabId: tab.tabId,
            kind: tab.target.kind,
            target: tab.target,
          }
        : null,
    [tab],
  );
  if (group) {
    return (
      <View testID="workspace-tab-group-drag-ghost" style={styles.chip}>
        <ThemedGroupIcon size={14} uniProps={mutedColorMapping} />
        <Text numberOfLines={1} style={styles.label}>
          {group.name}
        </Text>
        <Text style={styles.count}>{group.members.length}</Text>
      </View>
    );
  }
  if (!descriptor) {
    return null;
  }
  return <GhostChip tab={descriptor} workspace={workspace} />;
}

function GhostChip({ tab, workspace }: { tab: WorkspaceTabDescriptor; workspace: WorkspaceRef }) {
  const { t } = useTranslation();
  return (
    <WorkspaceTabPresentationResolver tab={tab} workspace={workspace}>
      {(presentation) => {
        const label =
          presentation.titleState === "loading" ? t("common.states.loading") : presentation.label;

        return (
          <View testID="workspace-tab-drag-ghost" style={styles.chip}>
            <WorkspaceTabIcon presentation={presentation} active size={14} backdrop="surface1" />
            <Text numberOfLines={1} style={styles.label}>
              {label}
            </Text>
          </View>
        );
      }}
    </WorkspaceTabPresentationResolver>
  );
}

const styles = StyleSheet.create((theme) => ({
  chip: {
    backgroundColor: theme.colors.surface1,
    borderColor: theme.colors.borderAccent,
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[1],
    borderRadius: theme.borderRadius.md,
    borderWidth: 1,
    maxWidth: 200,
  },
  label: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    flexShrink: 1,
  },
  count: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    flexShrink: 0,
  },
}));
