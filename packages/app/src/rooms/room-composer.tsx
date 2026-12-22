import { useCallback, useMemo, useRef, useState } from "react";
import { Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet } from "react-native-unistyles";
import type { RoomMember } from "@getpaseo/protocol/rooms/types";
import { Button } from "@/components/ui/button";
import { FormTextInput } from "@/components/ui/form-field";
import { PressHighlight } from "@/components/ui/press-highlight";
import type { EditingTextInputHandle } from "@/components/ui/text-input";
import { findMentionQuery, insertMention } from "./mention";
import type { RoomDirectoryAgent } from "./directory";
import { directoryAgentById } from "./directory";

interface MentionOption {
  handle: string;
  title: string;
}

export function RoomComposer({
  members,
  directory,
  paused,
  disabled,
  onSend,
}: {
  members: RoomMember[];
  directory: RoomDirectoryAgent[];
  paused: boolean;
  disabled?: boolean;
  onSend: (text: string) => Promise<void> | void;
}) {
  const { t } = useTranslation();
  const inputRef = useRef<EditingTextInputHandle | null>(null);
  const [draft, setDraft] = useState("");
  const [cursor, setCursor] = useState(0);
  const [mentionIndex, setMentionIndex] = useState(0);
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const mention = findMentionQuery(draft, cursor);
  const options = useMemo(
    () => mentionOptions(members, directory, mention?.query ?? "", t("rooms.mentionAll")),
    [directory, members, mention?.query, t],
  );
  const mentionOpen = mention !== null;

  const send = useCallback(async () => {
    const text = draft.trim();
    if (!text || sending || disabled) return;
    setSending(true);
    setSendError(null);
    try {
      await onSend(text);
      setDraft("");
      setCursor(0);
      inputRef.current?.reset();
    } catch (error) {
      setSendError(error instanceof Error ? error.message : String(error));
    } finally {
      setSending(false);
    }
  }, [disabled, draft, onSend, sending]);

  const applyMention = useCallback(
    (handle: string) => {
      const next = insertMention(draft, cursor, handle);
      setDraft(next.text);
      setCursor(next.cursor);
      setMentionIndex(0);
      inputRef.current?.replaceText(next.text, { start: next.cursor, end: next.cursor });
    },
    [cursor, draft],
  );

  const handleChangeText = useCallback((value: string) => {
    setDraft(value);
    setCursor(value.length);
    setMentionIndex(0);
    setSendError(null);
  }, []);

  const handleSelectionChange = useCallback(
    (event: { nativeEvent: { selection: { end: number } } }) => {
      setCursor(event.nativeEvent.selection.end);
    },
    [],
  );

  const handleKeyPress = useCallback(
    (event: { nativeEvent: { key: string; shiftKey?: boolean }; preventDefault?: () => void }) => {
      const key = event.nativeEvent.key;
      const shiftKey = Boolean(event.nativeEvent.shiftKey);
      if (mentionOpen && (key === "ArrowDown" || key === "ArrowUp")) {
        event.preventDefault?.();
        if (options.length === 0) return;
        setMentionIndex((current) => {
          if (key === "ArrowDown") return (current + 1) % options.length;
          return (current - 1 + options.length) % options.length;
        });
        return;
      }
      if (mentionOpen && key === "Enter") {
        event.preventDefault?.();
        const option = options[mentionIndex];
        if (option) applyMention(option.handle);
        return;
      }
      if (mentionOpen && key === "Escape") {
        setCursor(-1);
        return;
      }
      if (key === "Enter" && !shiftKey) {
        event.preventDefault?.();
        void send();
      }
    },
    [applyMention, mentionIndex, mentionOpen, options, send],
  );

  const insertMentionTrigger = useCallback(() => {
    const prefix = draft.length > 0 && !/\s$/.test(draft) ? `${draft} @` : `${draft}@`;
    setDraft(prefix);
    setCursor(prefix.length);
    inputRef.current?.replaceText(prefix, { start: prefix.length, end: prefix.length });
  }, [draft]);

  const handleSendPress = useCallback(() => {
    void send();
  }, [send]);

  return (
    <View style={styles.wrap} testID="rooms-composer">
      <View style={styles.dock}>
        {mentionOpen ? (
          <View style={styles.menu} testID="rooms-mention-menu" accessibilityRole="menu">
            <View style={styles.menuHead}>
              <Text style={styles.menuTitle}>{t("rooms.mentionMembers")}</Text>
              <Text style={styles.menuHint}>@</Text>
            </View>
            {options.length > 0 ? (
              options.map((option, index) => (
                <MentionRow
                  key={option.handle}
                  option={option}
                  active={index === mentionIndex}
                  onSelect={applyMention}
                />
              ))
            ) : (
              <Text style={styles.menuEmpty} testID="rooms-mention-empty">
                {t("rooms.noMemberMatch")}
              </Text>
            )}
            <Text style={styles.menuFoot}>{t("rooms.mentionHint")}</Text>
          </View>
        ) : null}
        <FormTextInput
          ref={inputRef}
          initialValue={draft}
          onChangeText={handleChangeText}
          onSelectionChange={handleSelectionChange}
          placeholder={t("rooms.composerPlaceholder")}
          accessibilityLabel={t("rooms.composerLabel")}
          multiline
          editable={!disabled}
          testID="rooms-composer-input"
          onKeyPress={handleKeyPress}
        />
        {sendError ? (
          <Text style={styles.error} testID="rooms-composer-error">
            {sendError}
          </Text>
        ) : null}
        <View style={styles.toolbar}>
          <Button variant="ghost" onPress={insertMentionTrigger} testID="rooms-mention-toggle">
            {t("rooms.mention")}
          </Button>
          <Text style={styles.hint}>
            {paused ? t("rooms.pausedSendHint") : t("rooms.sendHint")}
          </Text>
          <Button
            variant="default"
            onPress={handleSendPress}
            disabled={!draft.trim() || sending || disabled}
            testID="rooms-send"
          >
            {t("rooms.send")}
          </Button>
        </View>
      </View>
    </View>
  );
}

