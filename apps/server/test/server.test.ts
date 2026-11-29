import { describe, expect, it, vi } from "vitest";
import { IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";
import { createApp, type FetchLike } from "../src/index.js";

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
  headers: Record<string, string> = {}
): Promise<TestResponse> {
  return new Promise((resolve) => {
    const socket = new Socket();
    const req = new IncomingMessage(socket);
    req.method = method;
    req.url = url;
    req.headers = Object.fromEntries(
      Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v])
    );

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
      if (typeof encoding === "function") {
        return origWrite(chunk, encoding);
      }
      if (encoding !== undefined) {
        return origWrite(chunk, encoding, cb);
      }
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
    req.emit("end");
  });
}

describe("server routes", () => {
  it("caches exchangeInfo for 1 hour and validates kline parameters", async () => {
    let clock = 1_700_000_000_000;
    const fetcher = vi.fn<FetchLike>((url: string) => {
      if (url.includes("/exchangeInfo")) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () =>
            Promise.resolve({
              symbols: [
                {
                  symbol: "BTCUSDT",
                  baseAsset: "BTC",
                  quoteAsset: "USDT",
                  contractType: "PERPETUAL",
                  status: "TRADING",
                  filters: [{ filterType: "PRICE_FILTER", tickSize: "0.10" }],
                },
              ],
            }),
        });
      }
      if (url.includes("/klines")) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () =>
            Promise.resolve([
              [1_700_000_000_000, "50000", "50100", "49900", "50050", "123"],
            ]),
        });
      }
      return Promise.resolve({
        ok: true,
        status: 200,
        json: () => Promise.resolve({ serverTime: clock }),
      });
    });

    const app = createApp({
      fetcher,
      now: () => clock,
      allowedOrigins: ["http://127.0.0.1:5173"],
      disableRateLimit: true,
    });

    const s1 = await invokeApp(app, "GET", "/api/symbols");
    expect(s1.status).toBe(200);
    const body1 = s1.json() as { symbols: unknown[] };
    expect(body1.symbols).toHaveLength(1);

    // Cached within 1 hour
    clock += 30 * 60 * 1000;
    const s2 = await invokeApp(app, "GET", "/api/symbols");
    expect(s2.status).toBe(200);
    expect(fetcher).toHaveBeenCalledTimes(1);

    // Invalid interval rejected
    const bad = await invokeApp(
      app,
      "GET",
      "/api/klines?symbol=BTCUSDT&interval=2m"
    );
    expect(bad.status).toBe(400);

    // Valid klines fetched and cached
    const k1 = await invokeApp(
      app,
      "GET",
      "/api/klines?symbol=BTCUSDT&interval=15m&limit=100"
    );
    expect(k1.status).toBe(200);
    const kBody = k1.json() as { candles: unknown[] };
    expect(kBody.candles).toHaveLength(1);
    expect(fetcher).toHaveBeenCalledTimes(2);

    // Cached hit for same kline query
    const k2 = await invokeApp(
      app,
      "GET",
      "/api/klines?symbol=BTCUSDT&interval=15m&limit=100"
    );
    expect(k2.status).toBe(200);
    expect(fetcher).toHaveBeenCalledTimes(2);

    // Closed CORS rejects disallowed origin and allows configured origin
    const blocked = await invokeApp(app, "GET", "/api/health", {
      Origin: "https://evil.example",
    });
    expect(blocked.status).toBe(403);

    const allowed = await invokeApp(app, "GET", "/api/health", {
      Origin: "http://127.0.0.1:5173",
    });
    expect(allowed.status).toBe(200);
    expect(allowed.headers["access-control-allow-origin"]).toBe(
      "http://127.0.0.1:5173"
    );
  });
});
