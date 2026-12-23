import { useMemo } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { Button } from "@/components/ui/button";

export interface ArchivedWorkspaceDeleteNoticeAction {
  label: string;
  onPress: () => void;
  testID?: string;
}

export interface ArchivedWorkspaceDeleteNotice {
  message: string;
  variant: "error" | "warning";
  actions?: readonly ArchivedWorkspaceDeleteNoticeAction[];
  testID?: string;
}

export function ArchivedWorkspaceDeleteNoticeToast({
  notice,
}: {
  notice: ArchivedWorkspaceDeleteNotice;
}) {
  const actions = useMemo(
    () =>
      (notice.actions ?? []).map((action, index) => (
        <Button
          key={action.testID ?? `${index}:${action.label}`}
          size="sm"
          variant={index === 0 ? "default" : "secondary"}
          onPress={action.onPress}
          testID={action.testID}
        >
          {action.label}
        </Button>
      )),
    [notice.actions],
  );
  return (
    <View style={styles.row} testID={notice.testID}>
      <Text style={styles.message}>{notice.message}</Text>
      {actions.length > 0 ? <View style={styles.actions}>{actions}</View> : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  row: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: theme.spacing[3],
  },
  message: {
    flexShrink: 1,
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
  },
  actions: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: theme.spacing[2],
  },
}));
