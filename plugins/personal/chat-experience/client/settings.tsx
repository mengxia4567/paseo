import { defineSettings } from "@getpaseo/plugin";
import { useCallback } from "react";
import type { SettingsState } from "@getpaseo/plugin/client";
import {
  SettingsAction,
  SettingsCard,
  SettingsSection,
  SettingsSwitch,
} from "@getpaseo/plugin/client/ui";
import { Text } from "react-native";
import { z } from "zod";

export const preferences = defineSettings({
  id: "display",
  scope: "device",
  version: 1,
  schema: z.object({
    cards: z.boolean().default(true),
  }),
});

export function DisplaySettings({
  settings,
  fallback,
}: {
  settings: SettingsState<typeof preferences.schema>;
  /** The older device-wide preference, shown only until this host has its own value. */
  fallback?: SettingsState<typeof preferences.schema>;
}) {
  const changeCards = useCallback(
    (cards: boolean) => {
      if (settings.status === "ready") void settings.save({ cards }, settings.revision);
    },
    [settings],
  );
  const reset = useCallback(() => void settings.reset(), [settings]);
  const reload = useCallback(() => void settings.reload(), [settings]);
  if (settings.status === "loading")
    return (
      <SettingsSection title="正在读取设置…">
        <Text />
      </SettingsSection>
    );
  if (settings.status !== "ready") {
    return (
      <SettingsSection title="设置不可用">
        <SettingsCard>
          <SettingsAction label="重新读取设置" actionLabel="重试" onPress={reload} />
          {settings.status === "invalid" ? (
            <SettingsAction label="显示设置" actionLabel="恢复默认" onPress={reset} />
          ) : null}
        </SettingsCard>
      </SettingsSection>
    );
  }
  const inheritedValues =
    settings.revision === "missing" &&
    fallback?.status === "ready" &&
    fallback.revision !== "missing"
      ? fallback.values
      : null;
  const values = inheritedValues ?? settings.values;
  const { saving, saveError } = settings;
  return (
    <SettingsSection title="会话外观布局">
      <SettingsCard>
        <SettingsSwitch
          label="会话外观布局"
          hint="按轮次折叠已完成的过程，使用新版气泡与活动卡片。关闭后回到原生聊天显示。"
          value={values.cards}
          disabled={saving}
          onValueChange={changeCards}
        />
        <SettingsAction
          label="外观布局"
          error={saveError}
          actionLabel="恢复默认"
          disabled={saving}
          onPress={reset}
        />
      </SettingsCard>
    </SettingsSection>
  );
}