function MentionRow({
  option,
  active,
  onSelect,
}: {
  option: MentionOption;
  active: boolean;
  onSelect: (handle: string) => void;
}) {
  const handlePress = useCallback(() => onSelect(option.handle), [onSelect, option.handle]);
  return (
    <PressHighlight
      accessibilityRole="menuitem"
      onPress={handlePress}
      highlightStyle={styles.menuRowHighlight}
      style={[styles.menuRow, active ? styles.menuRowActive : null]}
      testID={`rooms-mention-${option.handle}`}
    >
      <Text style={styles.menuHandle}>@{option.handle}</Text>
      <Text style={styles.menuName}>{option.title}</Text>
    </PressHighlight>
  );
}

function mentionOptions(
  members: RoomMember[],
  directory: RoomDirectoryAgent[],
  query: string,
  allTitle: string,
): MentionOption[] {
  const needle = query.trim().toLowerCase();
  const options: MentionOption[] = [{ handle: "all", title: allTitle }];
  for (const member of members) {
    const agent = directoryAgentById(directory, member.agentId);
    options.push({
      handle: member.handle,
      title: agent?.title || member.title || member.handle,
    });
  }
  if (!needle) return options;
  return options.filter(
    (option) =>
      option.handle.toLowerCase().includes(needle) || option.title.toLowerCase().includes(needle),
  );
}

const styles = StyleSheet.create((theme) => ({
  wrap: {
    alignItems: "center",
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[2],
    borderTopWidth: 1,
    borderTopColor: theme.colors.border,
  },
  dock: {
    width: "100%",
    maxWidth: 920,
    gap: theme.spacing[2],
  },
  menu: {
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderRadius: theme.borderRadius.lg,
    backgroundColor: theme.colors.surface0,
    overflow: "hidden",
  },
  menuHead: {
    flexDirection: "row",
    justifyContent: "space-between",
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[2],
  },
  menuTitle: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  menuHint: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  menuRow: {
    minHeight: 44,
    paddingHorizontal: theme.spacing[3],
    justifyContent: "center",
  },
  menuRowActive: {
    backgroundColor: theme.colors.surface1,
  },
  menuRowHighlight: {
    backgroundColor: theme.colors.interactionHighlight,
  },
  menuHandle: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
  },
  menuName: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  menuFoot: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[2],
  },
  menuEmpty: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[3],
  },
  error: {
    color: theme.colors.destructive,
    fontSize: theme.fontSize.sm,
  },
  toolbar: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  hint: {
    flex: 1,
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
}));
