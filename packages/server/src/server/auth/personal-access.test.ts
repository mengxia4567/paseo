import http from "node:http";
import { join } from "node:path";
import { hash } from "bcryptjs";
import express from "express";
import { afterEach, describe, expect, test, vi } from "vitest";

import { openDaemonDatabase, type DaemonDatabase } from "../database/index.js";
import { createTempDir } from "../../test-utils/temp-dir.js";
import { createTestLogger } from "../../test-utils/test-logger.js";
import { DaemonPasswordStore } from "./daemon-password-store.js";
import {
  createPersonalAccess,
  personalAccessSchema,
  resolvePersonalAccessSource,
  type PersonalAccess,
} from "./personal-access.js";

const PUBLIC_ORIGIN = "https://personal.example.test";
const PUBLIC_HOST = new URL(PUBLIC_ORIGIN).host;
const TRUSTED_PROXIES = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1", "10.0.0.2", "10.0.0.3"]);

function trustProxy(address: string): boolean {
  return TRUSTED_PROXIES.has(address);
}

function request(
  port: number,
  path: string,
  init: { method?: string; headers?: Record<string, string>; body?: string } = {},
): Promise<Response> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      `http://127.0.0.1:${port}${path}`,
      {
        method: init.method,
        headers: {
          Host: PUBLIC_HOST,
          "X-Forwarded-Proto": "https",
          ...init.headers,
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
        res.on("end", () => {
          const headers = new Headers();
          for (const [name, value] of Object.entries(res.headers)) {
            if (value !== undefined) headers.set(name, String(value));
          }
          resolve(
            new Response(res.statusCode === 204 ? null : Buffer.concat(chunks), {
              status: res.statusCode ?? 500,
              headers,
            }),
          );
        });
      },
    );
    req.on("error", reject);
    req.end(init.body);
  });
}

describe("resolvePersonalAccessSource", () => {
  test("ignores forwarded headers from an untrusted peer", () => {
    const resolved = resolvePersonalAccessSource({
      peerAddress: "203.0.113.10",
      forwardedFor: "198.51.100.7",
      trustProxy: () => false,
    });
    expect(resolved).toEqual({
      bucket: "203.0.113.10",
      selectedAddress: "203.0.113.10",
      forwardedHops: 0,
      review: null,
    });
  });

  test("walks a trusted comma chain right-to-left and ignores a forged left prefix", () => {
    const resolved = resolvePersonalAccessSource({
      peerAddress: "127.0.0.1",
      forwardedFor: "198.51.100.7, 203.0.113.9, 10.0.0.3, 10.0.0.2",
      trustProxy,
    });
    expect(resolved).toMatchObject({
      bucket: "203.0.113.9",
      selectedAddress: "203.0.113.9",
      forwardedHops: 4,
      review: "multi_hop",
    });
  });

  test("normalizes equivalent IPv6 and IPv4-mapped addresses", () => {
    const expanded = resolvePersonalAccessSource({
      peerAddress: "127.0.0.1",
      forwardedFor: "2001:0db8:0000:0000::1",
      trustProxy,
    });
    const compressed = resolvePersonalAccessSource({
      peerAddress: "127.0.0.1",
      forwardedFor: "2001:db8::1",
      trustProxy,
    });
    expect(expanded.bucket).toBe("2001:db8:0:0::/64");
    expect(compressed.bucket).toBe(expanded.bucket);

    expect(
      resolvePersonalAccessSource({
        peerAddress: "127.0.0.1",
        forwardedFor: "::ffff:192.0.2.128",
        trustProxy,
      }).bucket,
    ).toBe("192.0.2.128");
  });

  test("ignores an invalid client-supplied left prefix when a trusted real address follows it", () => {
    expect(
      resolvePersonalAccessSource({
        peerAddress: "127.0.0.1",
        forwardedFor: "garbage, 203.0.113.9, 10.0.0.3, 10.0.0.2",
        trustProxy,
      }),
    ).toMatchObject({
      bucket: "203.0.113.9",
      selectedAddress: "203.0.113.9",
      forwardedHops: 4,
    });
  });

  test("falls back to the trusted peer for invalid or ambiguous chains", () => {
    expect(
      resolvePersonalAccessSource({
        peerAddress: "127.0.0.1",
        forwardedFor: "203.0.113.9, not-an-ip",
        trustProxy,
      }),
    ).toMatchObject({
      bucket: "127.0.0.1",
      review: "invalid_forwarded_for",
    });
    expect(
      resolvePersonalAccessSource({
        peerAddress: "127.0.0.1",
        forwardedFor: ["203.0.113.9", "198.51.100.7"],
        trustProxy,
      }),
    ).toMatchObject({
      bucket: "127.0.0.1",
      review: "ambiguous_forwarded_for",
    });
  });

  test("uses the left-most trusted address when every forwarded hop is trusted", () => {
    expect(
      resolvePersonalAccessSource({
        peerAddress: "127.0.0.1",
        forwardedFor: "10.0.0.3, 10.0.0.2",
        trustProxy,
      }),
    ).toMatchObject({
      bucket: "10.0.0.3",
      selectedAddress: "10.0.0.3",
      forwardedHops: 2,
      review: "multi_hop",
    });
  });
});

