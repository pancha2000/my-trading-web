import type { Timeframe } from "@trading-app/engine";
import type { ConnectionStatus } from "../types.js";
import { parseWsKlineMessage, type ParsedWsKline } from "./candles.js";

const BINANCE_WS_BASE = "wss://fstream.binance.com/market/ws";
export const DEFAULT_STALE_TIMEOUT_MS = 20_000;

export interface WebSocketHandlers {
  readonly onOpen: () => void;
  readonly onMessage: (data: unknown) => void;
  readonly onError: () => void;
  readonly onClose: () => void;
}

export interface WebSocketLike {
  readonly readyState: number;
  setHandlers(handlers: WebSocketHandlers): void;
  clearHandlers(): void;
  close(): void;
}

function createBrowserSocket(url: string): WebSocketLike {
  const socket = new WebSocket(url);
  return {
    get readyState() {
      return socket.readyState;
    },
    setHandlers(handlers) {
      socket.onopen = () => {
        handlers.onOpen();
      };
      socket.onmessage = (event: MessageEvent) => {
        handlers.onMessage(event.data);
      };
      socket.onerror = () => {
        handlers.onError();
      };
      socket.onclose = () => {
        handlers.onClose();
      };
    },
    clearHandlers() {
      socket.onopen = null;
      socket.onmessage = null;
      socket.onerror = null;
      socket.onclose = null;
    },
    close() {
      socket.close();
    },
  };
}

export interface BinanceSocketCallbacks {
  readonly onStatus: (status: ConnectionStatus) => void;
  readonly onKline: (kline: ParsedWsKline) => void;
  readonly onReconnected: () => void;
}

export interface BinanceSocketOptions {
  readonly staleTimeoutMs?: number;
  readonly createSocket?: (url: string) => WebSocketLike;
}

const WS_CONNECTING = 0;
const WS_OPEN = 1;

export class BinanceKlineSocket {
  private readonly symbol: string;
  private readonly interval: Timeframe;
  private readonly callbacks: BinanceSocketCallbacks;
  private readonly staleTimeoutMs: number;
  private readonly createSocket: (url: string) => WebSocketLike;

  private ws: WebSocketLike | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private staleTimer: ReturnType<typeof setTimeout> | null = null;
  private attempt = 0;
  private hasConnectedOnce = false;
  private disposed = false;

  constructor(
    symbol: string,
    interval: Timeframe,
    callbacks: BinanceSocketCallbacks,
    options: BinanceSocketOptions = {}
  ) {
    this.symbol = symbol.toUpperCase();
    this.interval = interval;
    this.callbacks = callbacks;
    this.staleTimeoutMs = options.staleTimeoutMs ?? DEFAULT_STALE_TIMEOUT_MS;
    this.createSocket = options.createSocket ?? createBrowserSocket;
    this.connect(false);
  }

  private clearStaleTimer(): void {
    if (this.staleTimer !== null) {
      globalThis.clearTimeout(this.staleTimer);
      this.staleTimer = null;
    }
  }

  private resetStaleTimer(): void {
    this.clearStaleTimer();
    if (this.disposed || this.staleTimeoutMs <= 0) return;

    this.staleTimer = globalThis.setTimeout(() => {
      this.staleTimer = null;
      this.handleStale();
    }, this.staleTimeoutMs);
  }

  private handleStale(): void {
    if (this.disposed) return;
    this.closeCurrentSocket();
    this.attempt = 0;
    this.callbacks.onStatus("stale");
    this.connect(true);
  }

  private connect(fromStale: boolean): void {
    if (this.disposed) return;

    if (!fromStale) {
      this.callbacks.onStatus(
        this.hasConnectedOnce ? "reconnecting" : "connecting"
      );
    }

    const stream = `${this.symbol.toLowerCase()}@kline_${this.interval}`;
    const ws = this.createSocket(`${BINANCE_WS_BASE}/${stream}`);
    this.ws = ws;
    // Arm stale timeout immediately so stalled WS_CONNECTING sockets also recover
    this.resetStaleTimer();

    ws.setHandlers({
      onOpen: () => {
        if (this.disposed || this.ws !== ws) return;
        const isReconnect = this.hasConnectedOnce;
        this.hasConnectedOnce = true;
        this.attempt = 0;
        this.callbacks.onStatus("live");
        this.resetStaleTimer();
        if (isReconnect) {
          this.callbacks.onReconnected();
        }
      },
      onMessage: (data) => {
        if (this.disposed || this.ws !== ws) return;
        if (typeof data !== "string") return;
        const parsed = parseWsKlineMessage(data);
        if (!parsed) return;
        if (parsed.symbol !== this.symbol || parsed.interval !== this.interval) {
          return;
        }
        this.resetStaleTimer();
        this.callbacks.onKline(parsed);
      },
      onError: () => {
        // Close event handles reconnect scheduling.
      },
      onClose: () => {
        if (this.disposed || this.ws !== ws) return;
        this.clearStaleTimer();
        this.ws = null;
        this.scheduleReconnect();
      },
    });
  }

  private scheduleReconnect(): void {
    if (this.disposed) return;
    this.callbacks.onStatus("reconnecting");
    const backoff = Math.min(30_000, 1000 * 2 ** this.attempt);
    const jitter = Math.floor(Math.random() * 400);
    this.attempt += 1;

    this.reconnectTimer = globalThis.setTimeout(() => {
      this.reconnectTimer = null;
      this.connect(false);
    }, backoff + jitter);
  }

  private closeCurrentSocket(): void {
    if (!this.ws) return;
    const socket = this.ws;
    this.ws = null;
    socket.clearHandlers();
    if (socket.readyState === WS_OPEN || socket.readyState === WS_CONNECTING) {
      socket.close();
    }
  }

  dispose(): void {
    this.disposed = true;
    this.clearStaleTimer();
    if (this.reconnectTimer !== null) {
      globalThis.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.closeCurrentSocket();
  }
}
