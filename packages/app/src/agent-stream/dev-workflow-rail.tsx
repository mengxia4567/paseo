import { forwardRef, useEffect, useMemo, useRef, useState } from "react";
import {
  AccessibilityInfo,
  ScrollView,
  Text,
  View,
  findNodeHandle,
  type LayoutChangeEvent,
} from "react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet } from "react-native-unistyles";
import { useShallow } from "zustand/shallow";
import { PlanCard } from "@/components/plan-card";
import { PressHighlight } from "@/components/ui/press-highlight";
import { useRetainedPanelActive } from "@/components/retained-panel";
import { CHAT_COLUMN_RAIL_DATASET } from "@/chat-rail";
import { useIsCompactFormFactor } from "@/constants/layout";
import { isWeb } from "@/constants/platform";
import { useStableEvent } from "@/hooks/use-stable-event";
import { useAgentStreamTail } from "@/agent-stream/use-agent-stream-tail";
import { selectAgentTimelineState, useSessionStore } from "@/stores/session-store";
import type { PendingPermission } from "@/types/shared";
import {
  DEV_WORKFLOW_STAGES,
  applyDevWorkflowUpdates,
  mergePartialWorkflow,
  readDevWorkflow,
  withLivePlanApproval,
  type DevWorkflowStage,
  type DevWorkflowState,
} from "./dev-workflow";
import {
  forgetWorkflow,
  readRememberedWorkflow,
  readWorkflowCollapsed,
  rememberWorkflow,
  rememberWorkflowCollapsed,
} from "./dev-workflow-memory";

const EMPTY_PERMISSIONS: PendingPermission[] = [];
const COLLAPSED_ACCESSIBILITY_STATE = { expanded: false };
const EXPANDED_ACCESSIBILITY_STATE = { expanded: true };
const PERSIST_DEBOUNCE_MS = 250;

function stageState(
  stage: DevWorkflowStage,
  current: DevWorkflowStage,
  skipped: readonly DevWorkflowStage[],
): "done" | "current" | "todo" | "skipped" {
  if (skipped.includes(stage)) return "skipped";
  const index = DEV_WORKFLOW_STAGES.indexOf(stage);
  const currentIndex = DEV_WORKFLOW_STAGES.indexOf(current);
  if (index < currentIndex) return "done";
  if (index === currentIndex) return "current";
  return "todo";
}

function stageLabel(t: (key: string) => string, stage: DevWorkflowStage, compact: boolean): string {
  return compact
    ? t(`agentStream.workflow.stagesShort.${stage}`)
    : t(`agentStream.workflow.stages.${stage}`);
}

function stageMark(state: "done" | "current" | "todo" | "skipped", index: number): string {
  if (state === "done") return "✓";
  if (state === "skipped") return "–";
  return String(index + 1);
}

function inspectBody(
  t: (key: string) => string,
  workflow: DevWorkflowState,
  inspect: DevWorkflowStage | null,
): string | null {
  if (!inspect) return null;
  const note = workflow.notes[inspect];
  if (note) return note;
  if (workflow.skipped.includes(inspect)) return t("agentStream.workflow.skippedMockup");
  if (DEV_WORKFLOW_STAGES.indexOf(inspect) > DEV_WORKFLOW_STAGES.indexOf(workflow.stage)) {
    return t("agentStream.workflow.inspectFuture");
  }
  return t("agentStream.workflow.inspectEmpty");
}

function workflowRailCopy(
  t: (key: string) => string,
  workflow: DevWorkflowState,
  progress: string,
  currentLabel: string,
) {
  let badge = "";
  if (workflow.pendingPlan) {
    badge = t("agentStream.workflow.planApprovalShort");
  } else if (workflow.stage === "deploy") {
    badge = t("agentStream.workflow.deployShort");
  } else if (workflow.needsYou) {
    badge = t("agentStream.workflow.waiting");
  }
  let detailHint: string | null = null;
  if (workflow.pendingPlan) {
    detailHint = t("agentStream.workflow.planApprovalHint");
  } else if (workflow.stage === "deploy") {
    detailHint = t("agentStream.workflow.deployHint");
  } else if (workflow.needsYou) {
    detailHint = t("agentStream.workflow.needsYou");
  }
  return {
    badge,
    detailHint,
    accented: workflow.pendingPlan || workflow.needsYou || workflow.stage === "deploy",
    expandLabel: [progress, currentLabel, badge, t("agentStream.workflow.expand")]
      .filter(Boolean)
      .join(" · "),
  };
}

