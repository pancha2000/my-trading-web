import { describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";
import { createAppDatabase } from "../src/db.js";
import { createDerivativesStore } from "../src/derivativesStore.js";
import { parseLongShortRatio } from "../src/binance.js";
import { createApp, type FetchLike } from "../src/index.js";

function toBuffer(chunk: unknown): Buffer {
  if (Buffer.isBuffer(chunk)) return chunk;
  if (chunk instanceof Uint8Array) return Buffer.from(chunk);
  if (typeof chunk === "string") return Buffer.from(chunk, "utf8");
  return Buffer.alloc(0);
}

async function invokeApp(
  app: ReturnType<typeof createApp>,
  method: string,
  url: string
): Promise<{ status: number; json(): unknown }> {
  return new Promise((resolve) => {
    const socket = new Socket();
    const req = new IncomingMessage(socket);
    req.method = method;
    req.url = url;
    req.headers = {};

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
      if (
        chunk !== undefined &&
        chunk !== null &&
        typeof chunk !== "function"
      ) {
        chunks.push(toBuffer(chunk));
      }
      const status = res.statusCode;
      const body = Buffer.concat(chunks).toString("utf8");
      resolve({
        status,
        json: (): unknown => JSON.parse(body),
      });
      if (typeof chunk === "function") return origEnd(chunk);
      if (typeof encoding === "function") return origEnd(encoding);
      if (encoding !== undefined) return origEnd(chunk, encoding, cb);
      return origEnd(chunk);
    }) as typeof res.end;

    app(req, res);
  });
}

