export interface SymbolInfo {
  readonly symbol: string;
  readonly baseAsset: string;
  readonly quoteAsset: string;
  readonly tickSize: string;
  readonly precision: number;
}

export interface DerivativesSnapshot {
  readonly symbol: string;
  readonly markPrice: number;
  readonly indexPrice: number;
  readonly fundingRate: number;
  readonly nextFundingTime: number;
  readonly fundingExtreme: boolean;
  readonly openInterest: number;
  readonly openInterestValue: number | null;
  readonly oiChange1hPct: number | null;
  readonly oiChange24hPct: number | null;
  readonly fetchedAt: number;
}