function historyKey(
  serverId: string,
  agentId: string,
  synced: boolean,
  epoch: string | null,
  rewindKey: string | null,
): string {
  return `${serverId}:${agentId}:${synced ? "1" : "0"}:${epoch ?? ""}:${rewindKey ?? ""}`;
}

function persistedSignature(
  serverId: string,
  agentId: string,
  synced: boolean,
  epoch: string | null,
  rewindKey: string | null,
  workflow: DevWorkflowState,
): string {
  return `${historyKey(serverId, agentId, synced, epoch, rewindKey)}\u0000${JSON.stringify([
    workflow.stage,
    workflow.plan,
    workflow.needsYou,
    workflow.skipped,
    workflow.seen,
    workflow.notes,
    workflow.cursor,
  ])}`;
}

function formalWorkflow(workflow: DevWorkflowState): DevWorkflowState {
  if (!workflow.pendingPlan && workflow.proposalPlan === null) return workflow;
  return { ...workflow, proposalPlan: null, pendingPlan: false };
}

function focusControl(node: View | null): void {
  if (!node) return;
  if (isWeb) {
    (node as unknown as { focus?: () => void }).focus?.();
    return;
  }
  const handle = findNodeHandle(node);
  if (handle) AccessibilityInfo.setAccessibilityFocus(handle);
}

