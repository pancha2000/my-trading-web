export interface SymbolInfo {
  readonly symbol: string;
  readonly baseAsset: string;
  readonly quoteAsset: string;
  readonly tickSize: string;
  readonly precision: number;
}

export type ConnectionStatus =
  | "connecting"
  | "live"
  | "stale"
  | "reconnecting"
  | "error";

export interface OhlcvReadout {
  readonly time: number;
  readonly open: number;
  readonly high: number;
  readonly low: number;
  readonly close: number;
  readonly volume: number;
  readonly isForming: boolean;
}
