import React, { useEffect, useMemo } from "react";
import { View } from "react-native";
import { useRevealedText } from "@getpaseo/plugin/client/react-native";
import type { PluginTimelineItemProps } from "@getpaseo/plugin/client";
import { useThemeTokens } from "./components/theme-tokens";
import { ToolCallout } from "./components/tool-callouts";
import { toolCardStartsExpanded } from "./tool-collapse";
import { reasoningStartsExpanded, useHostAutoExpandReasoning } from "./reasoning-collapse";
import { ReasoningTrace } from "./components/reasoning-trace";
import { TaskList } from "./components/task-list";
import { UserMessage } from "./components/user-message";
import { hostFontEscape } from "./components/host-font-escape";
import { promptRowAnchor } from "./components/prompt-anchor";
import { surfaceProps } from "./components/view-props";
import { useSelectionActions } from "./components/selection-actions";
import { usePointerGlow } from "./components/glow";
import { useFrostedGlass } from "./components/frosted";
import { NoticeCallout } from "./components/notice-callout";
import { StatusLine } from "./components/status-line";
import { useEnhancerPreferences } from "./preferences";
import { publishHubSnapshot } from "./hub-activity";
import { MarkdownView } from "./components/markdown/markdown-view";
import { TimelineTailHub } from "./components/hub-live";
import { ChecklistFeed, toTaskListData, useChecklistRowVisible } from "./components/checklist-live";
import { ReasoningFeed, reasoningKey, useReasoningRowVisible } from "./components/reasoning-live";
import { AssistantFooter } from "./components/turn-footer";
import { SystemCard } from "./components/system-card";
import { parseSystemEnvelope } from "./system-envelope";
import { useIsTimelineTail } from "./timeline-tail";
import { buildToolCalloutData } from "./tool-call-data";
import type { ToolCallPayload } from "./tool-call-data";
import type { ToolCalloutData, ReasoningTraceData, NoticeCalloutData } from "../shared/contracts";

export type LiveToolCallPayload = ToolCallPayload;

export interface LiveReasoningPayload {
  text: string;
  phase?: string;
  key?: string;
}

export interface LiveTodoPayload {
  items: Array<Record<string, unknown>>;
  key: string;
}

export interface LiveNoticePayload {
  level: string;
  message: string;
  fatal?: boolean;
}

export function LiveToolCallRenderer({
  agentId,
  item,
  theme,
  timestamp,
}: PluginTimelineItemProps<LiveToolCallPayload>) {
  const preferences = useEnhancerPreferences();
  const tokens = useThemeTokens(theme.colors, preferences);
  useSelectionActions(tokens, preferences.selectionActions);
  usePointerGlow(preferences.pointerGlow);
  useFrostedGlass(preferences.frostedGlass);
  const data = item.data;

  const calloutData = useMemo(() => buildToolCalloutData(data), [data]);

  // The dock has no access to the job manager, so the timeline is its only
  // source: every job snapshot that passes through a card is republished, and
  // the store drops the agent's entry once a snapshot reports nothing running.
  const hubData = calloutData.hub;
  useEffect(() => {
    if (!hubData || hubData.kind !== "jobs") return;
    publishHubSnapshot(agentId, {
      at: timestamp.getTime(),
      running: hubData.data.jobs.filter((job) => job.status === "running"),
      agents: hubData.data.agents ?? [],
    });
  }, [hubData, agentId, timestamp]);

  // A relayed `custom` message without a readable envelope reads as prose.
  const displayData: ToolCalloutData =
    calloutData.tool === "system" ? { ...calloutData, tool: "note" } : calloutData;
  // Open advisor notes by default so their feedback is visible.
  const isExpanded =
    (displayData.tool === "advisor" && displayData.status !== "failed") ||
    toolCardStartsExpanded(displayData, preferences);

  // Telemetry is a status line, not a call: no header, no body, no disclosure.
  if (calloutData.tool === "status" && calloutData.telemetry) {
    return (
      <View {...hostFontEscape}>
        <StatusLine
          title={calloutData.title}
          data={calloutData.telemetry}
          status={calloutData.status}
          tokens={tokens}
        />
      </View>
    );
  }

  // A relayed `custom` message is not a tool call. When its text is an
  // envelope the plugin can read, the row draws the same standalone card an
  // `error` item uses. Text it cannot read falls through to the prose card
  // below, so an unknown custom type still shows its words.
  if (calloutData.tool === "system") {
    const envelope = parseSystemEnvelope(calloutData.text ?? "");
    if (envelope) {
      return (
        <View {...hostFontEscape}>
          <SystemCard envelope={envelope} tokens={tokens} />
        </View>
      );
    }
  }

  return (
    <View {...surfaceProps(hostFontEscape)}>
      <ToolCallout
        data={displayData}
        tokens={tokens}
        defaultExpanded={isExpanded}
        startedAt={timestamp.getTime()}
      />
      <ChecklistFeed agentId={agentId} />
      <ReasoningFeed agentId={agentId} />
      <TimelineTailHub
        agentId={agentId}
        tokens={tokens}
        itemKey={`tool:${data.callId ?? calloutData.title}:${timestamp.getTime()}`}
        at={timestamp.getTime()}
        kind="tool"
      />
    </View>
  );
}

