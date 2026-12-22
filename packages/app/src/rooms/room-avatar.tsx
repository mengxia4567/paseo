import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";

export function RoomAvatar({ label, size = 22 }: { label: string; size?: number }) {
  const initial = label.trim().slice(0, 1).toUpperCase() || "?";
  return (
    <View
      style={[styles.avatar, { width: size, height: size, borderRadius: size / 2, flexShrink: 0 }]}
    >
      <Text style={styles.initial}>{initial}</Text>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  avatar: {
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: theme.colors.surface2,
    borderWidth: 1,
    borderColor: theme.colors.border,
  },
  initial: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
  },
}));
