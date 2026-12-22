import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { deriveIdentityColorName, identityColor } from "@/styles/identity-colors";

export function RoomAvatar({
  label,
  seed,
  size = 22,
}: {
  label: string;
  seed?: string;
  size?: number;
}) {
  const initial = label.trim().slice(0, 1).toUpperCase() || "?";
  const color = deriveIdentityColorName(seed ?? label);
  return (
    <View
      style={[
        styles.avatar,
        {
          width: size,
          height: size,
          borderRadius: size / 2,
          backgroundColor: identityColor(color),
        },
      ]}
    >
      <Text
        style={[
          styles.initial,
          {
            fontSize: Math.max(9, Math.round(size * 0.42)),
          },
        ]}
      >
        {initial}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  avatar: {
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  initial: {
    color: "#ffffff",
    fontWeight: theme.fontWeight.semibold,
  },
}));
