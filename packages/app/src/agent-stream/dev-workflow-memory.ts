import AsyncStorage from "@react-native-async-storage/async-storage";
import {
  DEV_WORKFLOW_STAGES,
  workflowNeedsYou,
  type DevWorkflowStage,
  type DevWorkflowState,
} from "./dev-workflow";

const STORE_PREFIX = "@paseo:dev-workflow:";
const COLLAPSED_PREFIX = "@paseo:dev-workflow-collapsed:";

interface StoredWorkflow {
  stage: DevWorkflowStage;
  plan: string | null;
  needsYou?: boolean;
  skipped: DevWorkflowStage[];
  notes: Partial<Record<DevWorkflowStage, string>>;
  rewindKey?: string | null;
}

function storeKey(serverId: string, agentId: string): string {
  return `${STORE_PREFIX}${serverId}:${agentId}`;
}

function collapsedKey(serverId: string, agentId: string): string {
  return `${COLLAPSED_PREFIX}${serverId}:${agentId}`;
}

function isStage(value: unknown): value is DevWorkflowStage {
  return typeof value === "string" && (DEV_WORKFLOW_STAGES as readonly string[]).includes(value);
}

export async function readRememberedWorkflow(
  serverId: string,
  agentId: string,
  rewindKey?: string | null,
): Promise<DevWorkflowState | null> {
  let raw: string | null;
  try {
    raw = await AsyncStorage.getItem(storeKey(serverId, agentId));
  } catch {
    return null;
  }
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const stored = parsed as StoredWorkflow;
  if (!isStage(stored.stage)) return null;
  if (rewindKey !== undefined && (stored.rewindKey ?? null) !== rewindKey) return null;
  const notes: Partial<Record<DevWorkflowStage, string>> = {};
  if (stored.notes && typeof stored.notes === "object" && !Array.isArray(stored.notes)) {
    for (const stage of DEV_WORKFLOW_STAGES) {
      const value = (stored.notes as Record<string, unknown>)[stage];
      if (typeof value === "string") notes[stage] = value;
    }
  }
  return {
    stage: stored.stage,
    plan: typeof stored.plan === "string" ? stored.plan : null,
    pendingPlan: false,
    needsYou:
      typeof stored.needsYou === "boolean"
        ? stored.needsYou
        : workflowNeedsYou(stored.stage, false),
    skipped: Array.isArray(stored.skipped) ? stored.skipped.filter(isStage) : [],
    notes,
  };
}

export async function rememberWorkflow(
  serverId: string,
  agentId: string,
  workflow: DevWorkflowState,
  rewindKey: string | null = null,
): Promise<void> {
  const stored: StoredWorkflow = {
    stage: workflow.stage,
    plan: workflow.pendingPlan ? null : workflow.plan,
    needsYou: workflow.needsYou,
    skipped: [...workflow.skipped],
    notes: workflow.notes,
    rewindKey,
  };
  try {
    await AsyncStorage.setItem(storeKey(serverId, agentId), JSON.stringify(stored));
  } catch {
    // A persisted fallback is best-effort; the live timeline remains usable without it.
  }
}

export async function forgetWorkflow(serverId: string, agentId: string): Promise<void> {
  try {
    await AsyncStorage.removeItem(storeKey(serverId, agentId));
  } catch {
    // Best-effort cleanup.
  }
}

export async function readWorkflowCollapsed(serverId: string, agentId: string): Promise<boolean> {
  try {
    const raw = await AsyncStorage.getItem(collapsedKey(serverId, agentId));
    return raw !== "0";
  } catch {
    return true;
  }
}

export async function rememberWorkflowCollapsed(
  serverId: string,
  agentId: string,
  collapsed: boolean,
): Promise<void> {
  try {
    await AsyncStorage.setItem(collapsedKey(serverId, agentId), collapsed ? "1" : "0");
  } catch {
    // Best-effort preference persistence.
  }
}
