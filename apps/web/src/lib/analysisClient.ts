import type { AnalysisResult, Candle, EngineConfig } from "@trading-app/engine";
import type {
  AnalysisWorkerRequest,
  AnalysisWorkerResponse,
} from "../workers/analysis.worker.js";

export class AnalysisWorkerClient {
  private readonly worker: Worker;
  private nextRequestId = 0;
  private latestRequestId = 0;
  private onResult: (result: AnalysisResult) => void;

  constructor(onResult: (result: AnalysisResult) => void) {
    this.onResult = onResult;
    this.worker = new Worker(
      new URL("../workers/analysis.worker.ts", import.meta.url),
      { type: "module" }
    );
    this.worker.onmessage = (event: MessageEvent<AnalysisWorkerResponse>) => {
      const { requestId, result } = event.data;
      if (requestId === this.latestRequestId) {
        this.onResult(result);
      }
    };
  }

  run(candles: readonly Candle[], config: EngineConfig): void {
    this.nextRequestId += 1;
    this.latestRequestId = this.nextRequestId;
    const req: AnalysisWorkerRequest = {
      requestId: this.latestRequestId,
      candles,
      config,
    };
    this.worker.postMessage(req);
  }

  dispose(): void {
    this.worker.terminate();
  }
}
