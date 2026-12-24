import { useEffect, useMemo, useState } from "react";
import { ScrollView, Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet } from "react-native-unistyles";
import { useShallow } from "zustand/shallow";
import { PlanCard } from "@/components/plan-card";
import { PressHighlight } from "@/components/ui/press-highlight";
import { CHAT_COLUMN_RAIL_DATASET } from "@/chat-rail";
import { useIsCompactFormFactor } from "@/constants/layout";
import { useStableEvent } from "@/hooks/use-stable-event";
import { useAgentStreamTail } from "@/agent-stream/use-agent-stream-tail";
import { useSessionStore } from "@/stores/session-store";
import type { PendingPermission } from "@/types/shared";
import {
  DEV_WORKFLOW_STAGES,
  readDevWorkflow,
  type DevWorkflowStage,
  type DevWorkflowState,
} from "./dev-workflow";
import { readRememberedWorkflow, rememberWorkflow } from "./dev-workflow-memory";

const EMPTY_PERMISSIONS: PendingPermission[] = [];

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
  return t("agentStream.workflow.inspectEmpty");
}

export function DevWorkflowRail({ serverId, agentId }: { serverId: string; agentId: string }) {
  const { t } = useTranslation();
  const compact = useIsCompactFormFactor();
  const streamItems = useAgentStreamTail(serverId, agentId);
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
  const live = useMemo(
    () => readDevWorkflow(streamItems ?? [], permissions),
    [permissions, streamItems],
  );
  const [remembered, setRemembered] = useState<DevWorkflowState | null>(null);
  const [planOpen, setPlanOpen] = useState(true);
  const [inspect, setInspect] = useState<DevWorkflowStage | null>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const saved = await readRememberedWorkflow(serverId, agentId);
      if (!cancelled) setRemembered(saved);
    })();
    return () => {
      cancelled = true;
    };
  }, [agentId, serverId]);

  useEffect(() => {
    if (!live) return;
    setRemembered(live);
    void rememberWorkflow(serverId, agentId, live);
  }, [agentId, live, serverId]);

  const inspectStage = useStableEvent((stage: DevWorkflowStage) => {
    setInspect((current) => (current === stage ? null : stage));
  });
  const closeInspect = useStableEvent(() => setInspect(null));
  const togglePlan = useStableEvent(() => setPlanOpen((open) => !open));

  const workflow = live ?? remembered;
  if (!workflow) return null;
  const inspecting = inspectBody(t, workflow, inspect);

  return (
    <View style={styles.wrap} testID="dev-workflow-rail" dataSet={CHAT_COLUMN_RAIL_DATASET}>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.rail}
        accessibilityRole="tablist"
        accessibilityLabel={t("agentStream.workflow.rail")}
      >
        {DEV_WORKFLOW_STAGES.map((stage, index) => (
          <StageChip
            key={stage}
            index={index}
            stage={stage}
            compact={compact}
            state={stageState(stage, workflow.stage, workflow.skipped)}
            selected={inspect === stage}
            onInspect={inspectStage}
          />
        ))}
      </ScrollView>
      {workflow.needsYou ? (
        <Text style={styles.need} testID="dev-workflow-needs-you">
          {workflow.stage === "deploy"
            ? t("agentStream.workflow.deployHint")
            : t("agentStream.workflow.needsYou")}
        </Text>
      ) : null}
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
      {workflow.plan ? (
        <View style={styles.plan}>
          <PressHighlight
            onPress={togglePlan}
            accessibilityRole="button"
            accessibilityLabel={t("agentStream.workflow.pinnedPlan")}
          >
            <Text style={styles.planToggle}>{t("agentStream.workflow.pinnedPlan")}</Text>
          </PressHighlight>
          {planOpen ? (
            <PlanCard
              title={t("agentStream.workflow.pinnedPlan")}
              text={workflow.plan}
              disableOuterSpacing
              testID="dev-workflow-pinned-plan"
            />
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

function StageChip({
  index,
  stage,
  compact,
  state,
  selected,
  onInspect,
}: {
  index: number;
  stage: DevWorkflowStage;
  compact: boolean;
  state: "done" | "current" | "todo" | "skipped";
  selected: boolean;
  onInspect: (stage: DevWorkflowStage) => void;
}) {
  const { t } = useTranslation();
  const handlePress = useStableEvent(() => onInspect(stage));
  const accessibilityState = useMemo(
    () => ({ selected: selected || state === "current" }),
    [selected, state],
  );
  return (
    <PressHighlight
      onPress={handlePress}
      accessibilityRole="tab"
      accessibilityState={accessibilityState}
      style={[
        styles.chip,
        state === "current" && styles.chipCurrent,
        state === "done" && styles.chipDone,
        selected && styles.chipSelected,
      ]}
      testID={`dev-workflow-stage-${stage}`}
    >
      <Text style={styles.chipIndex}>{stageMark(state, index)}</Text>
      <Text
        style={[
          styles.chipLabel,
          state === "current" && styles.chipLabelCurrent,
          state === "done" && styles.chipLabelDone,
        ]}
      >
        {state === "skipped" ? t("agentStream.workflow.skipped") : stageLabel(t, stage, compact)}
      </Text>
    </PressHighlight>
  );
}

const styles = StyleSheet.create((theme) => ({
  wrap: {
    gap: theme.spacing[2],
    paddingBottom: theme.spacing[2],
  },
  rail: {
    gap: theme.spacing[1],
    paddingHorizontal: theme.spacing[1],
  },
  chip: {
    minHeight: 28,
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
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    paddingHorizontal: theme.spacing[2],
    paddingVertical: theme.spacing[1],
    borderRadius: theme.borderRadius.md,
    backgroundColor: theme.colors.surface2,
  },
  inspect: {
    marginHorizontal: theme.spacing[1],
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
  plan: {
    gap: theme.spacing[1],
  },
  planToggle: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    paddingHorizontal: theme.spacing[1],
  },
}));