describe("personal access rate limiting", () => {
  let database: DaemonDatabase | null = null;
  let access: PersonalAccess | null = null;
  let server: http.Server | null = null;

  afterEach(async () => {
    access?.close();
    access = null;
    if (server) {
      await new Promise<void>((resolve) => server!.close(() => resolve()));
      server = null;
    }
    database?.close();
    database = null;
  });

  async function launch() {
    const root = await createTempDir("paseo-personal-access-");
    const logger = createTestLogger();
    const warn = vi.fn();
    database = openDaemonDatabase({
      path: join(root, "paseo.db"),
      modules: [personalAccessSchema],
      logger,
    });
    const webPassword = "synthetic-web-password";
    const clientPassword = "synthetic-client-password";
    access = createPersonalAccess({
      settings: {
        publicOrigin: PUBLIC_ORIGIN,
        web: {
          username: "tester",
          passwordHash: await hash(webPassword, 4),
        },
      },
      database,
      passwordStore: new DaemonPasswordStore({
        initialHash: await hash(clientPassword, 4),
      }),
      trustProxy,
      logger: { warn },
    });
    const app = express();
    app.use(access.middleware);
    app.get("/", (_req, res) => res.type("html").send("<html>protected</html>"));
    app.get("/api/status", (_req, res) => res.json({ status: 200 }));
    server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server!.once("listening", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Expected a TCP test port");

    const login = (xff: string, password: string) =>
      request(address.port, "/api/personal-access/login", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: PUBLIC_ORIGIN,
          "X-Forwarded-For": xff,
        },
        body: JSON.stringify({ username: "tester", password }),
      });
    const clientRequest = (xff: string, password: string) =>
      request(address.port, "/api/status", {
        headers: {
          Authorization: `Bearer ${password}`,
          "X-Forwarded-For": xff,
        },
      });
    const rows = (scope: "web" | "client", bucket: string) =>
      database!.read((sql) =>
        sql.all<{ id: number }>(
          "SELECT id FROM personal_login_attempts WHERE scope = ? AND source = ?",
          scope,
          bucket,
        ),
      );

    return { port: address.port, login, clientRequest, rows, clientPassword, webPassword, warn };
  }

  test("uses the trusted chain, clears a source after success, and keeps web/client buckets separate", async () => {
    const { login, clientRequest, rows, clientPassword, webPassword, warn } = await launch();
    const realClient = "203.0.113.30";
    const forgedPrefix = "198.51.100.7";
    const chain = (prefix: string) => `${prefix}, ${realClient}, 10.0.0.2`;

    expect(await login(chain(forgedPrefix), "wrong")).toHaveProperty("status", 401);
    expect(await login(chain(forgedPrefix), "wrong")).toHaveProperty("status", 401);
    expect(await login(chain(forgedPrefix), "wrong")).toHaveProperty("status", 429);
    expect(rows("web", realClient)).toHaveLength(3);

    // A different left prefix names the same real client, so it is still throttled.
    expect(await login(chain("198.51.100.8"), webPassword)).toHaveProperty("status", 429);
    expect(await login("203.0.113.31, 10.0.0.2", webPassword)).toHaveProperty("status", 204);
    expect(rows("web", "203.0.113.31")).toEqual([]);

    // The web success clears every earlier failure row for that exact source.
    const clearable = "203.0.113.32";
    expect(await login(clearable, "wrong")).toHaveProperty("status", 401);
    expect(await login(clearable, "wrong")).toHaveProperty("status", 401);
    expect(rows("web", clearable)).toHaveLength(2);
    expect(await login(clearable, webPassword)).toHaveProperty("status", 204);
    expect(rows("web", clearable)).toEqual([]);

    // Client and Web failures use separate buckets even for the same source.
    const shared = "203.0.113.33";
    for (const expected of [401, 401, 429]) {
      expect(await clientRequest(shared, "wrong-client-password")).toHaveProperty(
        "status",
        expected,
      );
    }
    expect(rows("client", shared)).toHaveLength(3);
    expect(await login(shared, webPassword)).toHaveProperty("status", 204);
    expect(await clientRequest(shared, clientPassword)).toHaveProperty("status", 429);

    const sharedWeb = "203.0.113.35";
    for (const expected of [401, 401, 429]) {
      expect(await login(sharedWeb, "wrong")).toHaveProperty("status", expected);
    }
    expect(await clientRequest(sharedWeb, clientPassword)).toHaveProperty("status", 200);

    // Client success clears all of its source failures too.
    const clientClear = "203.0.113.34";
    expect(await clientRequest(clientClear, "wrong-client-password")).toHaveProperty("status", 401);
    expect(await clientRequest(clientClear, "wrong-client-password")).toHaveProperty("status", 401);
    expect(rows("client", clientClear)).toHaveLength(2);
    expect(await clientRequest(clientClear, clientPassword)).toHaveProperty("status", 200);
    expect(rows("client", clientClear)).toEqual([]);

    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({
        peer: "loopback",
        reason: "multi_hop",
        forwardedHops: 3,
      }),
      expect.any(String),
    );
    expect(JSON.stringify(warn.mock.calls)).not.toContain(realClient);
    expect(JSON.stringify(warn.mock.calls)).not.toContain(forgedPrefix);
  });
});
