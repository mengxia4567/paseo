import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import type { ComposerAttachment } from "@/attachments/types";
import { sessionReferenceWorkspaceId } from "@/composer/session-mention";
import { i18n } from "@/i18n/i18next";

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
      } catch {
        throw new Error(
          i18n.t("workspace.sessionOrganization.referenceUnavailable", { name: item.title }),
        );
      }
    }),
  );
}
