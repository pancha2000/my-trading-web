import crypto from "node:crypto";
import type { NextFunction, Request, RequestHandler, Response } from "express";
import type { createBotKeysStore } from "./botKeys.js";

export const OWNER_COOKIE_NAME = "trading_owner_session";
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const SESSION_MAX_AGE_SEC = 2592000;

export interface OwnerAuthOptions {
  readonly ownerPassword?: string;
  readonly authSecret?: string;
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
  const rawPassword =
    options.ownerPassword ?? process.env["OWNER_PASSWORD"] ?? "";
  const ownerPassword = rawPassword.trim();
  const authRequired = ownerPassword.length > 0;

  const rawSecret =
    options.authSecret ?? process.env["AUTH_SECRET"] ?? ownerPassword;
  const secretSeed = rawSecret.trim().length > 0 ? rawSecret.trim() : "default";
  const signingKey = crypto.createHash("sha256").update(secretSeed).digest();
  const passwordDigest = crypto
    .createHash("sha256")
    .update(ownerPassword)
    .digest();

  const verifyPassword = (candidate: string): boolean => {
    if (!authRequired) return true;
    const candDigest = crypto.createHash("sha256").update(candidate).digest();
    return crypto.timingSafeEqual(candDigest, passwordDigest);
  };

  const signToken = (expMs: number): string => {
    const expStr = String(expMs);
    const sigHex = crypto
      .createHmac("sha256", signingKey)
      .update(expStr)
      .digest("hex");
    return `${expStr}.${sigHex}`;
  };

  const verifyToken = (token: string | null): boolean => {
    if (!token) return false;
    const dotIdx = token.indexOf(".");
    if (dotIdx <= 0) return false;
    const expStr = token.slice(0, dotIdx);
    const sigHex = token.slice(dotIdx + 1);
    if (!/^\d+$/.test(expStr) || !/^[0-9a-f]{64}$/i.test(sigHex)) {
      return false;
    }
    const expMs = Number(expStr);
    if (!Number.isFinite(expMs) || expMs <= now()) {
      return false;
    }
    const expectedHex = crypto
      .createHmac("sha256", signingKey)
      .update(expStr)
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
  const envKey = (options.botApiKey ?? process.env["BOT_API_KEY"] ?? "").trim();
  const envKeyHash =
    envKey.length > 0 ? crypto.createHash("sha256").update(envKey).digest() : null;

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

    if (envKeyHash !== null || options.botKeysStore.hasActiveKeys()) {
      res.status(401).json({ error: "Bot API key required" });
      return;
    }

    next();
  };

  return { requireBotAuth };
}
