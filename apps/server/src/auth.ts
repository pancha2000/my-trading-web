import crypto from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { NextFunction, Request, RequestHandler, Response } from "express";
import type { createBotKeysStore } from "./botKeys.js";

export const OWNER_COOKIE_NAME = "trading_owner_session";
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
const SESSION_MAX_AGE_SEC = 7 * 24 * 60 * 60;
export const MIN_OWNER_PASSWORD_LENGTH = 12;
export const MIN_AUTH_SECRET_LENGTH = 32;

export interface OwnerAuthOptions {
  readonly ownerPassword?: string;
  readonly authSecret?: string;
  readonly nodeEnv?: string;
  readonly db?: DatabaseSync;
  readonly now?: () => number;
}

export interface OwnerAuthStatus {
  readonly authRequired: boolean;
  readonly authenticated: boolean;
}

export interface OwnerAuthManager {
  readonly authRequired: boolean;
  verifyPassword(candidate: string): boolean;
  issueToken(): string;
  getTokenVersion(): number;
  logoutEverywhere(): number;
  getStatus(req: Request): OwnerAuthStatus;
  setSessionCookie(req: Request, res: Response, token: string): void;
  clearSessionCookie(req: Request, res: Response): void;
  requireOwnerAuth: RequestHandler;
}

function parseCookies(header: string | undefined): Record<string, string> {
  if (!header) return {};
  const out: Record<string, string> = {};
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    const k = part.slice(0, eq).trim();
    const v = part.slice(eq + 1).trim();
    if (k.length > 0) {
      try {
        out[k] = decodeURIComponent(v);
      } catch {
        out[k] = v;
      }
    }
  }
  return out;
}

function extractRequestToken(req: Request): string | null {
  const authHeader = req.headers.authorization;
  if (typeof authHeader === "string" && authHeader.startsWith("Bearer ")) {
    const bearer = authHeader.slice(7).trim();
    if (bearer.length > 0) return bearer;
  }
  const cookies = parseCookies(req.headers.cookie);
  const cookieToken = cookies[OWNER_COOKIE_NAME];
  return cookieToken && cookieToken.length > 0 ? cookieToken : null;
}

function isSecureRequest(req: Request): boolean {
  if (req.secure) return true;
  const proto = req.get("x-forwarded-proto");
  return typeof proto === "string" && proto.split(",")[0]?.trim() === "https";
}

