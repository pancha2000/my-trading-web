import type { Timeframe } from "@trading-app/engine";
import type { ConnectionStatus } from "../types.js";
import { parseWsKlineMessage, type ParsedWsKline } from "./candles.js";

const BINANCE_WS_BASE = "wss://fstream.binance.com/market/ws";

export interface BinanceSocketCallbacks {
  readonly onStatus: (status: ConnectionStatus) => void;
  readonly onKline: (kline: ParsedWsKline) => void;
  readonly onReconnected: () => void;
}

export class BinanceKlineSocket {
  private readonly symbol: string;
  private readonly interval: Timeframe;
  private readonly callbacks: BinanceSocketCallbacks;
  private ws: WebSocket | null = null;
  private reconnectTimer: number | null = null;
  private attempt = 0;
  private hasConnectedOnce = false;
  private disposed = false;

  constructor(
    symbol: string,
    interval: Timeframe,
    callbacks: BinanceSocketCallbacks
  ) {
    this.symbol = symbol.toUpperCase();
    this.interval = interval;
    this.callbacks = callbacks;
    this.connect();
  }

  private connect(): void {
    if (this.disposed) return;

    this.callbacks.onStatus(this.hasConnectedOnce ? "reconnecting" : "connecting");
    const stream = `${this.symbol.toLowerCase()}@kline_${this.interval}`;
    const ws = new WebSocket(`${BINANCE_WS_BASE}/${stream}`);
    this.ws = ws;

    ws.onopen = () => {
      if (this.disposed || this.ws !== ws) return;
      const isReconnect = this.hasConnectedOnce;
      this.hasConnectedOnce = true;
      this.attempt = 0;
      this.callbacks.onStatus("live");
      if (isReconnect) {
        this.callbacks.onReconnected();
      }
    };

    ws.onmessage = (event: MessageEvent) => {
      if (this.disposed || this.ws !== ws) return;
      if (typeof event.data !== "string") return;
      const parsed = parseWsKlineMessage(event.data);
      if (!parsed) return;
      if (parsed.symbol !== this.symbol || parsed.interval !== this.interval) {
        return;
      }
      this.callbacks.onKline(parsed);
    };

    ws.onerror = () => {
      // Close event handles reconnect scheduling.
    };

    ws.onclose = () => {
      if (this.disposed || this.ws !== ws) return;
      this.ws = null;
      this.scheduleReconnect();
    };
  }

  private scheduleReconnect(): void {
    if (this.disposed) return;
    this.callbacks.onStatus("reconnecting");
    const backoff = Math.min(30_000, 1000 * 2 ** this.attempt);
    const jitter = Math.floor(Math.random() * 400);
    this.attempt += 1;

    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, backoff + jitter);
  }

  dispose(): void {
    this.disposed = true;
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      const socket = this.ws;
      this.ws = null;
      socket.onopen = null;
      socket.onmessage = null;
      socket.onerror = null;
      socket.onclose = null;
      if (
        socket.readyState === WebSocket.OPEN ||
        socket.readyState === WebSocket.CONNECTING
      ) {
        socket.close();
      }
    }
  }
}
