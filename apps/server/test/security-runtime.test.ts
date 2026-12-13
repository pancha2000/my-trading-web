import { IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";
import { describe, expect, it, vi } from "vitest";
import { assertSupportedNodeVersion, createApp } from "../src/index.js";

interface TestResponse {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
  json(): unknown;
}

function toBuffer(chunk: unknown): Buffer {
  if (Buffer.isBuffer(chunk)) return chunk;
  if (chunk instanceof Uint8Array) return Buffer.from(chunk);
  if (typeof chunk === "string") return Buffer.from(chunk, "utf8");
  return Buffer.alloc(0);
}

async function invokeApp(
  app: ReturnType<typeof createApp>,
  method: string,
  url: string,
  headers: Record<string, string> = {},
  jsonBody?: unknown,
  remoteAddress = "127.0.0.1"
): Promise<TestResponse> {
  return new Promise((resolve) => {
    const socket = new Socket();
    Object.defineProperty(socket, "remoteAddress", {
      value: remoteAddress,
      configurable: true,
    });
    const req = new IncomingMessage(socket);
    req.method = method;
    req.url = url;
    const normalizedHeaders = Object.fromEntries(
      Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v])
    );
    let bodyBuf: Buffer | null = null;
    if (jsonBody !== undefined) {
      bodyBuf = Buffer.from(JSON.stringify(jsonBody), "utf8");
      normalizedHeaders["content-type"] = "application/json";
      normalizedHeaders["content-length"] = String(bodyBuf.byteLength);
    }
    req.headers = normalizedHeaders;

    const res = new ServerResponse(req);
    const chunks: Buffer[] = [];
    const origWrite = res.write.bind(res);
    const origEnd = res.end.bind(res);

    res.write = ((
      chunk: unknown,
      encoding?: BufferEncoding | ((error?: Error | null) => void),
      cb?: (error?: Error | null) => void
    ) => {
      if (chunk !== undefined && chunk !== null) {
        chunks.push(toBuffer(chunk));
      }
      if (typeof encoding === "function") return origWrite(chunk, encoding);
      if (encoding !== undefined) return origWrite(chunk, encoding, cb);
      return origWrite(chunk);
    }) as typeof res.write;

    res.end = ((
      chunk?: unknown,
      encoding?: BufferEncoding | (() => void),
      cb?: () => void
    ) => {
      if (chunk !== undefined && chunk !== null && typeof chunk !== "function") {
        chunks.push(toBuffer(chunk));
      }
      const result =
        typeof chunk === "function"
          ? origEnd(chunk)
          : typeof encoding === "function"
            ? origEnd(chunk, encoding)
            : encoding !== undefined
              ? origEnd(chunk, encoding, cb)
              : origEnd(chunk);

      const rawBody = Buffer.concat(chunks).toString("utf8");
      resolve({
        status: res.statusCode,
        headers: res.getHeaders() as Record<string, string | string[] | undefined>,
        body: rawBody,
        json: () => JSON.parse(rawBody) as unknown,
      });
      return result;
    }) as typeof res.end;

    app(req, res);
    if (bodyBuf) req.push(bodyBuf);
    req.push(null);
  });
}

const PROD_PASSWORD = "strong-prod-password-123";
const PROD_SECRET = "prod-random-hmac-secret-at-least-32-bytes";