export function useDevWorkflow(serverId: string, agentId: string): DevWorkflowState | null {
  const active = useRetainedPanelActive();
  const streamItems = useAgentStreamTail(serverId, agentId);
  const streamHead = useSessionStore((state) =>
    state.sessions[serverId]?.agentStreamHead.get(agentId),
  );
  const permissions = useSessionStore(
    useShallow((state) => {
      const all = state.sessions[serverId]?.pendingPermissions;
      if (!all) return EMPTY_PERMISSIONS;
      const filtered: PendingPermission[] = [];
      for (const permission of all.values()) {
        if (permission.agentId === agentId) filtered.push(permission);
      }
      return filtered.length > 0 ? filtered : EMPTY_PERMISSIONS;
    }),
  );
  const timeline = useSessionStore(
    useShallow((state) => {
      const session = state.sessions[serverId];
      if (!session) {
        return { complete: false, detached: false, synced: false, epoch: null, rewindKey: null };
      }
      const selected = selectAgentTimelineState(session, agentId);
      const rewind = session.agentTimelineLatestRewind.get(agentId);
      const cursor = session.agentTimelineCursor.get(agentId);
      return {
        complete:
          selected.status === "synced" && selected.older === "none" && selected.newer === "none",
        detached: selected.status === "synced" && selected.newer === "available",
        synced: selected.status === "synced",
        epoch: cursor?.epoch ?? null,
        rewindKey: rewind ? `${rewind.epoch}:${rewind.seq}` : null,
      };
    }),
  );
  const combinedItems = useMemo(() => {
    if (!active) return undefined;
    if (streamItems === undefined) return streamHead;
    if (!streamHead || streamHead.length === 0) return streamItems;
    return [...streamItems, ...streamHead];
  }, [active, streamHead, streamItems]);
  const liveSnapshot = useMemo(
    () => (combinedItems ? readDevWorkflow(combinedItems, permissions) : null),
    [combinedItems, permissions],
  );
  const [rememberedState, setRememberedState] = useState<{
    key: string;
    workflow: DevWorkflowState | null;
  } | null>(null);
  const [restoredKey, setRestoredKey] = useState<string | null>(null);
  const savedRef = useRef<string | null>(null);
  const persistTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const key = historyKey(serverId, agentId, timeline.synced, timeline.epoch, timeline.rewindKey);
  const remembered = rememberedState?.key === key ? rememberedState.workflow : null;
  const restored = restoredKey === key;

  useEffect(() => {
    let cancelled = false;
    const currentKey = historyKey(
      serverId,
      agentId,
      timeline.synced,
      timeline.epoch,
      timeline.rewindKey,
    );
    void readRememberedWorkflow(serverId, agentId, {
      epoch: timeline.epoch,
      rewindKey: timeline.synced ? timeline.rewindKey : undefined,
    })
      .catch(() => null)
      .then((saved) => {
        if (cancelled) return;
        const alreadyAdvanced = savedRef.current?.startsWith(`${currentKey}\u0000`) === true;
        if (!alreadyAdvanced) {
          if (saved) {
            savedRef.current = persistedSignature(
              serverId,
              agentId,
              timeline.synced,
              timeline.epoch,
              timeline.rewindKey,
              saved,
            );
          }
          setRememberedState({ key: currentKey, workflow: saved });
        }
        setRestoredKey(currentKey);
        return saved;
      });
    return () => {
      cancelled = true;
    };
  }, [agentId, serverId, timeline.epoch, timeline.rewindKey, timeline.synced]);

  const effective = useMemo(() => {
    if (!combinedItems) return restored ? remembered : null;
    if (timeline.detached) {
      if (!restored || !remembered) return null;
      return withLivePlanApproval(remembered, streamHead ?? [], permissions);
    }
    if (liveSnapshot) {
      if (timeline.complete) return liveSnapshot;
      return restored ? mergePartialWorkflow(remembered, liveSnapshot) : liveSnapshot;
    }
    if (timeline.complete) return null;
    if (!restored || !remembered) return restored ? remembered : null;
    return applyDevWorkflowUpdates(remembered, combinedItems, permissions);
  }, [
    combinedItems,
    liveSnapshot,
    permissions,
    remembered,
    restored,
    streamHead,
    timeline.complete,
    timeline.detached,
  ]);

  useEffect(() => {
    if (!combinedItems || timeline.detached) return;
    if (!timeline.complete || liveSnapshot || !restored) return;
    if (persistTimerRef.current) {
      clearTimeout(persistTimerRef.current);
      persistTimerRef.current = null;
    }
    const cleared = `${key}\u0000cleared`;
    if (savedRef.current === cleared) return;
    savedRef.current = cleared;
    setRememberedState({ key, workflow: null });
    void forgetWorkflow(serverId, agentId);
  }, [
    agentId,
    combinedItems,
    key,
    liveSnapshot,
    restored,
    serverId,
    timeline.complete,
    timeline.detached,
  ]);

  useEffect(() => {
    if (!combinedItems || timeline.detached) return;
    if (!timeline.synced) return;
    if (!effective) return;
    if (!timeline.complete && !restored) return;
    const signature = persistedSignature(
      serverId,
      agentId,
      timeline.synced,
      timeline.epoch,
      timeline.rewindKey,
      effective,
    );
    if (savedRef.current === signature) return;
    const timer = setTimeout(() => {
      if (persistTimerRef.current === timer) persistTimerRef.current = null;
      if (savedRef.current === signature) return;
      savedRef.current = signature;
      setRememberedState({ key, workflow: formalWorkflow(effective) });
      void rememberWorkflow(serverId, agentId, effective, {
        epoch: timeline.epoch,
        rewindKey: timeline.rewindKey,
      });
    }, PERSIST_DEBOUNCE_MS);
    persistTimerRef.current = timer;
    return () => {
      clearTimeout(timer);
      if (persistTimerRef.current === timer) persistTimerRef.current = null;
    };
  }, [
    agentId,
    combinedItems,
    effective,
    key,
    restored,
    serverId,
    timeline.complete,
    timeline.detached,
    timeline.epoch,
    timeline.rewindKey,
    timeline.synced,
  ]);

  return effective;
}

