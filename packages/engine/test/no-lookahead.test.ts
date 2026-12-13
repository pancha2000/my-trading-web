import { describe, expect, it } from "vitest";
import {
  analyze,
  computeVolumeProfileWindow,
  DEFAULT_ENGINE_CONFIG,
  type Candle,
} from "../src/index.js";

function generateSyntheticSeries(length: number): Candle[] {
  const out: Candle[] = [];
  let price = 50000;
  for (let i = 0; i < length; i++) {
    // Deterministic multi-frequency wave to create realistic swings and clusters
    const wave =
      Math.sin(i / 7) * 450 + Math.cos(i / 17) * 800 + Math.sin(i / 3) * 180;
    const open = price;
    const close = 50000 + wave;
    const high = Math.max(open, close) + 120 + ((i * 37) % 90);
    const low = Math.min(open, close) - 120 - ((i * 53) % 90);
    out.push({
      time: 1_700_000_000 + i * 900,
      open,
      high,
      low,
      close,
      volume: 100 + (i % 50) * 10,
    });
    price = close;
  }
  return out;
}

describe("no look-ahead property", () => {
  it("prefix runs match full-run items formed on or before candle k", () => {
    const candles = generateSyntheticSeries(260);
    const full = analyze(candles, DEFAULT_ENGINE_CONFIG);

    const checkpoints = [30, 55, 80, 110, 145, 180, 215, 240];
    for (const k of checkpoints) {
      const prefixCandles = candles.slice(0, k + 1);
      const cutoff = candles[k]?.time ?? 0;
      const prefix = analyze(prefixCandles, DEFAULT_ENGINE_CONFIG);

      // ATR prefix invariance
      expect(prefix.atr).toEqual(full.atr.slice(0, k + 1));

      // Swings invariance
      expect(prefix.swings.internal).toEqual(
        full.swings.internal.filter((s) => s.formedAt <= cutoff)
      );
      expect(prefix.swings.major).toEqual(
        full.swings.major.filter((s) => s.formedAt <= cutoff)
      );

      // Market structure labels invariance (formation fields + status as of cutoff)
      const expectedLabels = full.structure.labels
        .filter((l) => l.formedAt <= cutoff)
        .map((l) =>
          l.supersededAt !== undefined && l.supersededAt <= cutoff
            ? l
            : {
                id: l.id,
                swingId: l.swingId,
                type: l.type,
                label: l.label,
                price: l.price,
                pivotTime: l.pivotTime,
                pivotIndex: l.pivotIndex,
                formedAt: l.formedAt,
                status: "active" as const,
              }
        );
      expect(prefix.structure.labels).toEqual(expectedLabels);

      // BOS / CHoCH and sweep invariance
      expect(prefix.structureBreaks.internal).toEqual(
        full.structureBreaks.internal.filter((b) => b.formedAt <= cutoff)
      );
      expect(prefix.structureBreaks.major).toEqual(
        full.structureBreaks.major.filter((b) => b.formedAt <= cutoff)
      );
      expect(prefix.sweeps.internal).toEqual(
        full.sweeps.internal.filter((s) => s.formedAt <= cutoff)
      );
      expect(prefix.sweeps.major).toEqual(
        full.sweeps.major.filter((s) => s.formedAt <= cutoff)
      );

      // FVG invariance (immutable formation bounds + causal status as of cutoff)
      const expectedFvgs = full.fvgs
        .filter((f) => f.formedAt <= cutoff)
        .map((f) => {
          const isFilled = f.filledAt !== undefined && f.filledAt <= cutoff;
          const isExpired = f.expiredAt !== undefined && f.expiredAt <= cutoff;
          const isMitigated =
            f.mitigatedAt !== undefined && f.mitigatedAt <= cutoff;
          return {
            id: f.id,
            direction: f.direction,
            initialLow: f.initialLow,
            initialHigh: f.initialHigh,
            formedAt: f.formedAt,
            formIndex: f.formIndex,
            startTime: f.startTime,
            status: isFilled
              ? "filled"
              : isExpired
                ? "expired"
                : isMitigated
                  ? "partially_mitigated"
                  : "open",
          };
        });
      const actualFvgs = prefix.fvgs.map((f) => ({
        id: f.id,
        direction: f.direction,
        initialLow: f.initialLow,
        initialHigh: f.initialHigh,
        formedAt: f.formedAt,
        formIndex: f.formIndex,
        startTime: f.startTime,
        status: f.status,
      }));
      expect(actualFvgs).toEqual(expectedFvgs);

      // IFVG invariance (immutable formation + causal status as of cutoff)
      const expectedIfvgs = full.ifvgs
        .filter((z) => z.formedAt <= cutoff)
        .map((z) => {
          const isInv =
            z.invalidatedAt !== undefined && z.invalidatedAt <= cutoff;
          const isTested = z.testedAt !== undefined && z.testedAt <= cutoff;
          return {
            id: z.id,
            sourceFvgId: z.sourceFvgId,
            direction: z.direction,
            low: z.low,
            high: z.high,
            formedAt: z.formedAt,
            formIndex: z.formIndex,
            startTime: z.startTime,
            status: isInv ? "invalidated" : isTested ? "tested" : "open",
          };
        });
      const actualIfvgs = prefix.ifvgs.map((z) => ({
        id: z.id,
        sourceFvgId: z.sourceFvgId,
        direction: z.direction,
        low: z.low,
        high: z.high,
        formedAt: z.formedAt,
        formIndex: z.formIndex,
        startTime: z.startTime,
        status: z.status,
      }));
      expect(actualIfvgs).toEqual(expectedIfvgs);

      // Order Blocks & Breakers invariance (immutable formation + causal status as of cutoff)
      for (const scope of ["internal", "major"] as const) {
        const expectedObs = full.orderBlocks[scope]
          .filter((ob) => ob.formedAt <= cutoff)
          .map((ob) => {
            const isInvalid =
              ob.invalidatedAt !== undefined && ob.invalidatedAt <= cutoff;
            const isTested =
              ob.testedAt !== undefined && ob.testedAt <= cutoff;
            return {
              id: ob.id,
              direction: ob.direction,
              scope: ob.scope,
              originTime: ob.originTime,
              obTime: ob.obTime,
              low: ob.low,
              high: ob.high,
              quality: ob.quality,
              formedAt: ob.formedAt,
              status: isInvalid
                ? "invalidated"
                : isTested
                  ? "tested"
                  : "active",
            };
          });
        const actualObs = prefix.orderBlocks[scope].map((ob) => ({
          id: ob.id,
          direction: ob.direction,
          scope: ob.scope,
          originTime: ob.originTime,
          obTime: ob.obTime,
          low: ob.low,
          high: ob.high,
          quality: ob.quality,
          formedAt: ob.formedAt,
          status: ob.status,
        }));
        expect(actualObs).toEqual(expectedObs);

        const expectedBreakers = full.breakers[scope]
          .filter((b) => b.formedAt <= cutoff)
          .map((b) => {
            const isInv =
              b.invalidatedAt !== undefined && b.invalidatedAt <= cutoff;
            const isTested = b.testedAt !== undefined && b.testedAt <= cutoff;
            return {
              id: b.id,
              sourceObId: b.sourceObId,
              direction: b.direction,
              scope: b.scope,
              low: b.low,
              high: b.high,
              quality: b.quality,
              formedAt: b.formedAt,
              status: isInv ? "invalidated" : isTested ? "tested" : "active",
            };
          });
        const actualBreakers = prefix.breakers[scope].map((b) => ({
          id: b.id,
          sourceObId: b.sourceObId,
          direction: b.direction,
          scope: b.scope,
          low: b.low,
          high: b.high,
          quality: b.quality,
          formedAt: b.formedAt,
          status: b.status,
        }));
        expect(actualBreakers).toEqual(expectedBreakers);
      }

      // Liquidity levels & sweeps invariance
      const expectedLevels = full.liquidity.levels
        .filter((l) => l.formedAt <= cutoff)
        .map((l) => {
          const isConsumed =
            l.consumedAt !== undefined && l.consumedAt <= cutoff;
          const isExpired =
            l.expiredAt !== undefined && l.expiredAt <= cutoff;
          const isSwept = l.sweptAt !== undefined && l.sweptAt <= cutoff;
          return {
            id: l.id,
            kind: l.kind,
            side: l.side,
            price: l.price,
            startTime: l.startTime,
            formedAt: l.formedAt,
            status: isConsumed
              ? "consumed"
              : isExpired
                ? "expired"
                : isSwept
                  ? "swept"
                  : "active",
          };
        });
      const actualLevels = prefix.liquidity.levels.map((l) => ({
        id: l.id,
        kind: l.kind,
        side: l.side,
        price: l.price,
        startTime: l.startTime,
        formedAt: l.formedAt,
        status: l.status,
      }));
      expect(actualLevels).toEqual(expectedLevels);

      expect(prefix.liquidity.sweeps).toEqual(
        full.liquidity.sweeps.filter((s) => s.formedAt <= cutoff)
      );

      // Premium / Discount invariance
      const expectedPd = full.premiumDiscount
        .filter((r) => r.formedAt <= cutoff)
        .map((r) =>
          r.supersededAt !== undefined && r.supersededAt <= cutoff
            ? r
            : {
                id: r.id,
                high: r.high,
                low: r.low,
                equilibrium: r.equilibrium,
                oteLow: r.oteLow,
                oteHigh: r.oteHigh,
                legDirection: r.legDirection,
                startTime: r.startTime,
                formedAt: r.formedAt,
                status: "active" as const,
              }
        );
      expect(prefix.premiumDiscount).toEqual(expectedPd);

      // Sessions & kill zones invariance
      expect(prefix.sessions.sweeps).toEqual(
        full.sessions.sweeps.filter((s) => s.formedAt <= cutoff)
      );
      expect(
        prefix.sessions.levels.map((l) => ({
          id: l.id,
          sessionKind: l.sessionKind,
          side: l.side,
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
            sessionKind: l.sessionKind,
            side: l.side,
            price: l.price,
            startTime: l.startTime,
            formedAt: l.formedAt,
            status:
              l.consumedAt !== undefined && l.consumedAt <= cutoff
                ? ("consumed" as const)
                : l.sweptAt !== undefined && l.sweptAt <= cutoff
                  ? ("swept" as const)
                  : ("active" as const),
          }))
      );
      expect(
        prefix.sessions.bands.map((b) => ({
          id: b.id,
          kind: b.kind,
          dayKey: b.dayKey,
          startTime: b.startTime,
          formedAt: b.formedAt,
          closed: b.closed,
        }))
      ).toEqual(
        full.sessions.bands
          .filter((b) => b.formedAt <= cutoff)
          .map((b) => ({
            id: b.id,
            kind: b.kind,
            dayKey: b.dayKey,
            startTime: b.startTime,
            formedAt: b.formedAt,
            closed: b.closedAt !== undefined && b.closedAt <= cutoff,
          }))
      );
      expect(
        prefix.sessions.killZones.map((kz) => ({
          id: kz.id,
          kind: kz.kind,
          dayKey: kz.dayKey,
          startTime: kz.startTime,
          formedAt: kz.formedAt,
          closed: kz.closed,
        }))
      ).toEqual(
        full.sessions.killZones
          .filter((kz) => kz.formedAt <= cutoff)
          .map((kz) => ({
            id: kz.id,
            kind: kz.kind,
            dayKey: kz.dayKey,
            startTime: kz.startTime,
            formedAt: kz.formedAt,
            closed: kz.closedAt !== undefined && kz.closedAt <= cutoff,
          }))
      );

      // Displacement & Inducement invariance
      expect(prefix.displacements).toEqual(
        full.displacements.filter((d) => d.formedAt <= cutoff)
      );

      const expectedIdms = full.inducements
        .filter((idm) => idm.formedAt <= cutoff)
        .map((idm) =>
          idm.takenAt !== undefined && idm.takenAt <= cutoff
            ? idm
            : {
                id: idm.id,
                direction: idm.direction,
                side: idm.side,
                breakId: idm.breakId,
                breakType: idm.breakType,
                breakTime: idm.breakTime,
                swingId: idm.swingId,
                price: idm.price,
                pivotTime: idm.pivotTime,
                pivotIndex: idm.pivotIndex,
                formedAt: idm.formedAt,
                status: "active" as const,
              }
        );
      expect(prefix.inducements).toEqual(expectedIdms);

      // Trade setup invariance (immutable entry/SL/TP/score + causal lifecycle status as of cutoff)
      const expectedSetups = full.tradeSetups
        .filter((s) => s.formedAt <= cutoff)
        .map((s) => {
          const isExpired = s.expiredAt !== undefined && s.expiredAt <= cutoff;
          const isStopped = s.stoppedAt !== undefined && s.stoppedAt <= cutoff;
          const isTp2 = s.tp2At !== undefined && s.tp2At <= cutoff;
          const isTp1 = s.tp1At !== undefined && s.tp1At <= cutoff;
          const isFilled = s.filledAt !== undefined && s.filledAt <= cutoff;
          return {
            id: s.id,
            direction: s.direction,
            entry: s.entry,
            stopLoss: s.stopLoss,
            tp1: s.tp1,
            tp2: s.tp2,
            score: s.score,
            formedAt: s.formedAt,
            status: isExpired
              ? ("expired" as const)
              : isStopped
                ? ("stopped" as const)
                : isTp2
                  ? ("tp2" as const)
                  : isTp1
                    ? ("tp1" as const)
                    : isFilled
                      ? ("active" as const)
                      : ("pending" as const),
          };
        });
      const actualSetups = prefix.tradeSetups.map((s) => ({
        id: s.id,
        direction: s.direction,
        entry: s.entry,
        stopLoss: s.stopLoss,
        tp1: s.tp1,
        tp2: s.tp2,
        score: s.score,
        formedAt: s.formedAt,
        status: s.status,
      }));
      expect(actualSetups).toEqual(expectedSetups);

      // S/R zones invariance (immutable bounds + causal status as of cutoff)
      const expectedZones = full.srZones
        .filter((z) => z.formedAt <= cutoff)
        .map((z) => {
          const isExpired = z.expiredAt !== undefined && z.expiredAt <= cutoff;
          const isMerged = z.mergedAt !== undefined && z.mergedAt <= cutoff;
          return {
            id: z.id,
            low: z.low,
            high: z.high,
            mid: z.mid,
            formedAt: z.formedAt,
            formIndex: z.formIndex,
            startTime: z.startTime,
            status: isExpired ? "expired" : isMerged ? "merged" : "active",
          };
        });
      const actualZones = prefix.srZones.map((z) => ({
        id: z.id,
        low: z.low,
        high: z.high,
        mid: z.mid,
        formedAt: z.formedAt,
        formIndex: z.formIndex,
        startTime: z.startTime,
        status: z.status,
      }));
      expect(actualZones).toEqual(expectedZones);

      // Active S/R zones must never overlap or touch
      const activePrefix = prefix.srZones
        .filter((z) => z.status === "active")
        .sort((a, b) => a.low - b.low);
      for (let i = 1; i < activePrefix.length; i++) {
        const prev = activePrefix[i - 1];
        const curr = activePrefix[i];
        expect((prev?.high ?? 0) < (curr?.low ?? 0)).toBe(true);
      }

      // Order flow (deltas, absorptions, shocks) & Volume Profile & Estimated Liquidations invariance
      expect(prefix.orderFlow.deltas).toEqual(full.orderFlow.deltas.slice(0, k + 1));
      expect(prefix.orderFlow.absorptions).toEqual(
        full.orderFlow.absorptions.filter((a) => a.formedAt <= cutoff)
      );
      expect(prefix.orderFlow.shocks).toEqual(
        full.orderFlow.shocks.filter((s) => s.formedAt <= cutoff)
      );
      expect(prefix.volumeProfile).toEqual(
        computeVolumeProfileWindow(
          candles,
          k,
          DEFAULT_ENGINE_CONFIG.vpLookbackCandles,
          DEFAULT_ENGINE_CONFIG.vpBins
        )
      );
      const expectedLiq = full.estimatedLiquidations
        .filter((l) => l.formedAt <= cutoff)
        .map((l) => ({
          id: l.id,
          side: l.side,
          leverageTier: l.leverageTier,
          price: l.price,
          sourceSwingTime: l.sourceSwingTime,
          formedAt: l.formedAt,
          estimated: l.estimated,
          status:
            l.consumedAt !== undefined && l.consumedAt <= cutoff
              ? ("consumed" as const)
              : ("active" as const),
        }));
      const actualLiq = prefix.estimatedLiquidations.map((l) => ({
        id: l.id,
        side: l.side,
        leverageTier: l.leverageTier,
        price: l.price,
        sourceSwingTime: l.sourceSwingTime,
        formedAt: l.formedAt,
        estimated: l.estimated,
        status: l.status,
      }));
      expect(actualLiq).toEqual(expectedLiq);

      // Trendlines invariance (immutable anchor + causal touchCount, broken status, retestedAt as of cutoff)
      const expectedTrendlines = full.trendlines
        .filter((t) => t.formedAt <= cutoff)
        .map((t) => {
          const isBroken = t.brokenAt !== undefined && t.brokenAt <= cutoff;
          const retested =
            isBroken && t.retestedAt !== undefined && t.retestedAt <= cutoff;
          return {
            id: t.id,
            side: t.side,
            startTime: t.startTime,
            startPrice: t.startPrice,
            anchorTime: t.anchorTime,
            anchorPrice: t.anchorPrice,
            formedAt: t.formedAt,
            touchTimes: t.touchTimes.filter((tt) => tt <= cutoff),
            status: isBroken ? ("broken" as const) : ("active" as const),
            ...(isBroken ? { brokenAt: t.brokenAt } : {}),
            ...(retested ? { retestedAt: t.retestedAt } : {}),
          };
        });
      const actualTrendlines = prefix.trendlines.map((t) => ({
        id: t.id,
        side: t.side,
        startTime: t.startTime,
        startPrice: t.startPrice,
        anchorTime: t.anchorTime,
        anchorPrice: t.anchorPrice,
        formedAt: t.formedAt,
        touchTimes: t.touchTimes,
        status: t.status,
        ...(t.brokenAt !== undefined ? { brokenAt: t.brokenAt } : {}),
        ...(t.retestedAt !== undefined ? { retestedAt: t.retestedAt } : {}),
      }));
      expect(actualTrendlines).toEqual(expectedTrendlines);
    }
  });

  it("displacement also satisfies no-look-ahead when displacementOnlyWithFvg is false", () => {
    const candles = generateSyntheticSeries(180);
    const config = {
      ...DEFAULT_ENGINE_CONFIG,
      displacementOnlyWithFvg: false,
    };
    const full = analyze(candles, config);
    for (const k of [25, 50, 85, 120, 155]) {
      const cutoff = candles[k]?.time ?? 0;
      const prefix = analyze(candles.slice(0, k + 1), config);
      expect(prefix.displacements).toEqual(
        full.displacements.filter((d) => d.formedAt <= cutoff)
      );
    }
  });

  it("satisfies no-look-ahead for body-mode OB invalidation and Strict V2 trade setups", () => {
    const candles = generateSyntheticSeries(220);
    const config = {
      ...DEFAULT_ENGINE_CONFIG,
      obInvalidateMode: "body" as const,
      setupStrictMode: true,
      setupHtfMode: "score" as const,
      setupMinRr: 1.5,
      setupDcaEnabled: true,
      setupShockGuard: true,
      setupUseHybridConfluence: true,
      setupTwoZoneSplit: true,
      setupExitMode: "structureBe" as const,
    };
    const full = analyze(candles, config);
    for (const k of [40, 80, 120, 160, 200]) {
      const cutoff = candles[k]?.time ?? 0;
      const prefix = analyze(candles.slice(0, k + 1), config);

      for (const scope of ["internal", "major"] as const) {
        const expectedObs = full.orderBlocks[scope]
          .filter((ob) => ob.formedAt <= cutoff)
          .map((ob) => ({
            id: ob.id,
            status:
              ob.invalidatedAt !== undefined && ob.invalidatedAt <= cutoff
                ? "invalidated"
                : ob.testedAt !== undefined && ob.testedAt <= cutoff
                  ? "tested"
                  : "active",
          }));
        expect(
          prefix.orderBlocks[scope].map((ob) => ({
            id: ob.id,
            status: ob.status,
          }))
        ).toEqual(expectedObs);
      }

      const expectedSetups = full.tradeSetups
        .filter((s) => s.formedAt <= cutoff)
        .map((s) => ({
          id: s.id,
          formedAt: s.formedAt,
          status:
            s.expiredAt !== undefined && s.expiredAt <= cutoff
              ? "expired"
              : s.stoppedAt !== undefined && s.stoppedAt <= cutoff
                ? "stopped"
                : s.tp2At !== undefined && s.tp2At <= cutoff
                  ? "tp2"
                  : s.tp1At !== undefined && s.tp1At <= cutoff
                    ? "tp1"
                    : s.filledAt !== undefined && s.filledAt <= cutoff
                      ? "active"
                      : "pending",
        }));
      expect(
        prefix.tradeSetups.map((s) => ({
          id: s.id,
          formedAt: s.formedAt,
          status: s.status,
        }))
      ).toEqual(expectedSetups);
    }
  });

  it("satisfies no-look-ahead with setupMinScore = 60 and setupTwoZoneSplit = true", () => {
    const candles = generateSyntheticSeries(220);
    const config = {
      ...DEFAULT_ENGINE_CONFIG,
      setupStrictMode: true,
      setupHtfMode: "score" as const,
      setupMinRr: 1.5,
      setupMinScore: 60,
      setupShockGuard: true,
      setupUseHybridConfluence: true,
      setupTwoZoneSplit: true,
    };
    const full = analyze(candles, config);
    for (const k of [40, 80, 120, 160, 200]) {
      const cutoff = candles[k]?.time ?? 0;
      const prefix = analyze(candles.slice(0, k + 1), config);
      const expectedSetups = full.tradeSetups
        .filter((s) => s.formedAt <= cutoff)
        .map((s) => ({
          id: s.id,
          formedAt: s.formedAt,
          score: s.score,
          zone2Entry: s.zone2Entry,
          status:
            s.expiredAt !== undefined && s.expiredAt <= cutoff
              ? "expired"
              : s.stoppedAt !== undefined && s.stoppedAt <= cutoff
                ? "stopped"
                : s.tp2At !== undefined && s.tp2At <= cutoff
                  ? "tp2"
                  : s.tp1At !== undefined && s.tp1At <= cutoff
                    ? "tp1"
                    : s.filledAt !== undefined && s.filledAt <= cutoff
                      ? "active"
                      : "pending",
        }));
      expect(
        prefix.tradeSetups.map((s) => ({
          id: s.id,
          formedAt: s.formedAt,
          score: s.score,
          zone2Entry: s.zone2Entry,
          status: s.status,
        }))
      ).toEqual(expectedSetups);
    }
  });

  it("satisfies no-look-ahead for remaining FVG POI range and setupFvgMaxMitigationPct (F19-F21)", () => {
    const candles = generateSyntheticSeries(220);
    const config = {
      ...DEFAULT_ENGINE_CONFIG,
      obInvalidateMode: "body" as const,
      setupStrictMode: false,
      setupHtfMode: "score" as const,
      setupMinRr: 1.5,
      setupUseHybridConfluence: true,
      setupFvgMaxMitigationPct: 0.65,
    };
    const full = analyze(candles, config);
    for (const k of [40, 80, 120, 160, 200]) {
      const cutoff = candles[k]?.time ?? 0;
      const prefix = analyze(candles.slice(0, k + 1), config);

      expect(prefix.liquidity.sweeps).toEqual(
        full.liquidity.sweeps.filter((s) => s.formedAt <= cutoff)
      );
      expect(
        prefix.tradeSetups.map((s) => ({
          id: s.id,
          formedAt: s.formedAt,
          poiLow: s.poiLow,
          poiHigh: s.poiHigh,
          entry: s.entry,
          status:
            s.expiredAt !== undefined && s.expiredAt <= cutoff
              ? "expired"
              : s.stoppedAt !== undefined && s.stoppedAt <= cutoff
                ? "stopped"
                : s.tp2At !== undefined && s.tp2At <= cutoff
                  ? "tp2"
                  : s.tp1At !== undefined && s.tp1At <= cutoff
                    ? "tp1"
                    : s.filledAt !== undefined && s.filledAt <= cutoff
                      ? "active"
                      : "pending",
        }))
      ).toEqual(
        full.tradeSetups
          .filter((s) => s.formedAt <= cutoff)
          .map((s) => ({
            id: s.id,
            formedAt: s.formedAt,
            poiLow: s.poiLow,
            poiHigh: s.poiHigh,
            entry: s.entry,
            status:
              s.expiredAt !== undefined && s.expiredAt <= cutoff
                ? "expired"
                : s.stoppedAt !== undefined && s.stoppedAt <= cutoff
                  ? "stopped"
                  : s.tp2At !== undefined && s.tp2At <= cutoff
                    ? "tp2"
                    : s.tp1At !== undefined && s.tp1At <= cutoff
                      ? "tp1"
                      : s.filledAt !== undefined && s.filledAt <= cutoff
                        ? "active"
                        : "pending",
          }))
      );
    }
  });
});
