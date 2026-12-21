import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { IncomingMessage } from "node:http";
import { isIP } from "node:net";
import { join } from "node:path";
import express, { type Request, type Response } from "express";
import { compare } from "bcryptjs";
import { z } from "zod";
import type { DaemonDatabase, SchemaModule } from "../database/index.js";
import { extractHttpBearerToken } from "../auth.js";
import { isLoopbackRemoteAddress } from "../loopback-agent-endpoint.js";
import { isOwnerSocket } from "../owner-ipc.js";
import type { DaemonPasswordStore } from "./daemon-password-store.js";
import {
  personalLoginCss,
  personalLoginPage,
  personalLoginScript,
  personalSessionScript,
} from "./personal-login-page.js";

const PREFIX = "/api/personal-access";
const COOKIE = "__Host-paseo-session";
const COOKIE_OPTIONS = { httpOnly: true, secure: true, sameSite: "strict", path: "/" } as const;
const HOUR = 3_600_000;
const SESSION_TTL = 7 * 24 * HOUR;
export const WEB_LOGIN_REQUIRED_CLOSE_CODE = 4408;
export const WEB_LOGIN_REQUIRED_MESSAGE = "系统未登录，请先使用 Web 页面登录";
const tokenPattern = /^[A-Za-z0-9_-]{43}$/;
const loginInput = z.object({
  username: z.string().min(1).max(128),
  password: z.string().min(1).max(128),
});
const settingsSchema = z.object({
  publicOrigin: z.string().refine((value) => {
    try {
      const url = new URL(value);
      return url.protocol === "https:" && url.origin === value;
    } catch {
      return false;
    }
  }),
  web: z.object({
    username: z.string().min(1).max(128),
    passwordHash: z.string().regex(/^\$2[aby]\$(?:1[0-4])\$[./A-Za-z0-9]{53}$/),
  }),
});
type Settings = z.infer<typeof settingsSchema>;

export const personalAccessSchema: SchemaModule = {
  name: "personal_access",
  migrations: [
    {
      up: (sql) =>
        sql.exec(`
    CREATE TABLE personal_login_attempts (
      id INTEGER PRIMARY KEY AUTOINCREMENT, scope TEXT NOT NULL, source TEXT NOT NULL, attempted_at INTEGER NOT NULL
    );
    CREATE INDEX personal_login_source ON personal_login_attempts(scope, source, attempted_at);
    CREATE INDEX personal_login_age ON personal_login_attempts(attempted_at);
    CREATE TABLE personal_login_sessions (
      digest TEXT PRIMARY KEY, expires INTEGER NOT NULL, version TEXT NOT NULL
    );
    CREATE INDEX personal_session_age ON personal_login_sessions(expires);
    CREATE TABLE personal_web_activation (id INTEGER PRIMARY KEY CHECK(id = 1), version TEXT NOT NULL);
  `),
    },
  ],
};