export function createOwnerAuth(options: OwnerAuthOptions = {}): OwnerAuthManager {
  const now = options.now ?? (() => Date.now());
  const nodeEnv = (
    options.nodeEnv ??
    process.env["NODE_ENV"] ??
    "development"
  )
    .trim()
    .toLowerCase();
  const isProd = nodeEnv === "production";
  const isDev = !isProd && nodeEnv !== "test" && !process.env["VITEST"];

  const rawPassword =
    options.ownerPassword ?? process.env["OWNER_PASSWORD"] ?? "";
  const ownerPassword = rawPassword.trim();
  const rawSecret = options.authSecret ?? process.env["AUTH_SECRET"] ?? "";
  const authSecret = rawSecret.trim();

  if (isProd) {
    if (ownerPassword.length < MIN_OWNER_PASSWORD_LENGTH) {
      throw new Error(
        `Refusing to start in production: OWNER_PASSWORD must be set and at least ${String(MIN_OWNER_PASSWORD_LENGTH)} characters long.`
      );
    }
    if (authSecret.length < MIN_AUTH_SECRET_LENGTH) {
      throw new Error(
        `Refusing to start in production: AUTH_SECRET must be set and at least ${String(MIN_AUTH_SECRET_LENGTH)} characters long (do not reuse OWNER_PASSWORD).`
      );
    }
    if (authSecret === ownerPassword) {
      throw new Error(
        "Refusing to start in production: AUTH_SECRET must differ from OWNER_PASSWORD."
      );
    }
  } else if (isDev) {
    if (ownerPassword.length === 0) {
      console.warn(
        "[SECURITY WARNING] OWNER_PASSWORD is not set in development mode; owner routes are open (non-production only)."
      );
    } else if (authSecret.length === 0) {
      console.warn(
        "[SECURITY WARNING] AUTH_SECRET is not set in development mode; falling back to password-derived signing key."
      );
    }
  }

  const authRequired = ownerPassword.length > 0;
  const secretSeed =
    authSecret.length > 0
      ? authSecret
      : ownerPassword.length > 0
        ? ownerPassword
        : "dev-ephemeral-secret";
  const signingKey = crypto.createHash("sha256").update(secretSeed).digest();
  const passwordDigest = crypto
    .createHash("sha256")
    .update(ownerPassword)
    .digest();

  let memoryVersion = 1;
  const readVersionStmt = options.db
    ? options.db.prepare(
      "SELECT value FROM app_meta WHERE key = 'owner_token_version'"
    )
    : null;
  const bumpVersionStmt = options.db
    ? options.db.prepare(
      `INSERT INTO app_meta (key, value) VALUES ('owner_token_version', '2')
         ON CONFLICT(key) DO UPDATE SET value = CAST(CAST(value AS INTEGER) + 1 AS TEXT)`
    )
    : null;

  const getTokenVersion = (): number => {
    if (!readVersionStmt) return memoryVersion;
    const row = readVersionStmt.get() as { value?: string } | undefined;
    const parsed = Number(row?.value ?? "1");
    return Number.isFinite(parsed) && parsed >= 1 ? Math.floor(parsed) : 1;
  };

  const logoutEverywhere = (): number => {
    if (!bumpVersionStmt) {
      memoryVersion += 1;
      return memoryVersion;
    }
    bumpVersionStmt.run();
    return getTokenVersion();
  };

  const verifyPassword = (candidate: string): boolean => {
    if (!authRequired) return true;
    const candDigest = crypto.createHash("sha256").update(candidate).digest();
    return crypto.timingSafeEqual(candDigest, passwordDigest);
  };

  const signToken = (expMs: number): string => {
    const version = getTokenVersion();
    const payload = `v${String(version)}.${String(expMs)}`;
    const sigHex = crypto
      .createHmac("sha256", signingKey)
      .update(payload)
      .digest("hex");
    return `${payload}.${sigHex}`;
  };

  const verifyToken = (token: string | null): boolean => {
    if (!token) return false;
    const match = /^v(\d+)\.(\d+)\.([0-9a-f]{64})$/i.exec(token);
    if (!match) return false;
    const versionStr = match[1];
    const expStr = match[2];
    const sigHex = match[3];
    if (!versionStr || !expStr || !sigHex) return false;

    const tokenVersion = Number(versionStr);
    const expMs = Number(expStr);
    if (
      !Number.isFinite(tokenVersion) ||
      tokenVersion !== getTokenVersion() ||
      !Number.isFinite(expMs) ||
      expMs <= now()
    ) {
      return false;
    }

    const payload = `v${versionStr}.${expStr}`;
    const expectedHex = crypto
      .createHmac("sha256", signingKey)
      .update(payload)
      .digest("hex");
    const actualBuf = Buffer.from(sigHex.toLowerCase(), "hex");
    const expectedBuf = Buffer.from(expectedHex, "hex");
    if (actualBuf.length !== expectedBuf.length) return false;
    return crypto.timingSafeEqual(actualBuf, expectedBuf);
  };

  const getStatus = (req: Request): OwnerAuthStatus => {
    if (!authRequired) {
      return { authRequired: false, authenticated: true };
    }
    return {
      authRequired: true,
      authenticated: verifyToken(extractRequestToken(req)),
    };
  };

  const setSessionCookie = (req: Request, res: Response, token: string): void => {
    const parts = [
      `${OWNER_COOKIE_NAME}=${encodeURIComponent(token)}`,
      `Max-Age=${String(SESSION_MAX_AGE_SEC)}`,
      "Path=/",
      "HttpOnly",
      "SameSite=Lax",
    ];
    if (isSecureRequest(req)) {
      parts.push("Secure");
    }
    res.setHeader("Set-Cookie", parts.join("; "));
  };

  const clearSessionCookie = (req: Request, res: Response): void => {
    const parts = [
      `${OWNER_COOKIE_NAME}=`,
      "Max-Age=0",
      "Path=/",
      "HttpOnly",
      "SameSite=Lax",
    ];
    if (isSecureRequest(req)) {
      parts.push("Secure");
    }
    res.setHeader("Set-Cookie", parts.join("; "));
  };

  const requireOwnerAuth: RequestHandler = (
    req: Request,
    res: Response,
    next: NextFunction
  ) => {
    if (!authRequired) {
      next();
      return;
    }
    if (!verifyToken(extractRequestToken(req))) {
      res.status(401).json({ error: "Owner authentication required" });
      return;
    }
    next();
  };

  return {
    authRequired,
    verifyPassword,
    issueToken: () => signToken(now() + SESSION_TTL_MS),
    getTokenVersion,
    logoutEverywhere,
    getStatus,
    setSessionCookie,
    clearSessionCookie,
    requireOwnerAuth,
  };
}

