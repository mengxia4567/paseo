import AsyncStorage from "@react-native-async-storage/async-storage";
import {
  DEV_WORKFLOW_STAGES,
  workflowNeedsYou,
  type DevWorkflowCursor,
  type DevWorkflowStage,
  type DevWorkflowState,
} from "./dev-workflow";

const STORE_PREFIX = "@paseo:dev-workflow:";
const COLLAPSED_PREFIX = "@paseo:dev-workflow-collapsed:";

export interface WorkflowHistoryMark {
  epoch?: string | null;
  rewindKey?: string | null;
}

interface StoredWorkflow {
  stage: DevWorkflowStage;
  plan: string | null;
  needsYou?: boolean;
  skipped: DevWorkflowStage[];
  seen?: DevWorkflowStage[];
  notes: Partial<Record<DevWorkflowStage, string>>;
  cursor?: DevWorkflowCursor | null;
  taskStartCursor?: DevWorkflowCursor | null;
  taskStartId?: string | null;
  epoch?: string | null;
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

function uniqueStages(values: readonly DevWorkflowStage[]): DevWorkflowStage[] {
  const stages = new Set(values);
  return DEV_WORKFLOW_STAGES.filter((stage) => stages.has(stage));
}

function readCursor(value: unknown): DevWorkflowCursor | null {
  if (!value || typeof value !== "object") return null;
  const cursor = value as Partial<DevWorkflowCursor>;
  if (typeof cursor.epoch !== "string" || typeof cursor.seq !== "number") return null;
  return {
    epoch: cursor.epoch,
    seq: cursor.seq,
    anchorSeq: typeof cursor.anchorSeq === "number" ? cursor.anchorSeq : cursor.seq,
  };
}

function readNotes(value: unknown): Partial<Record<DevWorkflowStage, string>> {
  const notes: Partial<Record<DevWorkflowStage, string>> = {};
  if (!value || typeof value !== "object" || Array.isArray(value)) return notes;
  for (const stage of DEV_WORKFLOW_STAGES) {
    const note = (value as Record<string, unknown>)[stage];
    if (typeof note === "string") notes[stage] = note;
  }
  return notes;
}

function readSeen(stored: StoredWorkflow, notes: Partial<Record<DevWorkflowStage, string>>) {
  if (Array.isArray(stored.seen)) return uniqueStages(stored.seen.filter(isStage));
  const fallback = new Set<DevWorkflowStage>([stored.stage]);
  for (const stage of DEV_WORKFLOW_STAGES) {
    if (notes[stage] !== undefined) fallback.add(stage);
  }
  return DEV_WORKFLOW_STAGES.filter((stage) => fallback.has(stage));
}

export async function readRememberedWorkflow(
  serverId: string,
  agentId: string,
  history: WorkflowHistoryMark = {},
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
  if (history.rewindKey !== undefined && (stored.rewindKey ?? null) !== history.rewindKey) {
    return null;
  }
  if (
    history.epoch != null &&
    typeof stored.epoch === "string" &&
    stored.epoch.length > 0 &&
    stored.epoch !== history.epoch
  ) {
    return null;
  }
  const notes = readNotes(stored.notes);
  return {
    stage: stored.stage,
    plan: typeof stored.plan === "string" ? stored.plan : null,
    proposalPlan: null,
    pendingPlan: false,
    needsYou:
      typeof stored.needsYou === "boolean"
        ? stored.needsYou
        : workflowNeedsYou(stored.stage, false),
    skipped: Array.isArray(stored.skipped) ? uniqueStages(stored.skipped.filter(isStage)) : [],
    seen: readSeen(stored, notes),
    notes,
    cursor: readCursor(stored.cursor),
    taskStartCursor: readCursor(stored.taskStartCursor),
    taskStartId: typeof stored.taskStartId === "string" ? stored.taskStartId : null,
  };
}

export async function rememberWorkflow(
  serverId: string,
  agentId: string,
  workflow: DevWorkflowState,
  history: WorkflowHistoryMark = {},
): Promise<void> {
  const stored: StoredWorkflow = {
    stage: workflow.stage,
    plan: workflow.plan,
    needsYou: workflow.needsYou,
    skipped: [...workflow.skipped],
    seen: [...workflow.seen],
    notes: workflow.notes,
    cursor: workflow.cursor,
    taskStartCursor: workflow.taskStartCursor,
    taskStartId: workflow.taskStartId,
    epoch: history.epoch ?? null,
    rewindKey: history.rewindKey ?? null,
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
