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

describe("SQLite manual drawings REST API + owner auth", () => {
  it("supports public GET, gates mutations with 401, validates payloads, and performs CRUD in SQLite", async () => {
    const app = createApp({
      dbPath: ":memory:",
      ownerPassword: "drawings-secret",
      authSecret: "drawings-auth-secret",
      now: () => 1_700_000_000_000,
      disableRateLimit: true,
    });

    // Public read works without auth
    const emptyRead = await invokeApp(app, "GET", "/api/drawings?symbol=BTCUSDT");
    expect(emptyRead.status).toBe(200);
    expect((emptyRead.json() as { drawings: unknown[] }).drawings).toEqual([]);

    const sampleHline = {
      id: "draw:hline:1",
      symbol: "BTCUSDT",
      sourceTf: "4h",
      kind: "hline",
      color: "#2962ff",
      label: "Key Support",
      locked: false,
      visibility: "all",
      payload: { kind: "hline", price: 62000 },
    };

    // Mutations rejected without cookie
    expect(
      (await invokeApp(app, "POST", "/api/drawings", {}, sampleHline)).status
    ).toBe(401);
    expect(
      (await invokeApp(app, "PUT", "/api/drawings/draw:hline:1", {}, sampleHline))
        .status
    ).toBe(401);
    expect(
      (await invokeApp(app, "DELETE", "/api/drawings/draw:hline:1")).status
    ).toBe(401);

    // Log in
    const login = await invokeApp(
      app,
      "POST",
      "/api/auth/login",
      {},
      { password: "drawings-secret" }
    );
    expect(login.status).toBe(200);
    const rawCookie = login.headers["set-cookie"];
    const cookiePair =
      ((Array.isArray(rawCookie) ? rawCookie[0] : rawCookie) ?? "").split(
        ";"
      )[0] ?? "";

    // Validation failures return 400
    const badColor = await invokeApp(
      app,
      "POST",
      "/api/drawings",
      { cookie: cookiePair },
      { ...sampleHline, color: "not-a-hex" }
    );
    expect(badColor.status).toBe(400);

    const badPos = await invokeApp(
      app,
      "POST",
      "/api/drawings",
      { cookie: cookiePair },
      {
        id: "draw:pos:bad",
        symbol: "BTCUSDT",
        sourceTf: "1h",
        kind: "long_position",
        color: "#26a69a",
        label: "Long",
        locked: false,
        visibility: "downward",
        payload: {
          kind: "long_position",
          startTime: 1_700_000_000,
          endTime: 1_700_072_000,
          entry: 100,
          stopLoss: 105, // invalid for long
          takeProfit: 110,
        },
      }
    );
    expect(badPos.status).toBe(400);

    // Create hline and long_position
    const createH = await invokeApp(
      app,
      "POST",
      "/api/drawings",
      { cookie: cookiePair },
      sampleHline
    );
    expect(createH.status).toBe(201);

    const createLong = await invokeApp(
      app,
      "POST",
      "/api/drawings",
      { cookie: cookiePair },
      {
        id: "draw:pos:1",
        symbol: "BTCUSDT",
        sourceTf: "4h",
        kind: "long_position",
        color: "#26a69a",
        label: "Long Idea",
        locked: false,
        visibility: "downward",
        payload: {
          kind: "long_position",
          startTime: 1_700_000_000,
          endTime: 1_700_080_000,
          entry: 60000,
          stopLoss: 59000,
          takeProfit: 63000,
        },
      }
    );
    expect(createLong.status).toBe(201);

    const list1 = await invokeApp(app, "GET", "/api/drawings?symbol=BTCUSDT");
    expect((list1.json() as { drawings: unknown[] }).drawings).toHaveLength(2);

    // Update via PUT
    const updated = await invokeApp(
      app,
      "PUT",
      "/api/drawings/draw:hline:1",
      { cookie: cookiePair },
      {
        ...sampleHline,
        color: "#f7a600",
        label: "Updated H-Line",
        locked: true,
        visibility: "downward",
      }
    );
    expect(updated.status).toBe(200);
    const updatedBody = (updated.json() as {
      drawing: { color: string; label: string; locked: boolean; visibility: string };
    }).drawing;
    expect(updatedBody.color).toBe("#f7a600");
    expect(updatedBody.label).toBe("Updated H-Line");
    expect(updatedBody.locked).toBe(true);
    expect(updatedBody.visibility).toBe("downward");

    // Delete single
    const delOne = await invokeApp(
      app,
      "DELETE",
      "/api/drawings/draw:hline:1",
      { cookie: cookiePair }
    );
    expect(delOne.status).toBe(200);
    expect((delOne.json() as { deleted: boolean }).deleted).toBe(true);

    const delMissing = await invokeApp(
      app,
      "DELETE",
      "/api/drawings/nonexistent",
      { cookie: cookiePair }
    );
    expect(delMissing.status).toBe(404);

    // Clear remaining by symbol
    const clearAll = await invokeApp(
      app,
      "DELETE",
      "/api/drawings?symbol=BTCUSDT",
      { cookie: cookiePair }
    );
    expect(clearAll.status).toBe(200);
    expect((clearAll.json() as { deletedCount: number }).deletedCount).toBe(1);

    // Create hray and fib drawings and validate payload checks
    const badHray = await invokeApp(
      app,
      "POST",
      "/api/drawings",
      { cookie: cookiePair },
      {
        id: "draw:hray:bad",
        symbol: "BTCUSDT",
        sourceTf: "1h",
        kind: "hray",
        color: "#2962ff",
        label: "Bad Ray",
        locked: false,
        visibility: "all",
        payload: { kind: "hray", p1: { time: 1_700_000_000, price: -10 } },
      }
    );
    expect(badHray.status).toBe(400);

    const createHray = await invokeApp(
      app,
      "POST",
      "/api/drawings",
      { cookie: cookiePair },
      {
        id: "draw:hray:1",
        symbol: "BTCUSDT",
        sourceTf: "4h",
        kind: "hray",
        color: "#26a69a",
        label: "Ray Support",
        locked: false,
        visibility: "downward",
        payload: { kind: "hray", p1: { time: 1_700_000_000, price: 61500 } },
      }
    );
    expect(createHray.status).toBe(201);

    const createFib = await invokeApp(
      app,
      "POST",
      "/api/drawings",
      { cookie: cookiePair },
      {
        id: "draw:fib:1",
        symbol: "BTCUSDT",
        sourceTf: "1d",
        kind: "fib",
        color: "#f7a600",
        label: "OTE Fib",
        locked: false,
        visibility: "all",
        payload: {
          kind: "fib",
          p1: { time: 1_699_000_000, price: 55000 },
          p2: { time: 1_700_000_000, price: 68000 },
        },
      }
    );
    expect(createFib.status).toBe(201);

    const listAfter = await invokeApp(app, "GET", "/api/drawings?symbol=BTCUSDT");
    expect((listAfter.json() as { drawings: unknown[] }).drawings).toHaveLength(2);
  });
});
