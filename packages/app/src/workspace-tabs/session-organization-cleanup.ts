import { organizedAgentIds, type SessionOrganization } from "./session-organization";

export interface GhostCleanupProbeResult {
  deleted: string[];
  existing: string[];
  failed: string[];
}

/**
 * Only these conditions allow removing member ids: the host directory is authoritatively
 * hydrated, we are connected, the feature is supported, and the record is readable.
 */
export function canCleanupDeletedOrganizedAgents(input: {
  supported: boolean;
  repairRequired: boolean;
  hasHydratedAgents: boolean;
  connected: boolean;
}): boolean {
  return input.supported && !input.repairRequired && input.hasHydratedAgents && input.connected;
}

/**
 * Organized ids absent from the hydrated directory and not already confirmed to exist. Absence
 * from a partial page or while offline never reaches this function.
 */
export function ghostCleanupCandidates(input: {
  state: SessionOrganization;
  knownAgentIds: ReadonlySet<string>;
  confirmedExistingIds: ReadonlySet<string>;
}): string[] {
  return organizedAgentIds(input.state).filter(
    (id) => !input.knownAgentIds.has(id) && !input.confirmedExistingIds.has(id),
  );
}

/**
 * Asks the host about every candidate. Only a null response means the agent is gone; fetch errors
 * keep the member so a transient failure or offline moment can never delete organization data.
 */
export async function probeGhostSessionIds(input: {
  candidateIds: readonly string[];
  fetchAgent: (agentId: string) => Promise<unknown | null>;
}): Promise<GhostCleanupProbeResult> {
  const results = await Promise.all(
    input.candidateIds.map(async (id) => {
      try {
        const existing = await input.fetchAgent(id);
        return { id, status: existing ? ("existing" as const) : ("deleted" as const) };
      } catch {
        return { id, status: "failed" as const };
      }
    }),
  );
  return {
    deleted: results.filter(({ status }) => status === "deleted").map(({ id }) => id),
    existing: results.filter(({ status }) => status === "existing").map(({ id }) => id),
    failed: results.filter(({ status }) => status === "failed").map(({ id }) => id),
  };
}