export interface CreateBotAuthOptions {
  readonly botApiKey?: string;
  readonly botKeysStore: ReturnType<typeof createBotKeysStore>;
  readonly ownerAuth: OwnerAuthManager;
  readonly nodeEnv?: string;
  readonly now?: () => number;
}

export interface BotAuthManager {
  readonly requireBotAuth: RequestHandler;
}

function extractBotCandidateKey(req: Request): string | null {
  const headerKey = req.headers["x-bot-key"];
  if (typeof headerKey === "string" && headerKey.trim().length > 0) {
    return headerKey.trim();
  }
  const authHeader = req.headers.authorization;
  if (typeof authHeader === "string" && authHeader.startsWith("Bearer ")) {
    const bearer = authHeader.slice(7).trim();
    if (bearer.length > 0) return bearer;
  }
  return null;
}

export function createBotAuth(options: CreateBotAuthOptions): BotAuthManager {
  const now = options.now ?? (() => Date.now());
  const nodeEnv = (
    options.nodeEnv ??
    process.env["NODE_ENV"] ??
    "development"
  )
    .trim()
    .toLowerCase();
  const isProd = nodeEnv === "production";
  const isDev = !isProd && nodeEnv !== "test" && !process.env["VITEST"];

  const envKey = (options.botApiKey ?? process.env["BOT_API_KEY"] ?? "").trim();
  const envKeyHash =
    envKey.length > 0 ? crypto.createHash("sha256").update(envKey).digest() : null;

  if (
    isDev &&
    !options.ownerAuth.authRequired &&
    envKeyHash === null &&
    !options.botKeysStore.hasActiveKeys()
  ) {
    console.warn(
      "[SECURITY WARNING] Bot API routes (/api/bot/*) are open in development because neither BOT_API_KEY, bot_api_keys, nor OWNER_PASSWORD is set."
    );
  }

  const matchesEnvKey = (candidate: string): boolean => {
    if (envKeyHash === null || candidate.length === 0) return false;
    const candHash = crypto.createHash("sha256").update(candidate).digest();
    return crypto.timingSafeEqual(candHash, envKeyHash);
  };

  const requireBotAuth: RequestHandler = (
    req: Request,
    res: Response,
    next: NextFunction
  ) => {
    const hasConfiguredKey =
      envKeyHash !== null || options.botKeysStore.hasActiveKeys();

    if (isProd && !hasConfiguredKey) {
      res.status(401).json({
        error: "Bot API is disabled in production until a bot API key is configured",
      });
      return;
    }

    const candidate = extractBotCandidateKey(req);
    if (candidate !== null) {
      if (matchesEnvKey(candidate)) {
        next();
        return;
      }
      if (options.botKeysStore.verifyPlainKey(candidate, now())) {
        next();
        return;
      }
      res.status(401).json({ error: "Invalid or revoked bot API key" });
      return;
    }

    if (options.ownerAuth.authRequired) {
      if (options.ownerAuth.getStatus(req).authenticated) {
        next();
        return;
      }
      res.status(401).json({ error: "Bot API key or owner authentication required" });
      return;
    }

    if (isProd || hasConfiguredKey) {
      res.status(401).json({ error: "Bot API key required" });
      return;
    }

    next();
  };

  return { requireBotAuth };
}
