import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  PERSONAL_MAC_UPDATE_NONCE_FLAG,
  PERSONAL_MAC_UPDATE_RECEIPT_FLAG,
  parsePersonalMacUpdateHandoff,
  personalMacUpdateReceiptFileName,
  writePersonalMacUpdateReceipt,
} from "./personal-mac-update-receipt";

const NONCE = "0123456789abcdef0123456789abcdef";
const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function stageReceiptPath(root: string, nonce = NONCE): string {
  return path.join(root, `.paseo-update-stage-8-${nonce}`, personalMacUpdateReceiptFileName(nonce));
}

describe("personal Mac update launch receipt", () => {
  it("parses the helper nonce and receipt flags", () => {
    const receiptPath = stageReceiptPath("/tmp/paseo");
    expect(
      parsePersonalMacUpdateHandoff([
        "/Applications/Paseo.app/Contents/MacOS/Paseo",
        `${PERSONAL_MAC_UPDATE_NONCE_FLAG}${NONCE}`,
        `${PERSONAL_MAC_UPDATE_RECEIPT_FLAG}${receiptPath}`,
      ]),
    ).toEqual({ nonce: NONCE, receiptPath });
  });

  it("rejects malformed nonces and receipt paths outside the update stage", () => {
    expect(
      parsePersonalMacUpdateHandoff([
        `${PERSONAL_MAC_UPDATE_NONCE_FLAG}not-a-nonce`,
        `${PERSONAL_MAC_UPDATE_RECEIPT_FLAG}${stageReceiptPath("/tmp/paseo")}`,
      ]),
    ).toBeNull();
    expect(
      parsePersonalMacUpdateHandoff([
        `${PERSONAL_MAC_UPDATE_NONCE_FLAG}${NONCE}`,
        `${PERSONAL_MAC_UPDATE_RECEIPT_FLAG}${path.join("/tmp/paseo", "receipt.json")}`,
      ]),
    ).toBeNull();
    expect(
      parsePersonalMacUpdateHandoff([
        `${PERSONAL_MAC_UPDATE_NONCE_FLAG}${NONCE}`,
        `${PERSONAL_MAC_UPDATE_RECEIPT_FLAG}${path.join(
          "/tmp/paseo",
          `.paseo-update-stage-8-${"f".repeat(32)}`,
          personalMacUpdateReceiptFileName(NONCE),
        )}`,
      ]),
    ).toBeNull();
  });

  it("writes an atomic ready receipt with the matching nonce", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "paseo-mac-receipt-"));
    tempDirs.push(root);
    const receiptPath = stageReceiptPath(root);
    const stageDir = path.dirname(receiptPath);
    await mkdir(stageDir, { recursive: true, mode: 0o700 });

    await expect(
      writePersonalMacUpdateReceipt({
        argv: [
          `${PERSONAL_MAC_UPDATE_NONCE_FLAG}${NONCE}`,
          `${PERSONAL_MAC_UPDATE_RECEIPT_FLAG}${receiptPath}`,
        ],
        version: "0.22.1-mx.8",
        pid: 4242,
        now: () => new Date("2026-12-23T01:02:03.000Z"),
      }),
    ).resolves.toBe(true);

    expect(JSON.parse(readFileSync(receiptPath, "utf8"))).toEqual({
      nonce: NONCE,
      status: "ready",
      version: "0.22.1-mx.8",
      pid: 4242,
      at: "2026-12-23T01:02:03.000Z",
    });
  });

  it("does nothing when launched without update flags", async () => {
    await expect(
      writePersonalMacUpdateReceipt({
        argv: ["/Applications/Paseo.app/Contents/MacOS/Paseo"],
        version: "0.22.1-mx.8",
        pid: 4242,
      }),
    ).resolves.toBe(false);
  });
});
