import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { chmod, rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";

const FILE_NAME = "local-credential";

export async function writeLocalCredential(home: string): Promise<string> {
  const token = randomBytes(32).toString("base64url");
  const temporary = join(home, `${FILE_NAME}.${randomUUID()}.tmp`);
  try {
    await writeFile(temporary, `${token}\n`, { mode: 0o600, flag: "wx" });
    await chmod(temporary, 0o600);
    await rename(temporary, join(home, FILE_NAME));
    return token;
  } finally {
    await unlink(temporary).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
    });
  }
}

export async function deleteLocalCredential(home: string): Promise<void> {
  await unlink(join(home, FILE_NAME)).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
  });
}

export function matchesLocalCredential(expected: string, candidate: string): boolean {
  const actual = Buffer.from(candidate);
  const reference = Buffer.from(expected);
  return actual.length === reference.length && timingSafeEqual(actual, reference);
}
