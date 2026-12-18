import { describe, expect, it } from "vitest";
import {
  analyze,
  createIntlNyTimeResolver,
  DEFAULT_ENGINE_CONFIG,
  detectSessions,
  IncrementalEngineSession,
  isTimestampInKillZone,
  selectSessionLevels,
  selectSessionSweeps,
  type Candle,
} from "../src/index.js";

function makeHourlySeries(startIso: string, hours: number): Candle[] {
  const startSec = Math.floor(Date.parse(startIso) / 1000);
  const candles: Candle[] = [];
  for (let i = 0; i < hours; i++) {
    const base = 100 + (i % 12);
    candles.push({
      time: startSec + i * 3600,
      open: base,
      high: base + 2,
      low: base - 2,
      close: base + 0.5,
      volume: 100,
    });
  }
  return candles;
}

describe("sessions and NY kill zones", () => {
  it("tracks fixed UTC Asia/London/New York bands and overlaps", () => {
    // 2025-02-10 00:00Z to 2025-02-11 00:00Z (25 hours so NY 21:00Z closes cleanly)
    const candles = makeHourlySeries("2025-02-10T00:00:00Z", 25);
    const asiaStart = Math.floor(Date.parse("2025-02-10T00:00:00Z") / 1000);
    // Custom extremes inside Asia & London
    const c2 = candles[2];
    const c10 = candles[10];
    if (!c2 || !c10) throw new Error("missing test candle");
    candles[2] = { ...c2, high: 155, low: 90 }; // 02:00Z inside Asia
    candles[10] = { ...c10, high: 160, low: 85 }; // 10:00Z inside London

    const result = detectSessions(candles);
    const asia = result.bands.find(
      (b) => b.kind === "asia" && b.dayKey === 20250210
    );
    const london = result.bands.find(
      (b) => b.kind === "london" && b.dayKey === 20250210
    );
    const ny = result.bands.find(
      (b) => b.kind === "newYork" && b.dayKey === 20250210
    );

    expect(asia).toMatchObject({
      startTime: asiaStart,
      endTime: asiaStart + 7 * 3600,
      high: 155,
      low: 90,
      closed: true,
      closedAt: asiaStart + 8 * 3600,
    });
    expect(london).toMatchObject({
      startTime: asiaStart + 7 * 3600, // overlaps Asia at 07:00Z
      endTime: asiaStart + 15 * 3600,
      high: 160,
      low: 85,
      closed: true,
      closedAt: asiaStart + 16 * 3600,
    });
    expect(ny).toMatchObject({
      startTime: asiaStart + 12 * 3600, // overlaps London 12:00-16:00Z
      endTime: asiaStart + 20 * 3600,
      closed: true,
      closedAt: asiaStart + 21 * 3600,
    });
  });

  it("shifts NY kill zones accurately across US DST spring-forward and fall-back", () => {
    const resolver = createIntlNyTimeResolver();

    // Spring-forward: 2025-03-09 02:00 EST -> 03:00 EDT
    // Compare 2025-03-08 (EST, UTC-5) vs 2025-03-10 (EDT, UTC-4)
    const springWindow = makeHourlySeries("2025-03-08T00:00:00Z", 72);
    const springRes = detectSessions(springWindow, resolver);

    const kzOnMar8 = springRes.killZones.filter((k) => k.dayKey === 20250308);
    const mar8NyAm = kzOnMar8.find((k) => k.kind === "nyAmKz");
    const mar8London = kzOnMar8.find((k) => k.kind === "londonKz");
    const mar8LondonClose = kzOnMar8.find((k) => k.kind === "londonCloseKz");

    // In EST (UTC-5): London KZ 02:00-05:00 NY = 07:00-10:00Z, NY AM 07:00-10:00 NY = 12:00-15:00Z
    expect(mar8London?.startTime).toBe(Date.parse("2025-03-08T07:00:00Z") / 1000);
    expect(mar8London?.endTime).toBe(Date.parse("2025-03-08T09:00:00Z") / 1000);
    expect(mar8NyAm?.startTime).toBe(Date.parse("2025-03-08T12:00:00Z") / 1000);
    expect(mar8NyAm?.endTime).toBe(Date.parse("2025-03-08T14:00:00Z") / 1000);
    expect(mar8LondonClose?.startTime).toBe(
      Date.parse("2025-03-08T15:00:00Z") / 1000
    );
    expect(mar8LondonClose?.endTime).toBe(
      Date.parse("2025-03-08T16:00:00Z") / 1000
    );

    // After spring-forward (2025-03-10, EDT UTC-4): shifts 1h earlier in UTC
    const kzOnMar10 = springRes.killZones.filter((k) => k.dayKey === 20250310);
    const mar10London = kzOnMar10.find((k) => k.kind === "londonKz");
    const mar10NyAm = kzOnMar10.find((k) => k.kind === "nyAmKz");
    const mar10LondonClose = kzOnMar10.find((k) => k.kind === "londonCloseKz");

    expect(mar10London?.startTime).toBe(
      Date.parse("2025-03-10T06:00:00Z") / 1000
    );
    expect(mar10London?.endTime).toBe(Date.parse("2025-03-10T08:00:00Z") / 1000);
    expect(mar10NyAm?.startTime).toBe(Date.parse("2025-03-10T11:00:00Z") / 1000);
    expect(mar10NyAm?.endTime).toBe(Date.parse("2025-03-10T13:00:00Z") / 1000);
    expect(mar10LondonClose?.startTime).toBe(
      Date.parse("2025-03-10T14:00:00Z") / 1000
    );
    expect(mar10LondonClose?.endTime).toBe(
      Date.parse("2025-03-10T15:00:00Z") / 1000
    );

    // Causal timestamp Kill Zone lookup (EDT vs non-KZ NY afternoon)
    expect(
      isTimestampInKillZone(Date.parse("2025-03-10T06:30:00Z") / 1000, resolver)
    ).toMatchObject({ inKillZone: true, kind: "londonKz" });
    expect(
      isTimestampInKillZone(Date.parse("2025-03-10T11:30:00Z") / 1000, resolver)
    ).toMatchObject({ inKillZone: true, kind: "nyAmKz" });
    expect(
      isTimestampInKillZone(Date.parse("2025-03-10T18:00:00Z") / 1000, resolver)
    ).toEqual({ inKillZone: false, kind: null, label: null });

    // Fall-back: 2025-11-02 02:00 EDT -> 01:00 EST (at 06:00 UTC)
    const fallWindow = makeHourlySeries("2025-11-01T00:00:00Z", 48);
    const fallRes = detectSessions(fallWindow, resolver);

    const nov1NyAm = fallRes.killZones.find(
      (k) => k.dayKey === 20251101 && k.kind === "nyAmKz"
    );
    const nov2London = fallRes.killZones.find(
      (k) => k.dayKey === 20251102 && k.kind === "londonKz"
    );
    const nov2NyAm = fallRes.killZones.find(
      (k) => k.dayKey === 20251102 && k.kind === "nyAmKz"
    );

    // Nov 1 (EDT): NY AM = 11:00Z; Nov 2 (EST after 06:00Z): London KZ = 07:00Z, NY AM = 12:00Z
    expect(nov1NyAm?.startTime).toBe(Date.parse("2025-11-01T11:00:00Z") / 1000);
    expect(nov2London?.startTime).toBe(
      Date.parse("2025-11-02T07:00:00Z") / 1000
    );
    expect(nov2NyAm?.startTime).toBe(Date.parse("2025-11-02T12:00:00Z") / 1000);
  });

  it("freezes session high/low strictly at session end and applies liquidity sweep vs consume rules", () => {
    const startSec = Math.floor(Date.parse("2025-04-01T00:00:00Z") / 1000);
    // 14 hourly candles: 00:00Z..13:00Z
    const candles: Candle[] = [];
    for (let h = 0; h < 14; h++) {
      candles.push({
        time: startSec + h * 3600,
        open: 100,
        high: h === 3 ? 120 : 110,
        low: h === 5 ? 80 : 90,
        close: 100,
        volume: 50,
      });
    }

    // Before 08:00Z (at 07:00Z close), Asia high/low level must NOT be emitted yet
    const midAsia = detectSessions(candles.slice(0, 8));
    expect(
      midAsia.levels.filter((l) => l.sessionKind === "asia")
    ).toHaveLength(0);

    // At 08:00Z close, Asia H/L freeze and become active starting at 00:00Z
    const atEnd = detectSessions(candles.slice(0, 9));
    const asiaHigh = atEnd.levels.find(
      (l) => l.sessionKind === "asia" && l.side === "high"
    );
    const asiaLow = atEnd.levels.find(
      (l) => l.sessionKind === "asia" && l.side === "low"
    );
    expect(asiaHigh).toMatchObject({
      price: 120,
      startTime: startSec,
      formedAt: startSec + 8 * 3600,
      status: "active",
    });
    expect(asiaLow).toMatchObject({
      price: 80,
      startTime: startSec,
      formedAt: startSec + 8 * 3600,
      status: "active",
    });

    // At 09:00Z: wick above 120 and close at 119 -> swept, still active!
    candles[9] = {
      time: startSec + 9 * 3600,
      open: 115,
      high: 123,
      low: 110,
      close: 119,
      volume: 50,
    };
    // At 10:00Z: wick below 80 and close at 82 -> Asia low swept!
    candles[10] = {
      time: startSec + 10 * 3600,
      open: 85,
      high: 90,
      low: 77,
      close: 82,
      volume: 50,
    };
    // At 11:00Z: body close above 120 -> Asia high consumed!
    candles[11] = {
      time: startSec + 11 * 3600,
      open: 118,
      high: 126,
      low: 117,
      close: 124,
      volume: 50,
    };
    // At 12:00Z: another wick above 120 must NOT emit another sweep because Asia high is consumed
    candles[12] = {
      time: startSec + 12 * 3600,
      open: 120,
      high: 125,
      low: 118,
      close: 119,
      volume: 50,
    };

    const finalRes = detectSessions(candles);
    const finalHigh = finalRes.levels.find((l) => l.id === asiaHigh?.id);
    const finalLow = finalRes.levels.find((l) => l.id === asiaLow?.id);

    expect(finalHigh?.status).toBe("consumed");
    expect(finalHigh?.sweptAt).toBe(startSec + 9 * 3600);
    expect(finalHigh?.consumedAt).toBe(startSec + 11 * 3600);

    expect(finalLow?.status).toBe("swept");
    expect(finalLow?.sweptAt).toBe(startSec + 10 * 3600);
    expect(finalLow?.consumedAt).toBeUndefined();

    const asiaSweeps = finalRes.sweeps.filter((s) => s.sessionKind === "asia");
    expect(asiaSweeps).toHaveLength(2);
    expect(asiaSweeps[0]).toMatchObject({
      side: "high",
      time: startSec + 9 * 3600,
    });
    expect(asiaSweeps[1]).toMatchObject({
      side: "low",
      time: startSec + 10 * 3600,
    });

    // Selection helpers omit consumed levels and filter by session kind
    const visibleLevels = selectSessionLevels(
      finalRes.levels,
      100,
      new Set(["asia"]),
      true
    );
    expect(visibleLevels.map((l) => l.id)).toEqual([asiaLow?.id]);
    expect(selectSessionSweeps(finalRes.sweeps, new Set(["london"]))).toHaveLength(
      0
    );
  });

  it("matches between IncrementalEngineSession and analyze()", () => {
    const candles = makeHourlySeries("2025-05-01T00:00:00Z", 50);
    const full = analyze(candles, DEFAULT_ENGINE_CONFIG);

    const session = new IncrementalEngineSession();
    let inc = session.reset(candles.slice(0, 30), DEFAULT_ENGINE_CONFIG);
    for (let i = 30; i < candles.length; i++) {
      const candle = candles[i];
      if (!candle) continue;
      inc = session.append(candle, DEFAULT_ENGINE_CONFIG);
    }

    expect(inc.sessions).toEqual(full.sessions);
  });

  it("satisfies causal prefix no-look-ahead across bands, kill zones, levels, and sweeps", () => {
    const startSec = Math.floor(Date.parse("2025-06-02T00:00:00Z") / 1000);
    const candles: Candle[] = [];
    for (let i = 0; i < 64; i++) {
      const wave = Math.sin(i / 4) * 15;
      candles.push({
        time: startSec + i * 3600,
        open: 100 + wave,
        high: 108 + wave + (i % 7),
        low: 92 + wave - (i % 5),
        close: 101 + wave,
        volume: 100,
      });
    }

    const full = analyze(candles, DEFAULT_ENGINE_CONFIG);
    for (const k of [4, 8, 13, 18, 25, 36, 48, 60]) {
      const candleK = candles[k];
      if (!candleK) throw new Error("missing checkpoint candle");
      const cutoff = candleK.time;
      const prefix = analyze(candles.slice(0, k + 1), DEFAULT_ENGINE_CONFIG);

      expect(prefix.sessions.sweeps).toEqual(
        full.sessions.sweeps.filter((s) => s.formedAt <= cutoff)
      );

      expect(
        prefix.sessions.levels.map((l) => ({
          id: l.id,
          price: l.price,
          startTime: l.startTime,
          formedAt: l.formedAt,
          status: l.status,
        }))
      ).toEqual(
        full.sessions.levels
          .filter((l) => l.formedAt <= cutoff)
          .map((l) => ({
            id: l.id,
            price: l.price,
            startTime: l.startTime,
            formedAt: l.formedAt,
            status:
              l.consumedAt !== undefined && l.consumedAt <= cutoff
                ? "consumed"
                : l.sweptAt !== undefined && l.sweptAt <= cutoff
                  ? "swept"
                  : "active",
          }))
      );

      expect(
        prefix.sessions.killZones.map((kz) => ({
          id: kz.id,
          startTime: kz.startTime,
          formedAt: kz.formedAt,
          closed: kz.closed,
        }))
      ).toEqual(
        full.sessions.killZones
          .filter((kz) => kz.formedAt <= cutoff)
          .map((kz) => ({
            id: kz.id,
            startTime: kz.startTime,
            formedAt: kz.formedAt,
            closed: kz.closedAt !== undefined && kz.closedAt <= cutoff,
          }))
      );
    }
  });
});