export async function loadPersonalAccessSettings(
  home: string,
  required: boolean,
): Promise<Settings | null> {
  let raw: string;
  try {
    raw = await readFile(join(home, "personal-access.json"), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT" && !required) return null;
    throw new Error("Cannot read required personal access configuration", { cause: error });
  }
  try {
    return settingsSchema.parse(JSON.parse(raw));
  } catch {
    throw new Error("Invalid personal access configuration");
  }
}

function digest(value: string): string {
  return createHash("sha256").update(value).digest("base64url");
}

function safeEqual(left: string, right: string): boolean {
  const leftBytes = Buffer.from(left);
  const rightBytes = Buffer.from(right);
  return leftBytes.length === rightBytes.length && timingSafeEqual(leftBytes, rightBytes);
}

function sourceBucket(value: string | undefined): string {
  if (!value) return "unknown";
  const address = value.split("%")[0];
  if (isIP(address) === 4) return address;
  if (isIP(address) !== 6) return "unknown";
  const host = new URL(`http://[${address}]`).hostname.slice(1, -1);
  const [start, end] = host.split("::");
  const left = start ? start.split(":") : [];
  const right = end ? end.split(":") : [];
  const parts =
    end === undefined
      ? left
      : [...left, ...Array<string>(8 - left.length - right.length).fill("0"), ...right];
  if (parts.slice(0, 5).every((item) => item === "0") && parts[5] === "ffff") {
    const high = Number.parseInt(parts[6], 16);
    const low = Number.parseInt(parts[7], 16);
    return [high >> 8, high & 255, low >> 8, low & 255].join(".");
  }
  return `${parts.slice(0, 4).join(":")}::/64`;
}

type UpgradeAccess =
  | { kind: "web"; session: string }
  | { kind: "client" | "local" | "web-login-required" };

function isLocalRequest(req: IncomingMessage): boolean {
  if (
    req.headers.origin !== undefined ||
    req.headers["x-forwarded-for"] !== undefined ||
    req.headers.forwarded !== undefined ||
    req.headers["x-forwarded-proto"] !== undefined
  )
    return false;
  if (req.socket.localPort === undefined && req.socket.remoteAddress === undefined) return true;
  return (
    isLoopbackRemoteAddress(req.socket.remoteAddress) &&
    /^(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(req.headers.host ?? "")
  );
}

export function createPersonalAccess(input: {
  settings: Settings;
  database: DaemonDatabase;
  passwordStore: DaemonPasswordStore;
  trustProxy: (address: string, index: number) => boolean;
}) {
  const { settings, database } = input;
  const { publicOrigin, web } = settings;
  const publicUrl = new URL(publicOrigin);
  const publicHost = publicUrl.host;
  const clientOrigins = new Set([publicOrigin, "paseo://app"]);
  // React Native includes an explicit default port in its WebSocket Origin.
  if (!publicUrl.port) clientOrigins.add(`${publicOrigin}:443`);
  const version = digest(JSON.stringify([publicOrigin, web.username, web.passwordHash]));
  const watchers = new Map<() => void, string>();
  let activeWebChecks = 0;
  let timer: ReturnType<typeof setInterval> | undefined;

  function isSecure(req: IncomingMessage): boolean {
    const host = req.headers.host;
    return (
      (host === publicHost || (!publicUrl.port && host === `${publicHost}:443`)) &&
      (("encrypted" in req.socket && req.socket.encrypted === true) ||
        (Boolean(req.socket.remoteAddress && input.trustProxy(req.socket.remoteAddress, 0)) &&
          req.headers["x-forwarded-proto"] === "https"))
    );
  }

  function getSource(req: IncomingMessage): string {
    const peer = req.socket.remoteAddress;
    const forwarded = req.headers["x-forwarded-for"];
    // The trusted immediate proxy overwrites this with one verified client address.
    if (peer && input.trustProxy(peer, 0) && typeof forwarded === "string" && isIP(forwarded)) {
      return sourceBucket(forwarded);
    }
    return sourceBucket(peer);
  }

  function isActivated(): boolean {
    return database.read((sql) =>
      Boolean(
        sql.get("SELECT id FROM personal_web_activation WHERE id = 1 AND version = ?", version),
      ),
    );
  }

  function validSession(session: string): boolean {
    return database.read((sql) =>
      Boolean(
        sql.get(
          "SELECT digest FROM personal_login_sessions WHERE digest = ? AND version = ? AND expires > ?",
          session,
          version,
          Date.now(),
        ),
      ),
    );
  }

  function webSession(req: IncomingMessage): string | null {
    if (req.headers.origin !== undefined && req.headers.origin !== publicOrigin) return null;
    const matches = req.headers.cookie
      ?.split(";")
      .map((part) => part.trim())
      .filter((part) => part.startsWith(`${COOKIE}=`));
    const token = matches?.length === 1 ? matches[0].slice(COOKIE.length + 1) : null;
    if (!token || !tokenPattern.test(token)) return null;
    const session = digest(token);
    return validSession(session) ? session : null;
  }

  function review(): void {
    for (const [close, session] of watchers) {
      let valid = false;
      try {
        valid = validSession(session);
      } catch {
        /* Fail closed. */
      }
      if (!valid && watchers.delete(close)) close();
    }
  }

  function watch(session: string, close: () => void): () => void {
    watchers.set(close, session);
    if (!timer) {
      timer = setInterval(review, 5000);
      timer.unref();
    }
    return () => {
      watchers.delete(close);
    };
  }

  function reserve(req: IncomingMessage, scope: "web" | "client") {
    const now = Date.now();
    const source = getSource(req);
    return database.write((sql) => {
      sql.run("DELETE FROM personal_login_attempts WHERE attempted_at <= ?", now - HOUR);
      const existing = sql.all<{ attempted_at: number }>(
        "SELECT attempted_at FROM personal_login_attempts WHERE scope = ? AND source = ? ORDER BY attempted_at",
        scope,
        source,
      );
      const retry = (existing[0]?.attempted_at ?? now) + HOUR - now;
      if (existing.length >= 3) return { retry };
      const row = sql.get<{ id: number }>(
        "INSERT INTO personal_login_attempts(scope, source, attempted_at) VALUES(?, ?, ?) RETURNING id",
        scope,
        source,
        now,
      );
      if (!row) throw new Error("Could not reserve login attempt");
      return { id: row.id, remaining: 2 - existing.length, window: retry };
    });
  }

  function release(id: number): void {
    database.write((sql) => sql.run("DELETE FROM personal_login_attempts WHERE id = ?", id));
  }

  function rejectWithRetry(res: Response, milliseconds: number): void {
    res
      .set("Retry-After", String(Math.max(1, Math.ceil(milliseconds / 1000))))
      .status(429)
      .json({ error: "Too many attempts" });
  }

  async function login(req: Request, res: Response): Promise<void> {
    const body = loginInput.safeParse(req.body);
    if (!body.success || Buffer.byteLength(body.data.password) > 72) {
      res.status(400).json({ error: "Invalid login request" });
      return;
    }
    if (activeWebChecks >= 2) {
      rejectWithRetry(res, 1000);
      return;
    }
    // Reserve before the async compare so parallel requests cannot use the same slot.
    const reservation = reserve(req, "web");
    if (reservation.id === undefined) {
      rejectWithRetry(res, reservation.retry);
      return;
    }
    activeWebChecks++;
    let valid: boolean;
    try {
      valid = await compare(body.data.password, web.passwordHash);
    } finally {
      activeWebChecks--;
    }
    if (!valid || !safeEqual(digest(web.username), digest(body.data.username))) {
      if (reservation.remaining === 0) rejectWithRetry(res, reservation.window);
      else res.status(401).json({ error: "Invalid credentials", remaining: reservation.remaining });
      return;
    }
    const token = randomBytes(32).toString("base64url");
    const now = Date.now();
    database.write((sql) => {
      sql.run("DELETE FROM personal_login_attempts WHERE id = ?", reservation.id);
      sql.run(
        "DELETE FROM personal_login_sessions WHERE expires <= ? OR version <> ?",
        now,
        version,
      );
      sql.run(
        "INSERT INTO personal_login_sessions(digest, expires, version) VALUES(?, ?, ?)",
        digest(token),
        now + SESSION_TTL,
        version,
      );
      sql.run("INSERT OR REPLACE INTO personal_web_activation(id, version) VALUES(1, ?)", version);
    });
    res
      .cookie(COOKIE, token, { ...COOKIE_OPTIONS, maxAge: SESSION_TTL })
      .status(204)
      .end();
  }

  async function verifyClientPassword(req: IncomingMessage, password: string) {
    if (!input.passwordStore.getPasswordHash() || Buffer.byteLength(password) > 72) {
      return { ok: false, throttled: false };
    }
    const reservation = reserve(req, "client");
    if (reservation.id === undefined)
      return { ok: false, throttled: true, retry: reservation.retry };
    const result = await input.passwordStore.verify(password);
    if (result.ok || result.throttled) release(reservation.id);
    return result;
  }

  function rejectAuthError(error: unknown, res: Response): void {
    const status = (error as { status?: number })?.status;
    res
      .status(status === 400 || status === 413 ? status : 503)
      .json({ error: "Authentication unavailable" });
  }

  const parseLogin = express.json({ limit: "2kb" });
  function handleLoginRoute(req: Request, res: Response): void {
    if (!req.is("application/json")) {
      res.status(415).end();
      return;
    }
    parseLogin(req, res, (error?: unknown) => {
      if (error) {
        rejectAuthError(error, res);
        return;
      }
      runLogin(req, res);
    });
  }

  function runLogin(req: Request, res: Response): void {
    void login(req, res).catch((error: unknown) => rejectAuthError(error, res));
  }

  function handleAuthRoute(
    req: Request,
    res: Response,
    session: string | null,
    secure: boolean,
  ): void {
    if (!secure) {
      res.status(403).end();
      return;
    }
    const route = req.path.slice(PREFIX.length);
    if (req.method === "GET") {
      switch (route) {
        case "/login.js":
          res.type("application/javascript").send(personalLoginScript);
          return;
        case "/login.css":
          res.type("text/css").send(personalLoginCss);
          return;
        case "/session":
          res.status(session ? 204 : 401).end();
          return;
        case "/web.js":
          if (session) {
            res.type("application/javascript").send(personalSessionScript);
            return;
          }
          break;
      }
    } else if (req.method === "POST" && req.headers.origin === publicOrigin) {
      if (route === "/login") {
        handleLoginRoute(req, res);
        return;
      }
      if (route === "/logout") {
        if (session)
          database.write((sql) =>
            sql.run("DELETE FROM personal_login_sessions WHERE digest = ?", session),
          );
        res.clearCookie(COOKIE, COOKIE_OPTIONS).status(204).end();
        review();
        return;
      }
    }
    res.status(403).end();
  }

  async function admitHttpClient(
    req: Request,
    res: Response,
    secure: boolean,
  ): Promise<boolean | null> {
    if (!/^\/api(?:\/|$)/i.test(req.path)) return null;
    const token = extractHttpBearerToken(req.headers.authorization);
    if (!token) return null;
    const origin = req.headers.origin;
    // Direct loopback TCP still requires the daemon password, as in official daemon auth.
    if (isLocalRequest(req)) {
      const verification = await verifyClientPassword(req, token);
      if (verification.ok) return true;
      if (verification.throttled) {
        rejectWithRetry(res, ("retry" in verification ? verification.retry : undefined) ?? 1000);
        return false;
      }
      return null;
    }
    if (!secure || (origin && origin !== "paseo://app")) return null;
    if (!isActivated()) {
      res.status(403).json({ error: WEB_LOGIN_REQUIRED_MESSAGE });
      return false;
    }
    const verification = await verifyClientPassword(req, token);
    if (verification.ok) return true;
    if (verification.throttled) {
      rejectWithRetry(res, ("retry" in verification ? verification.retry : undefined) ?? 1000);
      return false;
    }
    return null;
  }

  const middleware: express.RequestHandler = async (req, res, next) => {
    res.set("Cache-Control", "no-store");
    try {
      if (isOwnerSocket(req.socket)) {
        next();
        return;
      }
      const secure = isSecure(req);
      const origin = req.headers.origin;
      const session = secure ? webSession(req) : null;
      if (req.path.startsWith(`${PREFIX}/`)) {
        handleAuthRoute(req, res, session, secure);
        return;
      }
      if (session && (req.method === "GET" || req.method === "HEAD" || origin === publicOrigin)) {
        const unwatch = watch(session, () => res.destroy());
        res.once("close", unwatch);
        res.once("finish", unwatch);
        next();
        return;
      }
      const admitted = await admitHttpClient(req, res, secure);
      if (admitted !== null) {
        if (admitted) next();
        return;
      }
      const serveLogin =
        secure &&
        (req.method === "GET" || req.method === "HEAD") &&
        req.accepts("html") &&
        !/^\/(?:api|mcp|public|\.well-known)(?:\/|$)/i.test(req.path);
      if (serveLogin) {
        res
          .set("X-Content-Type-Options", "nosniff")
          .set(
            "Content-Security-Policy",
            "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
          )
          .type("html")
          .send(personalLoginPage);
      } else {
        res.status(401).json({ error: "Authentication required" });
      }
    } catch (error) {
      rejectAuthError(error, res);
    }
  };

  return {
    middleware,
    clientOrigins,
    upgrade(req: IncomingMessage): UpgradeAccess | null {
      if (isOwnerSocket(req.socket)) return { kind: "local" };
      // Direct loopback TCP follows the daemon password requirement, not Web activation.
      if (isLocalRequest(req)) return { kind: "client" };
      if (!isSecure(req)) return null;
      const session = webSession(req);
      if (session) return { kind: "web", session };
      const origin = req.headers.origin;
      if (origin !== undefined && !clientOrigins.has(origin)) return null;
      return { kind: isActivated() ? "client" : "web-login-required" };
    },
    verifyClientPassword,
    watch,
    close() {
      clearInterval(timer);
      timer = undefined;
      watchers.clear();
    },
  };
}

export type PersonalAccess = ReturnType<typeof createPersonalAccess>;
