import {
  IncrementalEngineSession,
  analyze,
  createIntlNyTimeResolver,
  filterClosedHtfCandles,
  projectHtfAnalysis,
  type AnalysisResult,
  type Candle,
  type EngineConfig,
  type HtfOverlayOptions,
  type HtfOverlayResult,
  type Timeframe,
  type TradeSetupHtfContext,
} from "@trading-app/engine";

export interface HtfSeriesPayload {
  readonly htf: Timeframe;
  readonly candles: readonly Candle[];
}

export type AnalysisWorkerRequest =
  | {
      readonly type: "reset";
      readonly requestId: number;
      readonly candles: readonly Candle[];
      readonly config: EngineConfig;
    }
  | {
      readonly type: "append";
      readonly requestId: number;
      readonly candle: Candle;
      readonly config: EngineConfig;
    }
  | {
      readonly type: "reconfig";
      readonly requestId: number;
      readonly config: EngineConfig;
    }
  | {
      readonly type: "htf";
      readonly requestId: number;
      readonly series: readonly HtfSeriesPayload[];
      readonly ltfCandles: readonly Candle[];
      readonly config: EngineConfig;
      readonly options: HtfOverlayOptions;
    };

export type AnalysisWorkerResponse =
  | {
      readonly type: "analysis";
      readonly requestId: number;
      readonly result: AnalysisResult;
      readonly elapsedMs: number;
    }
  | {
      readonly type: "htf";
      readonly requestId: number;
      readonly overlays: readonly HtfOverlayResult[];
      readonly analysis?: AnalysisResult;
      readonly elapsedMs: number;
    };

const nyTimeResolver = createIntlNyTimeResolver();
const session = new IncrementalEngineSession(undefined, nyTimeResolver);
let hasCandlesSeeded = false;
const htfAnalysisCache = new Map<
  Timeframe,
  {
    readonly cacheKey: string;
    readonly rawAnalysis: AnalysisResult;
    readonly closedCount: number;
  }
>();

function evaluateHtfSeries(
  series: readonly HtfSeriesPayload[],
  ltfCandles: readonly Candle[],
  config: EngineConfig,
  options: HtfOverlayOptions
): HtfOverlayResult[] {
  const lastLtf = ltfCandles[ltfCandles.length - 1];
  if (!lastLtf || series.length === 0) return [];

  const configKey = JSON.stringify(config);
  const overlays: HtfOverlayResult[] = [];

  for (const item of series) {
    const closedHtf = filterClosedHtfCandles(
      item.candles,
      item.htf,
      lastLtf.time
    );
    if (closedHtf.length === 0) {
      overlays.push({
        htf: item.htf,
        asOfLtfTime: lastLtf.time,
        closedHtfCount: 0,
        rawAnalysis: null,
        orderBlocks: [],
        fvgs: [],
        liquidityLevels: [],
        ifvgs: [],
        breakers: [],
      });
      continue;
    }

    const firstHtf = closedHtf[0];
    const lastHtf = closedHtf[closedHtf.length - 1];
    const cacheKey = `${item.htf}:${String(firstHtf?.time ?? 0)}:${String(firstHtf?.close ?? 0)}:${String(closedHtf.length)}:${String(lastHtf?.time ?? 0)}:${String(lastHtf?.close ?? 0)}:${configKey}`;
    const cached = htfAnalysisCache.get(item.htf);

    let rawAnalysis: AnalysisResult;
    if (cached && cached.cacheKey === cacheKey) {
      rawAnalysis = cached.rawAnalysis;
    } else {
      rawAnalysis = analyze(closedHtf, config, nyTimeResolver);
      htfAnalysisCache.set(item.htf, {
        cacheKey,
        rawAnalysis,
        closedCount: closedHtf.length,
      });
    }

    overlays.push(
      projectHtfAnalysis(
        item.htf,
        rawAnalysis,
        closedHtf.length,
        ltfCandles,
        options
      )
    );
  }

  return overlays;
}

self.onmessage = (event: MessageEvent<AnalysisWorkerRequest>) => {
  const req = event.data;
  const start = performance.now();

  if (req.type === "htf") {
    const overlays = evaluateHtfSeries(
      req.series,
      req.ltfCandles,
      req.config,
      req.options
    );
    const htfContext: TradeSetupHtfContext | undefined =
      req.series.length > 0
        ? {
            overlays,
            enabled: true,
            mode: req.config.setupHtfMode,
          }
        : undefined;
    const analysis = hasCandlesSeeded
      ? session.reconfig(req.config, htfContext)
      : undefined;
    if (!hasCandlesSeeded) {
      session.setHtfContext(htfContext);
    }
    const elapsedMs = performance.now() - start;
    const response: AnalysisWorkerResponse = {
      type: "htf",
      requestId: req.requestId,
      overlays,
      ...(analysis ? { analysis } : {}),
      elapsedMs,
    };
    self.postMessage(response);
    return;
  }

  let result: AnalysisResult;
  if (req.type === "reset") {
    hasCandlesSeeded = req.candles.length > 0;
    result = session.reset(req.candles, req.config);
  } else if (req.type === "append") {
    hasCandlesSeeded = true;
    result = session.append(req.candle, req.config);
  } else {
    result = session.reconfig(req.config);
  }

  const elapsedMs = performance.now() - start;
  const response: AnalysisWorkerResponse = {
    type: "analysis",
    requestId: req.requestId,
    result,
    elapsedMs,
  };
  self.postMessage(response);
};