export function LiveReasoningRenderer({
  agentId,
  item,
  theme,
  timestamp,
}: PluginTimelineItemProps<LiveReasoningPayload>) {
  const preferences = useEnhancerPreferences();
  const tokens = useThemeTokens(theme.colors, preferences);
  useSelectionActions(tokens, preferences.selectionActions);
  usePointerGlow(preferences.pointerGlow);
  useFrostedGlass(preferences.frostedGlass);
  const data = item.data;
  const reasoningRowKey = data.key ?? reasoningKey(data.text);
  const reasoningVisible = useReasoningRowVisible(
    agentId,
    reasoningRowKey,
    preferences.latestReasoningOnly && data.phase !== "streaming",
  );
  // The host owns the reveal cadence, so streamed reasoning animates the same
  // way it does in the native timeline instead of appearing in whole blocks.
  const revealed = useRevealedText(
    data.text || "",
    data.phase === "streaming" ? "streaming" : "complete",
  );

  const reasoningData: ReasoningTraceData = useMemo(() => {
    const rawText = revealed;
    // Split into paragraphs or steps if separated
    const paragraphs = rawText.split("\n\n").filter(Boolean);
    // No fabricated title: slicing the first 60 characters of the body cut
    // words in half and then repeated the same text underneath.
    // The final paragraph is the one still being written, so it reads as
    // active while streaming. That is what advances the timeline rail one
    // tick at a time instead of lighting the whole thing up at once.
    const streaming = data.phase === "streaming";
    const steps = paragraphs.map((p, idx) => ({
      id: `live-step-${idx}`,
      number: idx + 1,
      status:
        streaming && idx === paragraphs.length - 1 ? ("active" as const) : ("completed" as const),
      content: p,
    }));

    return {
      id: "live-reasoning",
      agentModel: "",
      durationMs: 0,
      totalTokens: Math.round(rawText.length / 4),
      status: data.phase === "streaming" ? "thinking" : "completed",
      steps:
        steps.length > 0
          ? steps
          : [
              {
                id: "step-1",
                number: 1,
                title: "Thought Process",
                status: "completed" as const,
                content: rawText,
              },
            ],
    };
  }, [data, revealed]);

  const itemKey = `reasoning:${timestamp.getTime()}`;
  const hostAutoExpand = useHostAutoExpandReasoning();
  const defaultExpanded = reasoningStartsExpanded(preferences, hostAutoExpand);

  if (!reasoningVisible) return null;
  return (
    <View {...hostFontEscape}>
      <ReasoningTrace data={reasoningData} tokens={tokens} defaultExpanded={defaultExpanded} />
      <ChecklistFeed agentId={agentId} />
      <ReasoningFeed agentId={agentId} />
      <TimelineTailHub
        agentId={agentId}
        tokens={tokens}
        itemKey={itemKey}
        at={timestamp.getTime()}
        kind="tool"
      />
    </View>
  );
}

/** Keeps cards visible unless the feed identifies a newer checklist for this agent. */
export function LiveTodoRenderer({
  agentId,
  item,
  theme,
}: PluginTimelineItemProps<LiveTodoPayload>) {
  const preferences = useEnhancerPreferences();
  const tokens = useThemeTokens(theme.colors, preferences);
  useSelectionActions(tokens, preferences.selectionActions);
  usePointerGlow(preferences.pointerGlow);
  useFrostedGlass(preferences.frostedGlass);
  const taskListData = useMemo(() => toTaskListData(item.data.items), [item.data.items]);
  const visible = useChecklistRowVisible(agentId, item.data.key, preferences.liveChecklist);
  if (!visible) return null;

  return (
    <View {...hostFontEscape}>
      <TaskList data={taskListData} tokens={tokens} />
    </View>
  );
}

export interface LiveAssistantPayload {
  text: string;
}

/**
 * The assistant's own reply, drawn with the plugin's markdown renderer.
 *
 * The host's renderer carries a pipeline this plugin cannot import — mermaid,
 * images, its own file-path links — so `assistantMarkdown` exists to hand the
 * turn back when a reply needs any of that.
 */