export function DevWorkflowRail({
  serverId,
  agentId,
  workflow,
}: {
  serverId: string;
  agentId: string;
  workflow: DevWorkflowState | null;
}) {
  const { t } = useTranslation();
  const compact = useIsCompactFormFactor();
  const key = `${serverId}:${agentId}`;
  const [collapseState, setCollapseState] = useState<{ key: string; collapsed: boolean }>({
    key,
    collapsed: true,
  });
  const [inspect, setInspect] = useState<DevWorkflowStage | null>(null);
  const collapseTouchedRef = useRef(false);
  const toggleRef = useRef<View>(null);
  const stageRefs = useRef<Partial<Record<DevWorkflowStage, View | null>>>({});
  const stageRefSetters = useMemo(() => {
    const setters = {} as Record<DevWorkflowStage, (node: View | null) => void>;
    for (const stage of DEV_WORKFLOW_STAGES) {
      setters[stage] = (node) => {
        stageRefs.current[stage] = node;
      };
    }
    return setters;
  }, []);
  const restoreToggleFocusRef = useRef(false);
  const restoreInspectFocusRef = useRef<DevWorkflowStage | null>(null);
  const railRef = useRef<ScrollView>(null);
  const railWidthRef = useRef(0);
  const chipLayoutsRef = useRef<Partial<Record<DevWorkflowStage, { x: number; width: number }>>>(
    {},
  );
  const collapsed = collapseState.key === key ? collapseState.collapsed : true;

  useEffect(() => {
    let cancelled = false;
    collapseTouchedRef.current = false;
    void readWorkflowCollapsed(serverId, agentId)
      .catch(() => true)
      .then((savedCollapsed) => {
        if (!cancelled && !collapseTouchedRef.current) {
          setCollapseState({ key, collapsed: savedCollapsed });
        }
        return savedCollapsed;
      });
    return () => {
      cancelled = true;
    };
  }, [agentId, key, serverId]);

  useEffect(() => {
    setInspect(null);
  }, [key]);

  useEffect(() => {
    if (restoreToggleFocusRef.current) {
      restoreToggleFocusRef.current = false;
      restoreInspectFocusRef.current = null;
      focusControl(toggleRef.current);
      return;
    }
    const stage = restoreInspectFocusRef.current;
    if (!stage) return;
    restoreInspectFocusRef.current = null;
    focusControl(stageRefs.current[stage] ?? null);
  }, [collapsed, inspect]);

  const scrollCurrentIntoView = useStableEvent(() => {
    const stage = workflow?.stage;
    if (!stage) return;
    const layout = chipLayoutsRef.current[stage];
    const viewport = railWidthRef.current;
    if (!layout || viewport <= 0) return;
    const x = Math.max(0, layout.x + layout.width / 2 - viewport / 2);
    railRef.current?.scrollTo({ x, animated: false });
  });

  useEffect(() => {
    if (collapsed) return;
    const frame = requestAnimationFrame(scrollCurrentIntoView);
    return () => cancelAnimationFrame(frame);
  }, [collapsed, compact, scrollCurrentIntoView, workflow?.stage]);

  const handleStageLayout = useStableEvent(
    (stage: DevWorkflowStage, layout: { x: number; width: number }) => {
      chipLayoutsRef.current[stage] = layout;
      if (workflow?.stage === stage) scrollCurrentIntoView();
    },
  );
  const handleRailLayout = useStableEvent((event: LayoutChangeEvent) => {
    railWidthRef.current = event.nativeEvent.layout.width;
    scrollCurrentIntoView();
  });

  const inspectStage = useStableEvent((stage: DevWorkflowStage) => {
    setInspect((current) => (current === stage ? null : stage));
  });
  const closeInspect = useStableEvent(() => {
    restoreInspectFocusRef.current = inspect;
    setInspect(null);
  });
  const toggleCollapsed = useStableEvent(() => {
    const next = !collapsed;
    collapseTouchedRef.current = true;
    restoreToggleFocusRef.current = true;
    setCollapseState({ key, collapsed: next });
    if (next) setInspect(null);
    void rememberWorkflowCollapsed(serverId, agentId, next);
  });

  if (!workflow) return null;
  const displayedPlan = workflow.proposalPlan ?? workflow.plan;
  const inspecting = collapsed ? null : inspectBody(t, workflow, inspect);
  const currentIndex = DEV_WORKFLOW_STAGES.indexOf(workflow.stage);
  const currentLabel = stageLabel(t, workflow.stage, compact);
  const progress = t("agentStream.workflow.progress", {
    current: currentIndex + 1,
    total: DEV_WORKFLOW_STAGES.length,
  });
  const { badge, detailHint, accented, expandLabel } = workflowRailCopy(
    t,
    workflow,
    progress,
    currentLabel,
  );

  if (collapsed) {
    return (
      <View style={styles.wrapMin} testID="dev-workflow-rail" dataSet={CHAT_COLUMN_RAIL_DATASET}>
        <PressHighlight
          ref={toggleRef}
          onPress={toggleCollapsed}
          accessibilityRole="button"
          accessibilityLabel={expandLabel}
          accessibilityState={COLLAPSED_ACCESSIBILITY_STATE}
          style={[styles.mini, accented && styles.miniNeed]}
          testID="dev-workflow-toggle"
        >
          <View style={[styles.dot, styles.dot_current]} />
          <Text style={styles.progress}>{progress}</Text>
          <Text style={styles.miniLabel} numberOfLines={1}>
            {currentLabel}
          </Text>
          {badge ? (
            <Text style={styles.badge} testID="dev-workflow-needs-you">
              {badge}
            </Text>
          ) : null}
        </PressHighlight>
      </View>
    );
  }

  return (
    <View style={styles.wrap} testID="dev-workflow-rail" dataSet={CHAT_COLUMN_RAIL_DATASET}>
      <View style={styles.head}>
        <Text style={styles.headTitle}>{t("agentStream.workflow.rail")}</Text>
        <PressHighlight
          ref={toggleRef}
          onPress={toggleCollapsed}
          accessibilityRole="button"
          accessibilityLabel={t("agentStream.workflow.collapse")}
          accessibilityState={EXPANDED_ACCESSIBILITY_STATE}
          style={styles.shrink}
          testID="dev-workflow-toggle"
        >
          <Text style={styles.shrinkLabel}>{t("agentStream.workflow.collapse")}</Text>
        </PressHighlight>
      </View>
      <ScrollView
        style={[styles.expandedScroll, compact && styles.expandedScrollCompact]}
        contentContainerStyle={styles.expanded}
        keyboardShouldPersistTaps="handled"
        nestedScrollEnabled
        showsVerticalScrollIndicator={false}
        testID="dev-workflow-expanded"
      >
        <ScrollView
          ref={railRef}
          horizontal
          nestedScrollEnabled
          onLayout={handleRailLayout}
          testID="dev-workflow-rail-scroll"
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.rail}
          accessibilityRole="tablist"
          accessibilityLabel={t("agentStream.workflow.rail")}
        >
          {DEV_WORKFLOW_STAGES.map((stage, index) => (
            <StageChip
              key={stage}
              ref={stageRefSetters[stage]}
              index={index}
              stage={stage}
              compact={compact}
              state={stageState(stage, workflow.stage, workflow.skipped)}
              selected={inspect === stage}
              onInspect={inspectStage}
              onLayout={handleStageLayout}
            />
          ))}
        </ScrollView>
        {detailHint ? <Text style={styles.need}>{detailHint}</Text> : null}
        {inspecting ? (
          <View style={styles.inspect} testID="dev-workflow-inspect">
            <View style={styles.inspectHead}>
              <Text style={styles.inspectTitle}>
                {inspect ? stageLabel(t, inspect, compact) : ""}
              </Text>
              <PressHighlight
                onPress={closeInspect}
                accessibilityRole="button"
                accessibilityLabel={t("agentStream.workflow.closeInspect")}
              >
                <Text style={styles.inspectClose}>{t("agentStream.workflow.closeInspect")}</Text>
              </PressHighlight>
            </View>
            <Text style={styles.inspectBody}>{inspecting}</Text>
          </View>
        ) : null}
        {displayedPlan ? (
          <PlanCard
            title={t("agentStream.workflow.pinnedPlan")}
            text={displayedPlan}
            defaultExpanded={false}
            disableOuterSpacing
            testID="dev-workflow-pinned-plan"
          />
        ) : null}
      </ScrollView>
    </View>
  );
}

