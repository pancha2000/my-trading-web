import { analyze, type AnalysisResult, type Candle, type EngineConfig } from "@trading-app/engine";

export interface AnalysisWorkerRequest {
  readonly requestId: number;
  readonly candles: readonly Candle[];
  readonly config: EngineConfig;
}

export interface AnalysisWorkerResponse {
  readonly requestId: number;
  readonly result: AnalysisResult;
}

self.onmessage = (event: MessageEvent<AnalysisWorkerRequest>) => {
  const { requestId, candles, config } = event.data;
  const result = analyze(candles, config);
  const response: AnalysisWorkerResponse = { requestId, result };
  self.postMessage(response);
};
