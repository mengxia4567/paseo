import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import {
  Platform,
  ScrollView,
  Text,
  View,
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from "react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet } from "react-native-unistyles";
import type { RoomMember } from "@getpaseo/protocol/rooms/types";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { FormTextInput } from "@/components/ui/form-field";
import { PressHighlight } from "@/components/ui/press-highlight";
import type { EditingTextInputHandle } from "@/components/ui/text-input";
import { useIsCompactFormFactor } from "@/constants/layout";
import { isWeb } from "@/constants/platform";
import { KeyboardTranslateView } from "@/keyboard/shift";
import { findMentionQuery, insertMention, normalizeRoomHandleKey } from "./mention";
import type { RoomDirectoryAgent } from "./directory";
import { directoryAgentById } from "./directory";
import { localizeRoomError } from "./errors";

interface MentionOption {
  handle: string;
  title: string;
  running: boolean;
  unknown: boolean;
  all: boolean;
}

interface SelectionRange {
  start: number;
  end: number;
}

function readSelectionAfterNativeChange(
  inputRef: RefObject<EditingTextInputHandle | null>,
  valueLength: number,
  previous: SelectionRange,
): SelectionRange {
  if (isWeb) {
    const native = inputRef.current?.getNativeRef?.() as
      | { selectionStart?: unknown; selectionEnd?: unknown }
      | null
      | undefined;
    if (typeof native?.selectionStart === "number" && typeof native?.selectionEnd === "number") {
      const start = Math.max(0, Math.min(native.selectionStart, valueLength));
      const end = Math.max(start, Math.min(native.selectionEnd, valueLength));
      return { start, end };
    }
  }
  const start = Math.max(0, Math.min(previous.start, valueLength));
  const end = Math.max(start, Math.min(previous.end, valueLength));
  return { start, end };
}

export function RoomComposer({
  members,
  directory,
  paused,
  disabled,
  draft,
  onDraftChange,
  onSend,
  onEngage,
}: {
  members: RoomMember[];
  directory: RoomDirectoryAgent[];
  paused: boolean;
  disabled?: boolean;
  draft: string;
  onDraftChange: (text: string) => void;
  onSend: (text: string) => Promise<void> | void;
  onEngage?: () => void;
}) {
  const { t } = useTranslation();
  const isCompact = useIsCompactFormFactor();
  const inputRef = useRef<EditingTextInputHandle | null>(null);
  const menuScrollRef = useRef<ScrollView | null>(null);
  const selectionRef = useRef<SelectionRange>({
    start: draft.length,
    end: draft.length,
  });
  const rowLayoutsRef = useRef<Record<string, { y: number; height: number }>>({});
  const menuScrollYRef = useRef(0);
  const menuViewportHeightRef = useRef(0);
  const [cursor, setCursor] = useState(draft.length);
  const [mentionIndex, setMentionIndex] = useState(0);
  const [dismissedMentionStart, setDismissedMentionStart] = useState<number | null>(null);
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const clearSendError = useCallback(() => setSendError(null), []);
  const mention = findMentionQuery(draft, cursor);
  const options = useMemo(
    () => mentionOptions(members, directory, mention?.query ?? "", t("rooms.mentionAll")),
    [directory, members, mention?.query, t],
  );
  const mentionOpen = mention !== null && dismissedMentionStart !== mention.start && !disabled;

  useEffect(() => {
    if (mention) return;
    setDismissedMentionStart(null);
  }, [mention]);

  useEffect(() => {
    setMentionIndex((current) => Math.min(current, Math.max(options.length - 1, 0)));
  }, [options.length]);

  useEffect(() => {
    const input = inputRef.current;
    if (!input || input.getText() === draft) return;
    const nextCursor = Math.min(selectionRef.current.end, draft.length);
    const nextSelection = {
      start: Math.min(selectionRef.current.start, nextCursor),
      end: nextCursor,
    };
    input.replaceText(draft, nextSelection);
    selectionRef.current = nextSelection;
    setCursor(nextCursor);
  }, [draft]);

  const ensureMentionVisible = useCallback(
    (index: number) => {
      const option = options[index];
      if (!option) return;
      const layout = rowLayoutsRef.current[option.handle];
      if (!layout) return;
      const viewport = menuViewportHeightRef.current || (isCompact ? 220 : 300);
      const currentY = menuScrollYRef.current;
      let nextY = currentY;
      if (layout.y < currentY) {
        nextY = layout.y;
      } else if (layout.y + layout.height > currentY + viewport) {
        nextY = layout.y + layout.height - viewport;
      }
      nextY = Math.max(0, nextY);
      if (Math.abs(nextY - currentY) < 1) return;
      menuScrollYRef.current = nextY;
      menuScrollRef.current?.scrollTo({ y: nextY, animated: false });
    },
    [isCompact, options],
  );

  useEffect(() => {
    if (!mentionOpen || options.length === 0) return;
    ensureMentionVisible(mentionIndex);
  }, [ensureMentionVisible, mentionIndex, mentionOpen, options.length]);

  const send = useCallback(async () => {
    const text = draft.trim();
    if (!text || sending || disabled) return;
    setSending(true);
    setSendError(null);
    try {
      await onSend(text);
      onDraftChange("");
      selectionRef.current = { start: 0, end: 0 };
      setCursor(0);
      setDismissedMentionStart(null);
      inputRef.current?.replaceText("", { start: 0, end: 0 });
    } catch (error) {
      setSendError(localizeRoomError(error, t));
    } finally {
      setSending(false);
    }
  }, [disabled, draft, onDraftChange, onSend, sending, t]);

  const applyMention = useCallback(
    (handle: string) => {
      const next = insertMention(draft, cursor, handle);
      const nextSelection = { start: next.cursor, end: next.cursor };
      onDraftChange(next.text);
      selectionRef.current = nextSelection;
      setCursor(next.cursor);
      setMentionIndex(0);
      setDismissedMentionStart(mention?.start ?? null);
      setSendError(null);
      inputRef.current?.replaceText(next.text, nextSelection);
    },
    [cursor, draft, mention?.start, onDraftChange],
  );

  const handleChangeText = useCallback(
    (value: string) => {
      const nextSelection = readSelectionAfterNativeChange(
        inputRef,
        value.length,
        selectionRef.current,
      );
      selectionRef.current = nextSelection;
      setCursor(nextSelection.end);
      setMentionIndex(0);
      setDismissedMentionStart(null);
      setSendError(null);
      onDraftChange(value);
    },
    [onDraftChange],
  );

  const handleSelectionChange = useCallback(
    (event: { nativeEvent: { selection: { start?: number; end: number } } }) => {
      const end = event.nativeEvent.selection.end;
      const start = event.nativeEvent.selection.start ?? end;
      const next = { start, end };
      selectionRef.current = next;
      setCursor(end);
    },
    [],
  );

  const handleKeyPress = useCallback(
    (event: { nativeEvent: { key: string; shiftKey?: boolean }; preventDefault?: () => void }) => {
      const key = event.nativeEvent.key;
      const shiftKey = Boolean(event.nativeEvent.shiftKey);
      if (mentionOpen && options.length > 0 && (key === "ArrowDown" || key === "ArrowUp")) {
        event.preventDefault?.();
        setMentionIndex((current) => {
          if (key === "ArrowDown") return (current + 1) % options.length;
          return (current - 1 + options.length) % options.length;
        });
        return;
      }
      if (mentionOpen && options.length > 0 && key === "Enter" && !shiftKey) {
        event.preventDefault?.();
        const option = options[mentionIndex];
        if (option) applyMention(option.handle);
        return;
      }
      if (mentionOpen && key === "Escape") {
        event.preventDefault?.();
        setDismissedMentionStart(mention.start);
        inputRef.current?.setSelection(selectionRef.current);
        return;
      }
      if (key === "Enter" && !shiftKey) {
        event.preventDefault?.();
        void send();
      }
    },
    [applyMention, mention, mentionIndex, mentionOpen, options, send],
  );

  const insertMentionTrigger = useCallback(() => {
    if (disabled) return;
    const prefix = draft.length > 0 && !/\s$/.test(draft) ? `${draft} @` : `${draft}@`;
    const nextSelection = { start: prefix.length, end: prefix.length };
    onDraftChange(prefix);
    selectionRef.current = nextSelection;
    setCursor(prefix.length);
    setDismissedMentionStart(null);
    inputRef.current?.replaceText(prefix, nextSelection);
    inputRef.current?.focus();
  }, [disabled, draft, onDraftChange]);

  const handleSendPress = useCallback(() => {
    void send();
  }, [send]);

  const handleMenuLayout = useCallback((event: LayoutChangeEvent) => {
    menuViewportHeightRef.current = event.nativeEvent.layout.height;
  }, []);

  const handleMenuScroll = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    menuScrollYRef.current = event.nativeEvent.contentOffset.y;
  }, []);
  const registerMentionLayout = useCallback((handle: string, event: LayoutChangeEvent) => {
    rowLayoutsRef.current[handle] = {
      y: event.nativeEvent.layout.y,
      height: event.nativeEvent.layout.height,
    };
  }, []);

  return (
    <KeyboardTranslateView
      enabled={Platform.OS === "android"}
      style={styles.wrap}
      testID="rooms-composer"
    >
      <View style={styles.dock}>
        {mentionOpen && mention ? (
          <View
            style={[styles.menu, isCompact ? styles.menuCompact : null]}
            testID="rooms-mention-menu"
            accessibilityRole="menu"
            accessibilityLabel={t("rooms.mentionMenuLabel")}
          >
            <View style={styles.menuHead}>
              <Text style={styles.menuTitle}>{t("rooms.mentionMembers")}</Text>
              <Text style={styles.menuHint}>{t("rooms.mentionMenuScope")}</Text>
            </View>
            <ScrollView
              ref={menuScrollRef}
              style={[styles.menuScroll, isCompact ? styles.menuScrollCompact : null]}
              contentContainerStyle={styles.menuScrollContent}
              nestedScrollEnabled
              keyboardShouldPersistTaps="handled"
              onLayout={handleMenuLayout}
              onScroll={handleMenuScroll}
              scrollEventThrottle={16}
              testID="rooms-mention-scroll"
            >
              {options.length > 0 ? (
                options.map((option, index) => (
                  <MentionRow
                    key={option.handle}
                    option={option}
                    active={index === mentionIndex}
                    onSelect={applyMention}
                    registerLayout={registerMentionLayout}
                  />
                ))
              ) : (
                <Text style={styles.menuEmpty} testID="rooms-mention-empty">
                  {t("rooms.mentionEmptyHint")}
                </Text>
              )}
            </ScrollView>
            <View style={styles.menuFoot}>
              <Text style={styles.menuFootText}>
                {options.length > 0
                  ? t("rooms.mentionCount", { count: options.length })
                  : t("rooms.mentionEmptyHint")}
              </Text>
              <Text style={styles.menuFootText}>{t("rooms.mentionHint")}</Text>
            </View>
          </View>
        ) : null}
        <FormTextInput
          ref={inputRef}
          initialValue={draft}
          onChangeText={handleChangeText}
          onSelectionChange={handleSelectionChange}
          onFocus={onEngage}
          placeholder={t("rooms.composerPlaceholder")}
          accessibilityLabel={t("rooms.composerLabel")}
          multiline
          editable={!disabled}
          testID="rooms-composer-input"
          onKeyPress={handleKeyPress}
        />
        {sendError ? (
          <Alert variant="error" size="sm" description={sendError} testID="rooms-composer-error">
            <Button variant="ghost" size="sm" onPress={clearSendError}>
              {t("rooms.dismiss")}
            </Button>
          </Alert>
        ) : null}
        <View style={styles.toolbar}>
          <Button
            variant="ghost"
            onPress={insertMentionTrigger}
            disabled={disabled}
            testID="rooms-mention-toggle"
          >
            {t("rooms.mention")}
          </Button>
          <Text style={styles.hint} numberOfLines={2}>
            {paused ? t("rooms.pausedSendHint") : t("rooms.sendHint")}
          </Text>
          <Button
            variant="default"
            onPress={handleSendPress}
            disabled={!draft.trim() || disabled}
            loading={sending}
            testID="rooms-send"
          >
            {t("rooms.send")}
          </Button>
        </View>
      </View>
    </KeyboardTranslateView>
  );
}

