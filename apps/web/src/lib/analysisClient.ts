import type {
  AnalysisResult,
  Candle,
  EngineConfig,
  HtfOverlayOptions,
  HtfOverlayResult,
} from "@trading-app/engine";
import type {
  AnalysisWorkerRequest,
  AnalysisWorkerResponse,
  HtfSeriesPayload,
} from "../workers/analysis.worker.js";

export class AnalysisWorkerClient {
  private readonly worker: Worker;
  private nextRequestId = 0;
  private latestRequestId = 0;
  private nextHtfRequestId = 0;
  private latestHtfRequestId = 0;
  private seeded = false;
  private lastElapsedMs: number | null = null;
  private onResult: (result: AnalysisResult, elapsedMs: number) => void;
  private onHtfResult?: (
    overlays: readonly HtfOverlayResult[],
    elapsedMs: number
  ) => void;

  constructor(
    onResult: (result: AnalysisResult, elapsedMs: number) => void,
    onHtfResult?: (
      overlays: readonly HtfOverlayResult[],
      elapsedMs: number
    ) => void
  ) {
    this.onResult = onResult;
    this.onHtfResult = onHtfResult;
    this.worker = new Worker(
      new URL("../workers/analysis.worker.ts", import.meta.url),
      { type: "module" }
    );
    this.worker.onmessage = (event: MessageEvent<AnalysisWorkerResponse>) => {
      const msg = event.data;
      if (msg.type === "analysis") {
        if (msg.requestId === this.latestRequestId) {
          this.lastElapsedMs = msg.elapsedMs;
          this.onResult(msg.result, msg.elapsedMs);
        }
      } else if (msg.requestId === this.latestHtfRequestId) {
        this.onHtfResult?.(msg.overlays, msg.elapsedMs);
        if (msg.analysis) {
          this.lastElapsedMs = msg.elapsedMs;
          this.onResult(msg.analysis, msg.elapsedMs);
        }
      }
    };
  }

  reset(candles: readonly Candle[], config: EngineConfig): void {
    this.seeded = candles.length > 0;
    this.nextRequestId += 1;
    this.latestRequestId = this.nextRequestId;
    const req: AnalysisWorkerRequest = {
      type: "reset",
      requestId: this.latestRequestId,
      candles,
      config,
    };
    this.worker.postMessage(req);
  }

  append(
    candle: Candle,
    config: EngineConfig,
    fallbackCandles?: readonly Candle[]
  ): void {
    if (!this.seeded) {
      if (fallbackCandles) {
        this.reset(fallbackCandles, config);
      }
      return;
    }
    this.nextRequestId += 1;
    this.latestRequestId = this.nextRequestId;
    const req: AnalysisWorkerRequest = {
      type: "append",
      requestId: this.latestRequestId,
      candle,
      config,
    };
    this.worker.postMessage(req);
  }

  reconfig(config: EngineConfig, fallbackCandles?: readonly Candle[]): void {
    if (!this.seeded) {
      if (fallbackCandles && fallbackCandles.length > 0) {
        this.reset(fallbackCandles, config);
      }
      return;
    }
    this.nextRequestId += 1;
    this.latestRequestId = this.nextRequestId;
    const req: AnalysisWorkerRequest = {
      type: "reconfig",
      requestId: this.latestRequestId,
      config,
    };
    this.worker.postMessage(req);
  }

  analyzeHtf(
    series: readonly HtfSeriesPayload[],
    ltfCandles: readonly Candle[],
    config: EngineConfig,
    options: HtfOverlayOptions
  ): void {
    this.nextHtfRequestId += 1;
    this.latestHtfRequestId = this.nextHtfRequestId;
    const req: AnalysisWorkerRequest = {
      type: "htf",
      requestId: this.latestHtfRequestId,
      series,
      ltfCandles,
      config,
      options,
    };
    this.worker.postMessage(req);
  }

  getLastElapsedMs(): number | null {
    return this.lastElapsedMs;
  }

  dispose(): void {
    this.seeded = false;
    this.worker.terminate();
  }
}