interface StageChipProps {
  index: number;
  stage: DevWorkflowStage;
  compact: boolean;
  state: "done" | "current" | "todo" | "skipped";
  selected: boolean;
  onInspect: (stage: DevWorkflowStage) => void;
  onLayout?: (stage: DevWorkflowStage, layout: { x: number; width: number }) => void;
}

const StageChip = forwardRef<View, StageChipProps>(function StageChip(
  { index, stage, compact, state, selected, onInspect, onLayout },
  ref,
) {
  const { t } = useTranslation();
  const handlePress = useStableEvent(() => onInspect(stage));
  const handleLayout = useStableEvent((event: LayoutChangeEvent) => {
    onLayout?.(stage, {
      x: event.nativeEvent.layout.x,
      width: event.nativeEvent.layout.width,
    });
  });
  const accessibilityState = useMemo(() => ({ selected }), [selected]);
  const label = stageLabel(t, stage, compact);
  let accessibilityLabel = label;
  if (state === "current") {
    accessibilityLabel = `${label} · ${t("agentStream.workflow.progress", {
      current: index + 1,
      total: DEV_WORKFLOW_STAGES.length,
    })}`;
  } else if (state === "skipped") {
    accessibilityLabel = `${label} · ${t("agentStream.workflow.skipped")}`;
  } else if (state === "done") {
    accessibilityLabel = `✓ ${label}`;
  }
  return (
    <PressHighlight
      ref={ref}
      onLayout={handleLayout}
      onPress={handlePress}
      accessibilityRole="tab"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={accessibilityState}
      style={[
        styles.chip,
        state === "current" && styles.chipCurrent,
        state === "done" && styles.chipDone,
        selected && styles.chipSelected,
      ]}
      testID={`dev-workflow-stage-${stage}`}
    >
      <Text style={[styles.chipIndex, state === "current" && styles.chipIndexCurrent]}>
        {stageMark(state, index)}
      </Text>
      <Text
        style={[
          styles.chipLabel,
          state === "current" && styles.chipLabelCurrent,
          state === "done" && styles.chipLabelDone,
        ]}
      >
        {state === "skipped" ? t("agentStream.workflow.skipped") : label}
      </Text>
    </PressHighlight>
  );
});

