import AsyncStorage from "@react-native-async-storage/async-storage";
import {
  DEV_WORKFLOW_STAGES,
  workflowNeedsYou,
  type DevWorkflowStage,
  type DevWorkflowState,
} from "./dev-workflow";

const STORE_PREFIX = "@paseo:dev-workflow:";

interface StoredWorkflow {
  stage: DevWorkflowStage;
  plan: string | null;
  skipped: DevWorkflowStage[];
  notes: Partial<Record<DevWorkflowStage, string>>;
}

function storeKey(serverId: string, agentId: string): string {
  return `${STORE_PREFIX}${serverId}:${agentId}`;
}

function isStage(value: unknown): value is DevWorkflowStage {
  return typeof value === "string" && (DEV_WORKFLOW_STAGES as readonly string[]).includes(value);
}

export async function readRememberedWorkflow(
  serverId: string,
  agentId: string,
): Promise<DevWorkflowState | null> {
  const raw = await AsyncStorage.getItem(storeKey(serverId, agentId));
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
  return {
    stage: stored.stage,
    plan: typeof stored.plan === "string" ? stored.plan : null,
    needsYou: workflowNeedsYou(stored.stage, false),
    skipped: Array.isArray(stored.skipped) ? stored.skipped.filter(isStage) : [],
    notes: stored.notes ?? {},
  };
}

export async function rememberWorkflow(
  serverId: string,
  agentId: string,
  workflow: DevWorkflowState,
): Promise<void> {
  const stored: StoredWorkflow = {
    stage: workflow.stage,
    plan: workflow.plan,
    skipped: [...workflow.skipped],
    notes: workflow.notes,
  };
  await AsyncStorage.setItem(storeKey(serverId, agentId), JSON.stringify(stored));
}
