import type { AnalysisResult, Candle, EngineConfig } from "@trading-app/engine";
import type {
  AnalysisWorkerRequest,
  AnalysisWorkerResponse,
} from "../workers/analysis.worker.js";

export class AnalysisWorkerClient {
  private readonly worker: Worker;
  private nextRequestId = 0;
  private latestRequestId = 0;
  private seeded = false;
  private lastElapsedMs: number | null = null;
  private onResult: (result: AnalysisResult, elapsedMs: number) => void;

  constructor(
    onResult: (result: AnalysisResult, elapsedMs: number) => void
  ) {
    this.onResult = onResult;
    this.worker = new Worker(
      new URL("../workers/analysis.worker.ts", import.meta.url),
      { type: "module" }
    );
    this.worker.onmessage = (event: MessageEvent<AnalysisWorkerResponse>) => {
      const { requestId, result, elapsedMs } = event.data;
      if (requestId === this.latestRequestId) {
        this.lastElapsedMs = elapsedMs;
        this.onResult(result, elapsedMs);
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

  getLastElapsedMs(): number | null {
    return this.lastElapsedMs;
  }

  dispose(): void {
    this.seeded = false;
    this.worker.terminate();
  }
}
