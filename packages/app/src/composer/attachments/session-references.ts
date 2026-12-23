import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import type { ComposerAttachment } from "@/attachments/types";
import { sessionReferenceWorkspaceId } from "@/composer/session-mention";
import { i18n } from "@/i18n/i18next";

const SESSION_REFERENCE_ERROR_KEYS: Readonly<Record<string, string>> = {
  not_found: "workspace.sessionOrganization.referenceNotFound",
  archived: "workspace.sessionOrganization.referenceArchived",
  child: "workspace.sessionOrganization.referenceChild",
  background: "workspace.sessionOrganization.referenceBackground",
  internal: "workspace.sessionOrganization.referenceInternal",
  workspace_mismatch: "workspace.sessionOrganization.referenceWorkspaceMismatch",
};

/** Machine-readable reason from a fork-context response; old daemons omit it. */
export function readSessionReferenceErrorCode(error: unknown): string | null {
  if (!error || typeof error !== "object") return null;
  const candidate = error as { errorCode?: unknown; code?: unknown };
  let value: string | null = null;
  if (typeof candidate.errorCode === "string") value = candidate.errorCode;
  else if (typeof candidate.code === "string") value = candidate.code;
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

/**
 * Known codes get actionable localized copy. Unknown codes and old daemons without a code use the
 * generic message, so internal paths/details from the server never reach the UI.
 */
export function sessionReferenceFailureKey(error: unknown): string {
  const code = readSessionReferenceErrorCode(error);
  return (
    (code && SESSION_REFERENCE_ERROR_KEYS[code]) ||
    "workspace.sessionOrganization.referenceUnavailable"
  );
}

function createSessionReferenceError(name: string, error: unknown): Error {
  const code = readSessionReferenceErrorCode(error);
  const localized = new Error(i18n.t(sessionReferenceFailureKey(error), { name }));
  return Object.assign(localized, {
    cause: error,
    ...(code ? { errorCode: code } : {}),
  });
}

export async function resolveWorkspaceSessionAttachments(
  attachments: ComposerAttachment[],
  client: Pick<DaemonClient, "buildAgentForkContext"> | null,
  workspaceId: string | null | undefined,
): Promise<ComposerAttachment[]> {
  if (!attachments.some(({ kind }) => kind === "workspace_session")) return attachments;
  if (!client || !workspaceId) throw new Error(i18n.t("workspace.terminal.hostDisconnected"));
  return Promise.all(
    attachments.map(async (item): Promise<ComposerAttachment> => {
      if (item.kind !== "workspace_session") return item;
      try {
        const context = await client.buildAgentForkContext(item.agentId, {
          referenceWorkspaceId: sessionReferenceWorkspaceId(item.workspaceId, workspaceId),
        });
        if (!context.attachment) throw new Error("Missing session context");
        return {
          kind: "agent_attachment",
          attachment: { ...context.attachment, title: `@${item.title}` },
        };
      } catch (error) {
        throw createSessionReferenceError(item.title, error);
      }
    }),
  );
}