const styles = StyleSheet.create((theme) => ({
  wrap: {
    paddingHorizontal: theme.spacing[2],
    paddingBottom: theme.spacing[1],
  },
  wrapMin: {
    paddingHorizontal: theme.spacing[2],
    paddingBottom: theme.spacing[1],
    alignItems: "flex-end",
  },
  mini: {
    maxWidth: "100%",
    minHeight: 26,
    paddingHorizontal: theme.spacing[2],
    borderRadius: theme.borderRadius.full,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface1,
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
  },
  miniNeed: {
    borderColor: theme.colors.accent,
  },
  miniLabel: {
    maxWidth: 120,
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
  },
  head: {
    minHeight: 26,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.spacing[2],
  },
  headTitle: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  shrink: {
    minHeight: 26,
    paddingHorizontal: theme.spacing[2],
    borderRadius: theme.borderRadius.full,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface1,
    justifyContent: "center",
  },
  shrinkLabel: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  dot: {
    width: 6,
    height: 6,
    borderRadius: theme.borderRadius.full,
    backgroundColor: theme.colors.border,
  },
  dot_current: {
    width: 8,
    height: 8,
    backgroundColor: theme.colors.accent,
  },
  progress: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  badge: {
    color: theme.colors.accent,
    fontSize: theme.fontSize.sm,
  },
  expandedScroll: {
    maxHeight: 280,
    flexShrink: 1,
    marginTop: theme.spacing[1],
  },
  expandedScrollCompact: {
    maxHeight: 200,
  },
  expanded: {
    gap: theme.spacing[1],
  },
  rail: {
    gap: theme.spacing[1],
  },
  chip: {
    minHeight: 26,
    paddingHorizontal: theme.spacing[2],
    borderRadius: 999,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface1,
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
  },
  chipCurrent: {
    backgroundColor: theme.colors.surface2,
    borderColor: theme.colors.accent,
  },
  chipDone: {
    borderColor: theme.colors.border,
  },
  chipSelected: {
    backgroundColor: theme.colors.surface2,
  },
  chipIndex: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  chipIndexCurrent: {
    color: theme.colors.accent,
  },
  chipLabel: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  chipLabelCurrent: {
    color: theme.colors.foreground,
  },
  chipLabelDone: {
    color: theme.colors.accent,
  },
  need: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    paddingHorizontal: theme.spacing[1],
  },
  inspect: {
    padding: theme.spacing[2],
    borderRadius: theme.borderRadius.md,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface1,
    gap: theme.spacing[1],
  },
  inspectHead: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
  },
  inspectTitle: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
  },
  inspectClose: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  inspectBody: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
}));
