import { describe, expect, it } from "vitest";
import { IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";
import { createApp } from "../src/index.js";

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
  jsonBody?: unknown
): Promise<TestResponse> {
  return new Promise((resolve) => {
    const socket = new Socket();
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

function samplePin(id = "pin:1", symbol = "BTCUSDT") {
  return {
    id,
    symbol,
    sourceTf: "1d",
    kind: "sr",
    label: "1D BUY ZONE",
    direction: "bullish",
    payload: {
      shape: "band",
      low: 60000,
      high: 62000,
      mid: 61000,
      startTime: 1_700_000_000,
      formedAt: 1_700_086_400,
    },
  };
}

describe("built-in node:sqlite pins & owner auth", () => {
  it("allows public reads and writes when OWNER_PASSWORD is unset", async () => {
    const app = createApp({
      dbPath: ":memory:",
      ownerPassword: "",
      disableRateLimit: true,
    });

    const auth = await invokeApp(app, "GET", "/api/auth/status");
    expect(auth.status).toBe(200);
    expect(auth.json()).toEqual({ authRequired: false, authenticated: true });

    const create = await invokeApp(app, "POST", "/api/pins", {}, samplePin("p1"));
    expect(create.status).toBe(201);
    const createdBody = create.json() as { pin: { id: string; symbol: string } };
    expect(createdBody.pin.id).toBe("p1");

    const list = await invokeApp(app, "GET", "/api/pins?symbol=BTCUSDT");
    expect(list.status).toBe(200);
    expect((list.json() as { pins: unknown[] }).pins).toHaveLength(1);

    const delOne = await invokeApp(app, "DELETE", "/api/pins/p1");
    expect(delOne.status).toBe(200);
    expect(delOne.json()).toEqual({ deleted: true });

    await invokeApp(app, "POST", "/api/pins", {}, samplePin("p2"));
    await invokeApp(app, "POST", "/api/pins", {}, samplePin("p3"));
    const delAll = await invokeApp(app, "DELETE", "/api/pins?symbol=BTCUSDT");
    expect(delAll.status).toBe(200);
    expect(delAll.json()).toEqual({ deletedCount: 2 });
  });

  it("enforces owner auth on mutations when OWNER_PASSWORD is set while keeping GET public", async () => {
    const app = createApp({
      dbPath: ":memory:",
      ownerPassword: "super-secret-owner-pw",
      authSecret: "test-signing-secret",
      disableRateLimit: true,
    });

    const statusBefore = await invokeApp(app, "GET", "/api/auth/status");
    expect(statusBefore.json()).toEqual({
      authRequired: true,
      authenticated: false,
    });

    // Public read succeeds even unauthenticated
    const publicRead = await invokeApp(app, "GET", "/api/pins?symbol=BTCUSDT");
    expect(publicRead.status).toBe(200);
    expect(publicRead.json()).toEqual({ pins: [] });

    // Unauthenticated mutations return 401
    const unauthPost = await invokeApp(app, "POST", "/api/pins", {}, samplePin());
    expect(unauthPost.status).toBe(401);
    const unauthDelOne = await invokeApp(app, "DELETE", "/api/pins/pin:1");
    expect(unauthDelOne.status).toBe(401);
    const unauthDelAll = await invokeApp(
      app,
      "DELETE",
      "/api/pins?symbol=BTCUSDT"
    );
    expect(unauthDelAll.status).toBe(401);

    // Wrong password rejected
    const badLogin = await invokeApp(
      app,
      "POST",
      "/api/auth/login",
      {},
      { password: "wrong" }
    );
    expect(badLogin.status).toBe(401);

    // Valid login sets HttpOnly cookie
    const goodLogin = await invokeApp(
      app,
      "POST",
      "/api/auth/login",
      {},
      { password: "super-secret-owner-pw" }
    );
    expect(goodLogin.status).toBe(200);
    expect(goodLogin.json()).toEqual({ authenticated: true });

    const setCookieHeader = goodLogin.headers["set-cookie"];
    const cookieStr = Array.isArray(setCookieHeader)
      ? setCookieHeader[0]
      : setCookieHeader;
    expect(cookieStr).toContain("trading_owner_session=");
    expect(cookieStr).toContain("HttpOnly");
    const cookiePair = (cookieStr ?? "").split(";")[0] ?? "";
    const token = cookiePair.split("=")[1] ?? "";

    // Authenticated status + CRUD via cookie
    const statusAuthed = await invokeApp(app, "GET", "/api/auth/status", {
      cookie: cookiePair,
    });
    expect(statusAuthed.json()).toEqual({
      authRequired: true,
      authenticated: true,
    });

    const authedPost = await invokeApp(
      app,
      "POST",
      "/api/pins",
      { cookie: cookiePair },
      samplePin("p:cookie")
    );
    expect(authedPost.status).toBe(201);

    // Bearer token also accepted
    const authedBearerPost = await invokeApp(
      app,
      "POST",
      "/api/pins",
      { authorization: `Bearer ${token}` },
      samplePin("p:bearer")
    );
    expect(authedBearerPost.status).toBe(201);

    const listAfter = await invokeApp(app, "GET", "/api/pins?symbol=BTCUSDT");
    expect((listAfter.json() as { pins: unknown[] }).pins).toHaveLength(2);

    const delSingle = await invokeApp(app, "DELETE", "/api/pins/p:cookie", {
      cookie: cookiePair,
    });
    expect(delSingle.status).toBe(200);

    // Logout clears cookie
    const logout = await invokeApp(app, "POST", "/api/auth/logout");
    expect(logout.status).toBe(200);
    expect(logout.json()).toEqual({ authenticated: false });
  });
});