export function LiveAssistantRenderer({
  agentId,
  item,
  theme,
  timestamp,
}: PluginTimelineItemProps<LiveAssistantPayload>) {
  const preferences = useEnhancerPreferences();
  const tokens = useThemeTokens(theme.colors, preferences);
  useSelectionActions(tokens, preferences.selectionActions);
  usePointerGlow(preferences.pointerGlow);
  useFrostedGlass(preferences.frostedGlass);

  // Replacing the reply costs the host's footer, which the stream layout hangs
  // off an `assistant_message` item that no longer exists. Rebuild it where the
  // host puts it: under the newest message, once, not under every reply.
  const itemKey = `assistant:${timestamp.getTime()}`;
  const isTail = useIsTimelineTail(agentId, itemKey);

  // Job results, IRC relays and reminders once arrived as replies, because an
  // unclaimed `custom` message used to be filed under this item kind. Current
  // hosts send them as synthetic tool calls instead (see `tool-call-data.ts`);
  // the parse stays for rows recorded by older hosts.
  const envelope = useMemo(() => parseSystemEnvelope(item.data.text), [item.data.text]);

  return (
    <View {...surfaceProps(hostFontEscape)}>
      {envelope ? (
        <SystemCard envelope={envelope} tokens={tokens} />
      ) : (
        <MarkdownView
          text={item.data.text}
          tokens={tokens}
          variant={preferences.markdownVariant}
          foldCodeAfter={preferences.codeFoldLimit}
          marks={preferences.markSyntax}
        />
      )}
      {isTail && !envelope ? (
        <AssistantFooter text={item.data.text} at={timestamp} tokens={tokens} />
      ) : null}
      <ChecklistFeed agentId={agentId} />
      <ReasoningFeed agentId={agentId} />
      <TimelineTailHub
        agentId={agentId}
        tokens={tokens}
        itemKey={itemKey}
        at={timestamp.getTime()}
        kind="reply"
      />
    </View>
  );
}

/**
 * The host draws a `notification` or `error` item as bare text with an icon,
 * which reads as a different product beside the plugin's callouts. Both carry
 * only a level and a message, so the card is a badge plus that message.
 */
export function LiveNoticeRenderer({ item, theme }: PluginTimelineItemProps<LiveNoticePayload>) {
  const preferences = useEnhancerPreferences();
  const tokens = useThemeTokens(theme.colors, preferences);
  useSelectionActions(tokens, preferences.selectionActions);
  usePointerGlow(preferences.pointerGlow);
  useFrostedGlass(preferences.frostedGlass);
  const data = item.data;
  const level = data.level === "warning" || data.level === "error" ? data.level : "info";

  const noticeData: NoticeCalloutData = useMemo(
    () => ({
      id: `notice-${data.message.length}-${level}`,
      level,
      message: data.message,
      ...(data.fatal ? { fatal: true } : {}),
    }),
    [data.message, data.fatal, level],
  );

  return (
    <View {...hostFontEscape}>
      <NoticeCallout data={noticeData} tokens={tokens} />
    </View>
  );
}

export interface LiveUserMessagePayload {
  text: string;
  images?: string[];
  /** The host's own id for this message, when the provider gave one. */
  messageId?: string;
}

export function LiveUserMessageRenderer({
  item,
  theme,
  agentId,
  timestamp,
}: PluginTimelineItemProps<LiveUserMessagePayload>) {
  const preferences = useEnhancerPreferences();
  const tokens = useThemeTokens(theme.colors, preferences);
  useSelectionActions(tokens, preferences.selectionActions);
  usePointerGlow(preferences.pointerGlow);
  useFrostedGlass(preferences.frostedGlass);
  // The same envelopes reach this item kind on some hosts and on history
  // replay. A job result is not something the user said, so it never takes the
  // user bubble.
  const envelope = useMemo(() => parseSystemEnvelope(item.data.text), [item.data.text]);

  return (
    <View {...surfaceProps(hostFontEscape, promptRowAnchor(item.data.messageId))}>
      {envelope ? (
        <SystemCard envelope={envelope} tokens={tokens} />
      ) : (
        <UserMessage
          text={item.data.text}
          images={item.data.images}
          timestamp={timestamp}
          tokens={tokens}
          usage={null}
          pending={false}
          foldAfterLines={preferences.promptFoldLimit}
          variant={preferences.userBubbleVariant}
        />
      )}
      <ChecklistFeed agentId={agentId} />
      <ReasoningFeed agentId={agentId} />
      <TimelineTailHub
        agentId={agentId}
        tokens={tokens}
        itemKey={`prompt:${timestamp.getTime()}`}
        at={timestamp.getTime()}
        kind="tool"
      />
    </View>
  );
}