function MentionRow({
  option,
  active,
  onSelect,
  registerLayout,
}: {
  option: MentionOption;
  active: boolean;
  onSelect: (handle: string) => void;
  registerLayout: (handle: string, event: LayoutChangeEvent) => void;
}) {
  const { t } = useTranslation();
  const handlePress = useCallback(() => onSelect(option.handle), [onSelect, option.handle]);
  const handleLayout = useCallback(
    (event: LayoutChangeEvent) => registerLayout(option.handle, event),
    [option.handle, registerLayout],
  );
  const accessibilityState = useMemo(() => ({ selected: active }), [active]);
  const statusLabel = mentionStatusLabel(option, t);
  return (
    <PressHighlight
      accessibilityRole="menuitem"
      accessibilityLabel={t("rooms.mentionOptionLabel", {
        handle: option.handle,
        title: option.title,
        status: statusLabel,
      })}
      accessibilityState={accessibilityState}
      onPress={handlePress}
      onLayout={handleLayout}
      highlightStyle={styles.menuRowHighlight}
      style={[styles.menuRow, active ? styles.menuRowActive : null]}
      testID={`rooms-mention-${option.handle}`}
    >
      <View style={[styles.menuDot, mentionDotStyle(option)]} />
      <View style={styles.menuRowText}>
        <Text style={styles.menuHandle}>@{option.handle}</Text>
        <Text style={styles.menuName} numberOfLines={1}>
          {option.title}
        </Text>
      </View>
      <Text style={styles.menuStatus} numberOfLines={1}>
        {statusLabel}
      </Text>
    </PressHighlight>
  );
}

