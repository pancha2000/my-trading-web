import { afterEach, describe, expect, it, vi } from "vitest";
import type { ConnectionStatus } from "../src/types.js";
import {
  BinanceKlineSocket,
  type WebSocketHandlers,
  type WebSocketLike,
} from "../src/lib/wsClient.js";

class MockWebSocket implements WebSocketLike {
  readyState = 0;
  closed = false;
  private handlers: WebSocketHandlers | null = null;

  constructor(readonly url: string) {}

  setHandlers(handlers: WebSocketHandlers): void {
    this.handlers = handlers;
  }

  clearHandlers(): void {
    this.handlers = null;
  }

  emitOpen(): void {
    this.readyState = 1;
    this.handlers?.onOpen();
  }

  emitKline(symbol: string, interval: string, timeMs: number): void {
    this.handlers?.onMessage(
      JSON.stringify({
        e: "kline",
        s: symbol,
        k: {
          t: timeMs,
          i: interval,
          o: "50000",
          c: "50100",
          h: "50200",
          l: "49900",
          v: "123",
          x: false,
        },
      })
    );
  }

  close(): void {
    this.closed = true;
    this.readyState = 3;
  }
}

describe("BinanceKlineSocket stale detection", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("marks stream stale after 20s without a kline, reconnects, and triggers backfill on reopen", () => {
    vi.useFakeTimers();

    const sockets: MockWebSocket[] = [];
    const statuses: ConnectionStatus[] = [];
    let reconnectCount = 0;
    let klineCount = 0;

    const client = new BinanceKlineSocket(
      "BTCUSDT",
      "15m",
      {
        onStatus: (s) => statuses.push(s),
        onKline: () => {
          klineCount += 1;
        },
        onReconnected: () => {
          reconnectCount += 1;
        },
      },
      {
        staleTimeoutMs: 20_000,
        createSocket: (url) => {
          const sock = new MockWebSocket(url);
          sockets.push(sock);
          return sock;
        },
      }
    );

    expect(sockets).toHaveLength(1);
    expect(statuses).toEqual(["connecting"]);

    sockets[0]?.emitOpen();
    expect(statuses).toEqual(["connecting", "live"]);

    // Receiving a kline at 15s resets the 20s stale timer.
    vi.advanceTimersByTime(15_000);
    sockets[0]?.emitKline("BTCUSDT", "15m", 1_700_000_000_000);
    expect(klineCount).toBe(1);

    // 19.9s after the kline it is still live.
    vi.advanceTimersByTime(19_900);
    expect(sockets).toHaveLength(1);
    expect(statuses).toEqual(["connecting", "live"]);

    // Reaching 20s with no further kline triggers stale reconnect.
    vi.advanceTimersByTime(150);
    expect(sockets[0]?.closed).toBe(true);
    expect(sockets).toHaveLength(2);
    expect(statuses).toEqual(["connecting", "live", "stale"]);

    // Once the replacement socket opens, status returns to live and triggers backfill.
    sockets[1]?.emitOpen();
    expect(statuses).toEqual(["connecting", "live", "stale", "live"]);
    expect(reconnectCount).toBe(1);

    client.dispose();
  });

  it("times out a socket stuck in WS_CONNECTING that never opens", () => {
    vi.useFakeTimers();

    const sockets: MockWebSocket[] = [];
    const statuses: ConnectionStatus[] = [];

    const client = new BinanceKlineSocket(
      "BTCUSDT",
      "15m",
      {
        onStatus: (s) => statuses.push(s),
        onKline: () => undefined,
        onReconnected: () => undefined,
      },
      {
        staleTimeoutMs: 20_000,
        createSocket: (url) => {
          const sock = new MockWebSocket(url);
          sockets.push(sock);
          return sock;
        },
      }
    );

    expect(sockets).toHaveLength(1);
    expect(sockets[0]?.readyState).toBe(0);

    // Socket stalls in WS_CONNECTING for 20s -> handleStale closes it and connects a replacement
    vi.advanceTimersByTime(20_050);
    expect(sockets[0]?.closed).toBe(true);
    expect(sockets).toHaveLength(2);
    expect(statuses).toEqual(["connecting", "stale"]);

    client.dispose();
  });
});
