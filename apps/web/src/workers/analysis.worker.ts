import {
  IncrementalEngineSession,
  type AnalysisResult,
  type Candle,
  type EngineConfig,
} from "@trading-app/engine";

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
    };

export interface AnalysisWorkerResponse {
  readonly requestId: number;
  readonly result: AnalysisResult;
  readonly elapsedMs: number;
}

const session = new IncrementalEngineSession();

self.onmessage = (event: MessageEvent<AnalysisWorkerRequest>) => {
  const req = event.data;
  const start = performance.now();
  let result: AnalysisResult;

  if (req.type === "reset") {
    result = session.reset(req.candles, req.config);
  } else if (req.type === "append") {
    result = session.append(req.candle, req.config);
  } else {
    result = session.reconfig(req.config);
  }

  const elapsedMs = performance.now() - start;
  const response: AnalysisWorkerResponse = {
    requestId: req.requestId,
    result,
    elapsedMs,
  };
  self.postMessage(response);
};
