import { rename, writeFile } from "node:fs/promises";
import path from "node:path";

export const PERSONAL_MAC_UPDATE_NONCE_FLAG = "--paseo-update-nonce=";
export const PERSONAL_MAC_UPDATE_RECEIPT_FLAG = "--paseo-update-receipt=";
export const PERSONAL_MAC_UPDATE_NONCE_PATTERN = /^[0-9a-f]{32}$/;

export interface PersonalMacUpdateHandoff {
  nonce: string;
  receiptPath: string;
}

export function personalMacUpdateReceiptFileName(nonce: string): string {
  return `receipt-${nonce}.json`;
}

export function parsePersonalMacUpdateHandoff(
  argv: readonly string[],
): PersonalMacUpdateHandoff | null {
  let nonce: string | null = null;
  let receiptPath: string | null = null;

  for (const arg of argv) {
    if (arg.startsWith(PERSONAL_MAC_UPDATE_NONCE_FLAG)) {
      nonce = arg.slice(PERSONAL_MAC_UPDATE_NONCE_FLAG.length);
    } else if (arg.startsWith(PERSONAL_MAC_UPDATE_RECEIPT_FLAG)) {
      receiptPath = arg.slice(PERSONAL_MAC_UPDATE_RECEIPT_FLAG.length);
    }
  }

  if (!nonce || !receiptPath) return null;
  if (!PERSONAL_MAC_UPDATE_NONCE_PATTERN.test(nonce)) return null;
  if (!path.isAbsolute(receiptPath)) return null;
  if (path.basename(receiptPath) !== personalMacUpdateReceiptFileName(nonce)) return null;

  const stageDir = path.basename(path.dirname(receiptPath));
  if (!stageDir.startsWith(".paseo-update-stage-") || !stageDir.endsWith(`-${nonce}`)) {
    return null;
  }

  return { nonce, receiptPath };
}

export async function writePersonalMacUpdateReceipt({
  argv,
  version,
  pid,
  now = () => new Date(),
}: {
  argv: readonly string[];
  version: string;
  pid: number;
  now?: () => Date;
}): Promise<boolean> {
  const handoff = parsePersonalMacUpdateHandoff(argv);
  if (!handoff) return false;

  const payload = JSON.stringify({
    nonce: handoff.nonce,
    status: "ready",
    version,
    pid,
    at: now().toISOString(),
  });
  const temporaryPath = `${handoff.receiptPath}.tmp`;
  await writeFile(temporaryPath, payload, { mode: 0o600 });
  await rename(temporaryPath, handoff.receiptPath);
  return true;
}