function mentionOptions(
  members: RoomMember[],
  directory: RoomDirectoryAgent[],
  query: string,
  allTitle: string,
): MentionOption[] {
  const needle = normalizeRoomHandleKey(query.trim());
  const options: MentionOption[] = [
    {
      handle: "all",
      title: allTitle,
      running: true,
      unknown: false,
      all: true,
    },
  ];
  for (const member of members) {
    const agent = directoryAgentById(directory, member.agentId);
    options.push({
      handle: member.handle,
      title: agent?.title || member.title || member.handle,
      running: agent?.running === true,
      unknown: !agent,
      all: false,
    });
  }
  if (!needle) return options;
  return options.filter(
    (option) =>
      normalizeRoomHandleKey(option.handle).includes(needle) ||
      normalizeRoomHandleKey(option.title).includes(needle),
  );
}

function mentionStatusLabel(option: MentionOption, t: ReturnType<typeof useTranslation>["t"]) {
  if (option.all) return t("rooms.mentionAll");
  if (option.unknown) return t("rooms.statusUnknown");
  if (option.running) return t("rooms.running");
  return t("rooms.idle");
}

function mentionDotStyle(option: MentionOption) {
  if (option.all) return styles.menuDotAll;
  if (option.unknown) return styles.menuDotUnknown;
  if (option.running) return styles.menuDotRunning;
  return styles.menuDotIdle;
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
    maxHeight: 300,
    borderWidth: 1,
    borderColor: theme.colors.borderAccent,
    borderRadius: theme.borderRadius.lg,
    backgroundColor: theme.colors.surface0,
    overflow: "hidden",
  },
  menuCompact: {
    maxHeight: 220,
  },
  menuHead: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[2],
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.border,
  },
  menuTitle: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
  },
  menuHint: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  menuScroll: {
    maxHeight: 212,
  },
  menuScrollCompact: {
    maxHeight: 132,
  },
  menuScrollContent: {
    padding: theme.spacing[1],
  },
  menuRow: {
    minHeight: 48,
    paddingHorizontal: theme.spacing[2],
    paddingVertical: theme.spacing[1],
    borderRadius: theme.borderRadius.base,
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  menuRowActive: {
    backgroundColor: theme.colors.surface1,
  },
  menuRowHighlight: {
    backgroundColor: theme.colors.interactionHighlight,
  },
  menuRowText: {
    flex: 1,
    minWidth: 0,
    gap: 1,
  },
  menuDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  menuDotAll: {
    backgroundColor: theme.colors.accent,
  },
  menuDotRunning: {
    backgroundColor: theme.colors.statusSuccess,
  },
  menuDotIdle: {
    backgroundColor: theme.colors.foregroundMuted,
  },
  menuDotUnknown: {
    borderWidth: 1,
    borderColor: theme.colors.foregroundMuted,
    backgroundColor: "transparent",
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
  menuStatus: {
    maxWidth: "34%",
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  menuFoot: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.spacing[2],
    borderTopWidth: 1,
    borderTopColor: theme.colors.border,
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[2],
  },
  menuFootText: {
    flexShrink: 1,
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  menuEmpty: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[4],
    textAlign: "center",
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
