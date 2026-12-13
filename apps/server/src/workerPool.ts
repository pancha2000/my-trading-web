import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import type { CpuWorkerEnvelope, CpuWorkerReply, CpuWorkerTask } from "./cpuWorker.js";

export class WorkerQueueFullError extends Error {
  readonly statusCode = 429;

  constructor(
    message = "Backtest queue is full (1 running, max 3 queued). Try again shortly."
  ) {
    super(message);
    this.name = "WorkerQueueFullError";
  }
}

export class WorkerTimeoutError extends Error {
  readonly statusCode = 504;

  constructor(timeoutMs: number) {
    super(
      `Worker task exceeded time limit (${String(timeoutMs)} ms) and was terminated`
    );
    this.name = "WorkerTimeoutError";
  }
}

export interface CpuWorkerPoolOptions {
  readonly poolSize?: number;
  readonly maxBacktestQueue?: number;
  readonly timeoutMs?: number;
}

interface ActiveTask {
  readonly id: number;
  readonly resolve: (val: unknown) => void;
  readonly reject: (err: Error) => void;
  readonly timer: ReturnType<typeof setTimeout>;
}

interface WorkerSlot {
  worker: Worker | null;
  busy: boolean;
  active: ActiveTask | null;
}

interface QueuedTask {
  readonly task: CpuWorkerTask;
  readonly timeoutMs: number;
  readonly resolve: (val: unknown) => void;
  readonly reject: (err: Error) => void;
}

function parseBoundedInt(
  explicit: number | undefined,
  envKey: string,
  fallback: number,
  min: number,
  max: number
): number {
  const envRaw = process.env[envKey];
  const raw =
    explicit !== undefined
      ? explicit
      : envRaw !== undefined && envRaw.trim().length > 0
        ? Number(envRaw)
        : fallback;
  if (!Number.isFinite(raw)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(raw)));
}

function resolveWorkerSpec(): {
  readonly url: URL;
  readonly execArgv?: string[];
} {
  const sameDirJs = new URL("./cpuWorker.js", import.meta.url);
  if (fs.existsSync(fileURLToPath(sameDirJs))) {
    return { url: sameDirJs };
  }
  const distJs = new URL("../dist/cpuWorker.js", import.meta.url);
  if (fs.existsSync(fileURLToPath(distJs))) {
    return { url: distJs };
  }
  const sameDirTs = new URL("./cpuWorker.ts", import.meta.url);
  return { url: sameDirTs, execArgv: ["--import", "tsx"] };
}

