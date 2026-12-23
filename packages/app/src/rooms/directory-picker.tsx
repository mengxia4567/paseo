import { Fragment, useCallback, useMemo, useState, type ReactNode } from "react";
import { Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet } from "react-native-unistyles";
import { PressHighlight } from "@/components/ui/press-highlight";
import { TreeChevron } from "@/components/tree-primitives";
import { isWeb } from "@/constants/platform";
import { groupDirectoryByProject, type RoomDirectoryAgent } from "./directory";

interface DirectoryGroup {
  project: string;
  workspace: string;
  agents: RoomDirectoryAgent[];
}

function directoryGroupKey(group: Pick<DirectoryGroup, "project" | "workspace">): string {
  return `${group.project}\u0000${group.workspace}`;
}

export function DirectoryPicker({
  agents,
  searchActive,
  renderAgent,
  testIDPrefix,
}: {
  agents: readonly RoomDirectoryAgent[];
  searchActive: boolean;
  renderAgent: (agent: RoomDirectoryAgent) => ReactNode;
  testIDPrefix: string;
}) {
  const groups = useMemo(() => groupDirectoryByProject(agents), [agents]);
  const groupsKey = groups.map(directoryGroupKey).join("\u0001");
  const stateKey = `${searchActive ? "search" : "browse"}\u0000${groupsKey}`;
  const [expansion, setExpansion] = useState<{
    key: string;
    overrides: Record<string, boolean>;
  }>(() => ({ key: stateKey, overrides: {} }));
  if (expansion.key !== stateKey) {
    setExpansion({ key: stateKey, overrides: {} });
  }
  const overrides = expansion.key === stateKey ? expansion.overrides : {};
  const defaultExpanded = groups.length <= 1 || searchActive;

  const setGroupExpanded = useCallback(
    (key: string, expanded: boolean) => {
      setExpansion((current) => ({
        key: stateKey,
        overrides: {
          ...(current.key === stateKey ? current.overrides : {}),
          [key]: expanded,
        },
      }));
    },
    [stateKey],
  );

  return (
    <View testID={`${testIDPrefix}-list`}>
      {groups.map((group, index) => {
        const key = directoryGroupKey(group);
        const expanded = overrides[key] ?? defaultExpanded;
        return (
          <View key={key}>
            <DirectoryGroupHeader
              group={group}
              groupKey={key}
              expanded={expanded}
              onSetExpanded={setGroupExpanded}
              testID={`${testIDPrefix}-${index}`}
            />
            {expanded
              ? group.agents.map((agent) => (
                  <Fragment key={agent.agentId}>{renderAgent(agent)}</Fragment>
                ))
              : null}
          </View>
        );
      })}
    </View>
  );
}

function DirectoryGroupHeader({
  group,
  groupKey,
  expanded,
  onSetExpanded,
  testID,
}: {
  group: DirectoryGroup;
  groupKey: string;
  expanded: boolean;
  onSetExpanded: (key: string, expanded: boolean) => void;
  testID: string;
}) {
  const { t } = useTranslation();
  const handlePress = useCallback(
    () => onSetExpanded(groupKey, !expanded),
    [expanded, groupKey, onSetExpanded],
  );
  const accessibilityState = useMemo(() => ({ expanded }), [expanded]);
  // React Native Web does not map accessibilityState.expanded to aria-expanded.
  const webExpandedProps = useMemo(
    () => (isWeb ? ({ "aria-expanded": expanded } as const) : null),
    [expanded],
  );
  return (
    <PressHighlight
      {...webExpandedProps}
      accessibilityRole="button"
      accessibilityLabel={t("rooms.directoryGroupLabel", {
        project: group.project,
        workspace: group.workspace,
        count: group.agents.length,
      })}
      accessibilityState={accessibilityState}
      onPress={handlePress}
      highlightStyle={styles.groupHeaderHighlight}
      style={styles.groupHeader}
      testID={testID}
    >
      <TreeChevron expanded={expanded} />
      <Text style={styles.groupTitle} numberOfLines={1}>
        {group.project} / {group.workspace}
      </Text>
      <Text style={styles.groupCount}>{group.agents.length}</Text>
    </PressHighlight>
  );
}

const styles = StyleSheet.create((theme) => ({
  groupHeader: {
    minHeight: 44,
    marginTop: theme.spacing[2],
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1.5],
    paddingHorizontal: theme.spacing[1],
    borderRadius: theme.borderRadius.base,
  },
  groupHeaderHighlight: {
    backgroundColor: theme.colors.interactionHighlight,
  },
  groupTitle: {
    flex: 1,
    minWidth: 0,
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
  },
  groupCount: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
}));