describe("Derivatives SQLite Store, Parsers & Cached Endpoints", () => {
  it("parses global/top long-short ratio payloads cleanly and drops invalid rows", () => {
    const parsed = parseLongShortRatio([
      {
        symbol: "BTCUSDT",
        longShortRatio: "1.4250",
        longAccount: "0.5876",
        shortAccount: "0.4124",
        timestamp: 1_700_003_600_000,
      },
      {
        symbol: "BTCUSDT",
        longShortRatio: "-1.0",
        longAccount: "0.5",
        shortAccount: "0.5",
        timestamp: 1_700_007_200_000,
      },
      {
        symbol: "BTCUSDT",
        longShortRatio: "1.2100",
        longPosition: "0.5475",
        shortPosition: "0.4525",
        timestamp: 1_700_000_000_000,
      },
    ]);

    expect(parsed).toEqual([
      {
        time: 1_700_000_000,
        longShortRatio: 1.21,
        longAccount: 0.5475,
        shortAccount: 0.4525,
      },
      {
        time: 1_700_003_600,
        longShortRatio: 1.425,
        longAccount: 0.5876,
        shortAccount: 0.4124,
      },
    ]);
  });

  it("performs idempotent SQLite upserts and causal ts_sec <= endSec queries", () => {
    const db = createAppDatabase(":memory:");
    const store = createDerivativesStore(db);

    store.upsertOpenInterest(
      "btcusdt",
      "1h",
      [
        { time: 1000, sumOpenInterest: 100, sumOpenInterestValue: 5000 },
        { time: 4600, sumOpenInterest: 120, sumOpenInterestValue: 6100 },
        { time: 8200, sumOpenInterest: 150, sumOpenInterestValue: 7800 },
      ],
      10_000
    );
    // Upsert update on same key
    store.upsertOpenInterest(
      "BTCUSDT",
      "1h",
      [{ time: 4600, sumOpenInterest: 125, sumOpenInterestValue: 6250 }],
      11_000
    );

    const causal = store.queryOpenInterest("BTCUSDT", "1h", { endSec: 4600 });
    expect(causal).toEqual([
      { time: 1000, sumOpenInterest: 100, sumOpenInterestValue: 5000 },
      { time: 4600, sumOpenInterest: 125, sumOpenInterestValue: 6250 },
    ]);

    const cov = store.getCoverage("BTCUSDT", "open_interest", "1h");
    expect(cov.count).toBe(3);
    expect(cov.minTsSec).toBe(1000);
    expect(cov.maxTsSec).toBe(8200);
    db.close();
  });

  it("serves cached & SQLite-persisted series for funding, open-interest, global-ls and top-ls", async () => {
    const dir = mkdtempSync(join(tmpdir(), "deriv-store-test-"));
    const dbPath = join(dir, "test.sqlite");
    const nowMs = 1_700_020_000_000;

    try {
      const fetcher = vi.fn<FetchLike>((url) => {
        if (url.includes("/fapi/v1/fundingRate")) {
          return Promise.resolve({
            ok: true,
            status: 200,
            json: () =>
              Promise.resolve([
                { fundingTime: 1_700_000_000_000, fundingRate: "0.0001" },
                { fundingTime: 1_700_009_600_000, fundingRate: "0.0004" },
                { fundingTime: 1_700_019_200_000, fundingRate: "0.0007" },
              ]),
          });
        }
        if (url.includes("/futures/data/openInterestHist")) {
          return Promise.resolve({
            ok: true,
            status: 200,
            json: () =>
              Promise.resolve([
                {
                  symbol: "BTCUSDT",
                  sumOpenInterest: "80000",
                  sumOpenInterestValue: "5200000000",
                  timestamp: 1_700_010_000_000,
                },
                {
                  symbol: "BTCUSDT",
                  sumOpenInterest: "82500",
                  sumOpenInterestValue: "5350000000",
                  timestamp: 1_700_013_600_000,
                },
              ]),
          });
        }
        if (url.includes("/futures/data/globalLongShortAccountRatio")) {
          return Promise.resolve({
            ok: true,
            status: 200,
            json: () =>
              Promise.resolve([
                {
                  symbol: "BTCUSDT",
                  longShortRatio: "1.6",
                  longAccount: "0.615",
                  shortAccount: "0.385",
                  timestamp: 1_700_013_600_000,
                },
              ]),
          });
        }
        if (url.includes("/futures/data/topLongShortPositionRatio")) {
          return Promise.resolve({
            ok: true,
            status: 200,
            json: () =>
              Promise.resolve([
                {
                  symbol: "BTCUSDT",
                  longShortRatio: "1.9",
                  longAccount: "0.655",
                  shortAccount: "0.345",
                  timestamp: 1_700_013_600_000,
                },
              ]),
          });
        }
        return Promise.resolve({
          ok: false,
          status: 404,
          json: () => Promise.resolve({}),
        });
      });

      const app1 = createApp({
        dbPath,
        fetcher,
        now: () => nowMs,
        disableRateLimit: true,
        enableScheduler: false,
      });

      // 1) Initial funding fetch + causal endTime cutoff check
      const r1 = await invokeApp(
        app1,
        "GET",
        "/api/derivatives/funding?symbol=BTCUSDT&endTime=1700010000"
      );
      expect(r1.status).toBe(200);
      const j1 = r1.json() as {
        cached: boolean;
        points: { fundingTime: number; fundingRate: number }[];
      };
      expect(j1.cached).toBe(false);
      // Point at 1_700_019_200 must be excluded by endTime=1700010000!
      expect(j1.points).toEqual([
        { fundingTime: 1_700_000_000, fundingRate: 0.0001 },
        { fundingTime: 1_700_009_600, fundingRate: 0.0004 },
      ]);
      expect(fetcher).toHaveBeenCalledTimes(1);

      // 2) Repeat request serves from cache with 0 new upstream calls
      const r2 = await invokeApp(
        app1,
        "GET",
        "/api/derivatives/funding?symbol=BTCUSDT&endTime=1700010000"
      );
      expect(r2.status).toBe(200);
      expect((r2.json() as { cached: boolean }).cached).toBe(true);
      expect(fetcher).toHaveBeenCalledTimes(1);

      // 3) Open Interest, Global L/S, Top L/S endpoints
      const oiRes = await invokeApp(
        app1,
        "GET",
        "/api/derivatives/open-interest?symbol=BTCUSDT&period=1h"
      );
      expect(oiRes.status).toBe(200);
      expect((oiRes.json() as { count: number }).count).toBe(2);

      const glsRes = await invokeApp(
        app1,
        "GET",
        "/api/derivatives/global-long-short?symbol=BTCUSDT&period=1h"
      );
      expect(glsRes.status).toBe(200);
      expect((glsRes.json() as { points: { longShortRatio: number }[] }).points[0]?.longShortRatio).toBe(1.6);

      const tlsRes = await invokeApp(
        app1,
        "GET",
        "/api/derivatives/top-long-short?symbol=BTCUSDT&period=1h"
      );
      expect(tlsRes.status).toBe(200);
      expect((tlsRes.json() as { points: { longShortRatio: number }[] }).points[0]?.longShortRatio).toBe(1.9);
      expect(fetcher).toHaveBeenCalledTimes(4);

      // 4) Second fresh app instance pointing at same SQLite file serves fresh SQLite rows without upstream calls
      const fetcher2 = vi.fn<FetchLike>(() =>
        Promise.resolve({
          ok: false,
          status: 500,
          json: () => Promise.resolve({}),
        })
      );
      const app2 = createApp({
        dbPath,
        fetcher: fetcher2,
        now: () => nowMs + 60_000,
        disableRateLimit: true,
        enableScheduler: false,
      });
      const rPersisted = await invokeApp(
        app2,
        "GET",
        "/api/derivatives/open-interest?symbol=BTCUSDT&period=1h"
      );
      expect(rPersisted.status).toBe(200);
      const jPersisted = rPersisted.json() as { cached: boolean; count: number };
      expect(jPersisted.cached).toBe(true);
      expect(jPersisted.count).toBe(2);
      expect(fetcher2).not.toHaveBeenCalled();

      // 5) Validation rejects bad symbol / bad period
      const badSym = await invokeApp(app2, "GET", "/api/derivatives/funding?symbol=bad!");
      expect(badSym.status).toBe(400);
      const badPeriod = await invokeApp(
        app2,
        "GET",
        "/api/derivatives/open-interest?symbol=BTCUSDT&period=99m"
      );
      expect(badPeriod.status).toBe(400);
    } finally {
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch {
        // Ignore transient Windows file lock on open SQLite handle inside createApp
      }
    }
  });
});
