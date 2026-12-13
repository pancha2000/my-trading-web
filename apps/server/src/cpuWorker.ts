import { parentPort } from "node:worker_threads";
import {
  evaluateWalkForwardComparisonMatrix,
  runBacktestSuite,
  type BacktestSuiteOptions,
  type Candle,
  type HistoricalFundingRate,
  type HtfCandleSeriesInput,
  type MatrixVariantSpec,
  type Timeframe,
} from "@trading-app/engine";
import {
  computeCoinDetailPure,
  computeScreenerCoinRowPure,
  type CoinDetailAnalyzeInput,
  type ScreenerAnalyzeCoinInput,
} from "./screenerAnalysis.js";

export type CpuWorkerTask =
  | {
      readonly type: "backtestSuite";
      readonly candles: readonly Candle[];
      readonly suiteOpts: BacktestSuiteOptions;
      readonly testBurnMs?: number;
    }
  | {
      readonly type: "matrixEval";
      readonly symbol: string;
      readonly timeframe: Timeframe;
      readonly candles: readonly Candle[];
      readonly htfSeries: readonly HtfCandleSeriesInput[];
      readonly variants: readonly MatrixVariantSpec[];
      readonly matrixOptions?: {
        readonly minTestTrades?: number;
        readonly costMultiplier?: number;
        readonly fundingCostEnabled?: boolean;
        readonly fundingRates?: readonly HistoricalFundingRate[];
      };
      readonly testBurnMs?: number;
    }
  | {
      readonly type: "screenerCoin";
      readonly input: ScreenerAnalyzeCoinInput;
    }
  | {
      readonly type: "coinDetail";
      readonly input: CoinDetailAnalyzeInput;
    };

export type CpuWorkerEnvelope = {
  readonly id: number;
  readonly task: CpuWorkerTask;
};

export type CpuWorkerReply =
  | { readonly id: number; readonly ok: true; readonly result: unknown }
  | { readonly id: number; readonly ok: false; readonly error: string };

const ALLOW_TEST_BURN =
  process.env["NODE_ENV"] === "test" || Boolean(process.env["VITEST"]);

function burnCpuForTest(ms: number | undefined): void {
  if (!ALLOW_TEST_BURN || ms === undefined || !Number.isFinite(ms) || ms <= 0) {
    return;
  }
  const deadline = Date.now() + Math.min(30_000, Math.floor(ms));
  while (Date.now() < deadline) {
    // Synchronous busy-wait solely inside worker thread during tests to verify non-blocking /api/health and timeout termination.
  }
}

export function executeCpuTaskSync(task: CpuWorkerTask): unknown {
  switch (task.type) {
    case "backtestSuite": {
      burnCpuForTest(task.testBurnMs);
      return runBacktestSuite(task.candles, task.suiteOpts);
    }
    case "matrixEval": {
      burnCpuForTest(task.testBurnMs);
      return evaluateWalkForwardComparisonMatrix(
        task.symbol,
        task.timeframe,
        task.candles,
        task.htfSeries,
        task.variants,
        undefined,
        undefined,
        task.matrixOptions
      );
    }
    case "screenerCoin": {
      return computeScreenerCoinRowPure(task.input);
    }
    case "coinDetail": {
      return computeCoinDetailPure(task.input);
    }
  }
}

if (parentPort) {
  const port = parentPort;
  port.on("message", (msg: CpuWorkerEnvelope) => {
    try {
      const result = executeCpuTaskSync(msg.task);
      const reply: CpuWorkerReply = { id: msg.id, ok: true, result };
      port.postMessage(reply);
    } catch (err) {
      const reply: CpuWorkerReply = {
        id: msg.id,
        ok: false,
        error: err instanceof Error ? err.message : "Worker execution failed",
      };
      port.postMessage(reply);
    }
  });
}
