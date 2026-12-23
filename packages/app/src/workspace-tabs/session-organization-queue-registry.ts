import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import type { JsonValue } from "@getpaseo/protocol/agent-types";
import { SESSION_ORGANIZATION_KEY } from "./session-organization";
import { SessionOrganizationQueue } from "./session-organization-queue";

export interface OrganizationQueueRuntime {
  client: DaemonClient | null;
  workspaceId: string;
  getRaw: () => unknown;
  onError: (error: unknown) => void;
}

const queueRuntimes = new Map<string, OrganizationQueueRuntime>();
const organizationQueues = new Map<string, SessionOrganizationQueue>();

export function setOrganizationQueueRuntime(
  workspaceKey: string,
  runtime: OrganizationQueueRuntime,
): void {
  queueRuntimes.set(workspaceKey, runtime);
}

export function getOrganizationQueue(workspaceKey: string): SessionOrganizationQueue {
  const existing = organizationQueues.get(workspaceKey);
  if (existing) return existing;
  const queue = new SessionOrganizationQueue({
    readRaw: () => queueRuntimes.get(workspaceKey)?.getRaw() ?? null,
    fetchRaw: async () => {
      const runtime = queueRuntimes.get(workspaceKey);
      if (!runtime?.client) throw new Error("Host disconnected");
      const workspace = await runtime.client.fetchWorkspace(runtime.workspaceId);
      return workspace?.metadata?.[SESSION_ORGANIZATION_KEY] ?? null;
    },
    write: async (next, expected) => {
      const runtime = queueRuntimes.get(workspaceKey);
      if (!runtime?.client) throw new Error("Host disconnected");
      const metadata = await runtime.client.setWorkspaceMetadata(
        runtime.workspaceId,
        { [SESSION_ORGANIZATION_KEY]: next as unknown as JsonValue },
        undefined,
        { [SESSION_ORGANIZATION_KEY]: (expected ?? null) as JsonValue },
      );
      return metadata[SESSION_ORGANIZATION_KEY] ?? null;
    },
    onError: (error) => queueRuntimes.get(workspaceKey)?.onError(error),
  });
  organizationQueues.set(workspaceKey, queue);
  return queue;
}

/** Drops the per-workspace queue when the workspace is purged. */
export function resetWorkspaceSessionOrganizationQueue(workspaceKey: string): void {
  organizationQueues.get(workspaceKey)?.dispose();
  organizationQueues.delete(workspaceKey);
  queueRuntimes.delete(workspaceKey);
}