describe("Security, runtime, CORS, real IP & session hardening (F3, F4, F5, F14, F15)", () => {
  it("validates Node >=22.13 startup check cleanly (F5)", () => {
    expect(() => {
      assertSupportedNodeVersion("20.18.0");
    }).toThrow(/Node\.js >=22\.13/);
    expect(() => {
      assertSupportedNodeVersion("22.12.9");
    }).toThrow(/Node\.js >=22\.13/);
    expect(() => {
      assertSupportedNodeVersion("22.13.0");
    }).not.toThrow();
    expect(() => {
      assertSupportedNodeVersion("v24.22.0");
    }).not.toThrow();
  });

  it("refuses production start without strong OWNER_PASSWORD and separate AUTH_SECRET, and logs dev warning when open (F3)", async () => {
    expect(() =>
      createApp({
        dbPath: ":memory:",
        nodeEnv: "production",
        ownerPassword: "",
        authSecret: PROD_SECRET,
      })
    ).toThrow(/OWNER_PASSWORD/);

    expect(() =>
      createApp({
        dbPath: ":memory:",
        nodeEnv: "production",
        ownerPassword: "shortpass",
        authSecret: PROD_SECRET,
      })
    ).toThrow(/at least 12/);

    expect(() =>
      createApp({
        dbPath: ":memory:",
        nodeEnv: "production",
        ownerPassword: PROD_PASSWORD,
        authSecret: "too-short-secret",
      })
    ).toThrow(/AUTH_SECRET/);

    expect(() =>
      createApp({
        dbPath: ":memory:",
        nodeEnv: "production",
        ownerPassword: "same-value-longer-than-32-characters-123",
        authSecret: "same-value-longer-than-32-characters-123",
      })
    ).toThrow(/must differ/);

    // Development open-mode warning
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const oldVitest = process.env["VITEST"];
    delete process.env["VITEST"];
    try {
      const devApp = createApp({
        dbPath: ":memory:",
        nodeEnv: "development",
        ownerPassword: "",
        authSecret: "",
        disableRateLimit: true,
      });
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining("OWNER_PASSWORD is not set in development mode")
      );
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining("Bot API routes (/api/bot/*) are open in development")
      );
      const devBotRes = await invokeApp(devApp, "GET", "/api/bot/trades");
      expect(devBotRes.status).toBe(200);
    } finally {
      if (oldVitest !== undefined) process.env["VITEST"] = oldVitest;
      warnSpy.mockRestore();
    }
  });

  it("closes Bot API in production when no bot key is configured (F3)", async () => {
    const prodApp = createApp({
      dbPath: ":memory:",
      nodeEnv: "production",
      ownerPassword: PROD_PASSWORD,
      authSecret: PROD_SECRET,
      disableRateLimit: true,
    });

    const login = await invokeApp(
      prodApp,
      "POST",
      "/api/auth/login",
      {},
      { password: PROD_PASSWORD }
    );
    expect(login.status).toBe(200);
    const rawCookie = login.headers["set-cookie"];
    const cookie =
      ((Array.isArray(rawCookie) ? rawCookie[0] : rawCookie) ?? "").split(";")[0] ??
      "";

    // Even with an owner session cookie, /api/bot/* rejects until a bot key exists
    const res = await invokeApp(prodApp, "GET", "/api/bot/trades", { cookie });
    expect(res.status).toBe(401);

    // Once a bot API key is created, /api/bot/* accepts requests authenticated with it
    const keyRes = await invokeApp(
      prodApp,
      "POST",
      "/api/bot-keys",
      { cookie },
      { name: "ProdBot" }
    );
    expect(keyRes.status).toBe(201);
    const { plainKey } = keyRes.json() as { plainKey: string };

    const okBot = await invokeApp(prodApp, "GET", "/api/bot/trades", {
      "x-bot-key": plainKey,
    });
    expect(okBot.status).toBe(200);
  });

  it("supports comma-separated apex/www CORS origins, allows PUT, rejects unknown origins, and warns on example.com (F14)", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const prevCors = process.env["CORS_ORIGIN"];
    process.env["CORS_ORIGIN"] =
      "https://example.com, https://www.example.com";
    try {
      createApp({
        dbPath: ":memory:",
        disableRateLimit: true,
      });
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining("example.com")
      );
    } finally {
      if (prevCors === undefined) delete process.env["CORS_ORIGIN"];
      else process.env["CORS_ORIGIN"] = prevCors;
      warnSpy.mockRestore();
    }

    process.env["CORS_ORIGIN"] =
      "https://investysignals.store, https://www.investysignals.store";
    try {
      const app = createApp({
        dbPath: ":memory:",
        disableRateLimit: true,
      });

      const apexPreflight = await invokeApp(app, "OPTIONS", "/api/drawings/d1", {
        origin: "https://investysignals.store",
      });
      expect(apexPreflight.status).toBe(204);
      expect(apexPreflight.headers["access-control-allow-origin"]).toBe(
        "https://investysignals.store"
      );
      expect(
        String(apexPreflight.headers["access-control-allow-methods"] ?? "")
      ).toContain("PUT");

      const wwwReq = await invokeApp(app, "GET", "/api/health", {
        origin: "https://www.investysignals.store",
      });
      expect(wwwReq.status).toBe(200);
      expect(wwwReq.headers["access-control-allow-origin"]).toBe(
        "https://www.investysignals.store"
      );

      const evilReq = await invokeApp(app, "GET", "/api/health", {
        origin: "https://evil.attacker.tld",
      });
      expect(evilReq.status).toBe(403);
    } finally {
      if (prevCors === undefined) delete process.env["CORS_ORIGIN"];
      else process.env["CORS_ORIGIN"] = prevCors;
    }
  });

  it("revokes all existing owner sessions on logout-all and enforces 7-day TTL (F15)", async () => {
    let clockMs = Date.UTC(2026, 2, 15, 12, 0, 0);
    const app = createApp({
      dbPath: ":memory:",
      nodeEnv: "production",
      ownerPassword: PROD_PASSWORD,
      authSecret: PROD_SECRET,
      now: () => clockMs,
      disableRateLimit: true,
    });

    const login1 = await invokeApp(
      app,
      "POST",
      "/api/auth/login",
      {},
      { password: PROD_PASSWORD }
    );
    expect(login1.status).toBe(200);
    const rawCookie1 = login1.headers["set-cookie"];
    const cookieHeader1 = Array.isArray(rawCookie1) ? rawCookie1[0] : rawCookie1;
    expect(cookieHeader1).toContain("Max-Age=604800");
    const cookie1 = (cookieHeader1 ?? "").split(";")[0] ?? "";

    // Valid initially
    const status1 = await invokeApp(app, "GET", "/api/auth/status", {
      cookie: cookie1,
    });
    expect((status1.json() as { authenticated: boolean }).authenticated).toBe(true);

    // Logout everywhere bumps SQLite token version
    const logoutAll = await invokeApp(app, "POST", "/api/auth/logout-all", {
      cookie: cookie1,
    });
    expect(logoutAll.status).toBe(200);
    expect((logoutAll.json() as { tokenVersion: number }).tokenVersion).toBe(2);

    // Old token is now rejected everywhere
    const staleStatus = await invokeApp(app, "GET", "/api/auth/status", {
      cookie: cookie1,
    });
    expect((staleStatus.json() as { authenticated: boolean }).authenticated).toBe(
      false
    );
    const staleWrite = await invokeApp(
      app,
      "POST",
      "/api/bot-keys",
      { cookie: cookie1 },
      { name: "Stale" }
    );
    expect(staleWrite.status).toBe(401);

    // New login works and expires right after 7 days
    const login2 = await invokeApp(
      app,
      "POST",
      "/api/auth/login",
      {},
      { password: PROD_PASSWORD }
    );
    const rawCookie2 = login2.headers["set-cookie"];
    const cookie2 =
      ((Array.isArray(rawCookie2) ? rawCookie2[0] : rawCookie2) ?? "").split(";")[0] ??
      "";
    expect(
      (
        (await invokeApp(app, "GET", "/api/auth/status", { cookie: cookie2 })).json() as {
          authenticated: boolean;
        }
      ).authenticated
    ).toBe(true);

    clockMs += 7 * 24 * 60 * 60 * 1000 + 1000;
    expect(
      (
        (await invokeApp(app, "GET", "/api/auth/status", { cookie: cookie2 })).json() as {
          authenticated: boolean;
        }
      ).authenticated
    ).toBe(false);
  });

  it("resolves real client req.ip behind trusted proxy while keeping /api/debug/ip disabled by default (F4)", async () => {
    const defaultApp = createApp({
      dbPath: ":memory:",
      disableRateLimit: true,
    });
    expect((await invokeApp(defaultApp, "GET", "/api/debug/ip")).status).toBe(404);

    const debugApp = createApp({
      dbPath: ":memory:",
      nodeEnv: "production",
      ownerPassword: PROD_PASSWORD,
      authSecret: PROD_SECRET,
      enableDebugIp: true,
      disableRateLimit: true,
    });

    const login = await invokeApp(
      debugApp,
      "POST",
      "/api/auth/login",
      {},
      { password: PROD_PASSWORD }
    );
    const rawCookie = login.headers["set-cookie"];
    const cookie =
      ((Array.isArray(rawCookie) ? rawCookie[0] : rawCookie) ?? "").split(";")[0] ??
      "";

    const ipRes = await invokeApp(
      debugApp,
      "GET",
      "/api/debug/ip",
      {
        cookie,
        "cf-connecting-ip": "203.0.113.42",
        "x-forwarded-for": "203.0.113.42",
      },
      undefined,
      "127.0.0.1"
    );
    expect(ipRes.status).toBe(200);
    const payload = ipRes.json() as { ip: string; cfConnectingIp: string };
    expect(payload.ip).toBe("203.0.113.42");
    expect(payload.cfConnectingIp).toBe("203.0.113.42");
  });
});