export function createCpuWorkerPool(options: CpuWorkerPoolOptions = {}) {
  const poolSize = parseBoundedInt(
    options.poolSize,
    "CPU_WORKER_POOL_SIZE",
    1,
    1,
    4
  );
  const maxBacktestQueue = parseBoundedInt(
    options.maxBacktestQueue,
    "CPU_WORKER_QUEUE_MAX",
    3,
    0,
    20
  );
  const defaultTimeoutMs = parseBoundedInt(
    options.timeoutMs,
    "CPU_WORKER_TIMEOUT_MS",
    120_000,
    50,
    600_000
  );

  const workerSpec = resolveWorkerSpec();
  const slots: WorkerSlot[] = Array.from({ length: poolSize }, () => ({
    worker: null,
    busy: false,
    active: null,
  }));
  const pendingTasks: QueuedTask[] = [];
  let nextTaskId = 1;

  // Dedicated backtest exclusivity gate: 1 active backtest + wait queue up to maxBacktestQueue
  let backtestActive = false;
  const backtestWaiters: (() => void)[] = [];

  const failActive = (slot: WorkerSlot, err: Error) => {
    const active = slot.active;
    slot.active = null;
    slot.busy = false;
    if (active) {
      clearTimeout(active.timer);
      active.reject(err);
    }
  };

  const spawnWorker = (slot: WorkerSlot): Worker => {
    const worker = new Worker(workerSpec.url, {
      ...(workerSpec.execArgv ? { execArgv: workerSpec.execArgv } : {}),
    });
    worker.unref();

    worker.on("message", (reply: CpuWorkerReply) => {
      if (slot.worker !== worker) return;
      const active = slot.active;
      if (!active || active.id !== reply.id) return;
      slot.active = null;
      slot.busy = false;
      clearTimeout(active.timer);
      if (reply.ok) {
        active.resolve(reply.result);
      } else {
        active.reject(new Error(reply.error));
      }
      pumpPending();
    });

    worker.on("error", (err: unknown) => {
      if (slot.worker !== worker) return;
      const wrapped =
        err instanceof Error ? err : new Error("Worker thread failed");
      slot.worker = null;
      failActive(slot, wrapped);
      pumpPending();
    });

    worker.on("exit", (code) => {
      if (slot.worker !== worker) return;
      slot.worker = null;
      if (slot.active) {
        failActive(
          slot,
          new Error(`Worker exited unexpectedly with code ${String(code)}`)
        );
      }
      pumpPending();
    });

    slot.worker = worker;
    return worker;
  };

  const dispatchToSlot = (slot: WorkerSlot, item: QueuedTask) => {
    slot.busy = true;
    const worker = slot.worker ?? spawnWorker(slot);
    const id = nextTaskId++;

    const timer = setTimeout(() => {
      const active = slot.active;
      if (!active || active.id !== id) return;
      slot.active = null;
      slot.busy = false;
      const staleWorker = slot.worker;
      slot.worker = null;
      if (staleWorker) {
        void staleWorker.terminate().catch(() => undefined);
      }
      active.reject(new WorkerTimeoutError(item.timeoutMs));
      pumpPending();
    }, item.timeoutMs);
    if (typeof (timer as { unref?: () => void }).unref === "function") {
      (timer as { unref: () => void }).unref();
    }

    slot.active = {
      id,
      resolve: item.resolve,
      reject: item.reject,
      timer,
    };

    const envelope: CpuWorkerEnvelope = { id, task: item.task };
    worker.postMessage(envelope);
  };

  const pumpPending = () => {
    while (pendingTasks.length > 0) {
      const freeSlot = slots.find((s) => !s.busy);
      if (!freeSlot) return;
      const next = pendingTasks.shift();
      if (!next) return;
      dispatchToSlot(freeSlot, next);
    }
  };

  function runTask<T>(task: CpuWorkerTask, timeoutOverrideMs?: number): Promise<T> {
    const timeoutMs =
      timeoutOverrideMs !== undefined &&
      Number.isFinite(timeoutOverrideMs) &&
      timeoutOverrideMs > 0
        ? Math.floor(timeoutOverrideMs)
        : defaultTimeoutMs;
    return new Promise<T>((resolve, reject) => {
      const item: QueuedTask = {
        task,
        timeoutMs,
        resolve: resolve as (val: unknown) => void,
        reject,
      };
      const freeSlot = slots.find((s) => !s.busy);
      if (freeSlot) {
        dispatchToSlot(freeSlot, item);
      } else {
        pendingTasks.push(item);
      }
    });
  }

  async function runBacktestExclusive<T>(
    fn: (deadlineMs: number) => Promise<T>
  ): Promise<T> {
    if (backtestActive) {
      if (backtestWaiters.length >= maxBacktestQueue) {
        throw new WorkerQueueFullError(
          `Backtest queue is full (1 running, max ${String(maxBacktestQueue)} queued). Try again shortly.`
        );
      }
      await new Promise<void>((resolve) => {
        backtestWaiters.push(resolve);
      });
    }

    backtestActive = true;
    try {
      const deadlineMs = Date.now() + defaultTimeoutMs;
      return await fn(deadlineMs);
    } finally {
      const nextWaiter = backtestWaiters.shift();
      if (nextWaiter) {
        nextWaiter();
      } else {
        backtestActive = false;
      }
    }
  }

  async function close(): Promise<void> {
    for (const slot of slots) {
      const active = slot.active;
      if (active) {
        clearTimeout(active.timer);
        active.reject(new Error("Worker pool closed"));
        slot.active = null;
      }
      slot.busy = false;
      if (slot.worker) {
        const w = slot.worker;
        slot.worker = null;
        await w.terminate().catch(() => undefined);
      }
    }
  }

  return {
    poolSize,
    maxBacktestQueue,
    defaultTimeoutMs,
    get backtestQueueDepth() {
      return (backtestActive ? 1 : 0) + backtestWaiters.length;
    },
    runTask,
    runBacktestExclusive,
    close,
  };
}

export type CpuWorkerPool = ReturnType<typeof createCpuWorkerPool>;
