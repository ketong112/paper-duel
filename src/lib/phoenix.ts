/**
 * Phoenix perpetuals — REST market-data client (no auth, no SDK for data).
 *
 * Base: https://perp-api.phoenix.trade
 * All endpoints below were verified live 2026-12-03 (all HTTP 200, no auth):
 *   GET /v1/view/exchange/markets        (primary; /exchange/markets is the same payload)
 *   GET /v1/market/<SYM>/mark-price
 *   GET /v1/view/orderbook/<SYM>
 *   GET /v1/candles/<SYM>?timeframe=1h&limit=100   (timeframe is REQUIRED — empty => 400)
 *   GET /v1/funding/<SYM>/rates
 *   GET /exchange/prices
 *
 * Symbols are BARE tickers: SOL, BTC, ETH, NVDA, TSLA, AAPL — NOT "SOL-PERP"
 * (the -PERP form does not exist on these REST routes). A trailing "-PERP"
 * is stripped defensively so callers can pass either form.
 *
 * Latency through the VM proxy is 3-7s per call, so every request uses a
 * 20s timeout + 1 retry.
 */

export const PHOENIX_REST_BASE = "https://perp-api.phoenix.trade";
export const PHOENIX_WS_URL = "wss://perp-api.phoenix.trade/v1/ws";

/** Tickers Paper Duel trades. Every one verified present + active 2026-12-03. */
export const POPULAR_SYMBOLS = ["SOL", "BTC", "ETH", "NVDA", "TSLA", "AAPL"] as const;

const FETCH_TIMEOUT_MS = 20_000;
const MAX_ATTEMPTS = 2; // 1 initial attempt + 1 retry

/** Strip a trailing "-PERP" (e.g. "SOL-PERP" -> "SOL") and uppercase. */
export function normalizeSymbol(symbol: string): string {
  const upper = symbol.trim().toUpperCase();
  return upper.endsWith("-PERP") ? upper.slice(0, -5) : upper;
}

async function fetchJson<T>(path: string, attempt = 1): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(`${PHOENIX_REST_BASE}${path}`, {
      signal: controller.signal,
      headers: { accept: "application/json" },
    });
    if (!res.ok) {
      throw new Error(`Phoenix REST ${path} -> HTTP ${res.status}`);
    }
    return (await res.json()) as T;
  } catch (err) {
    if (attempt < MAX_ATTEMPTS) {
      return fetchJson<T>(path, attempt + 1);
    }
    const reason = err instanceof Error ? err.message : String(err);
    throw new Error(`Phoenix REST ${path} failed after ${MAX_ATTEMPTS} attempts: ${reason}`);
  } finally {
    clearTimeout(timer);
  }
}

// ---------------------------------------------------------------------------
// Markets
// ---------------------------------------------------------------------------

export interface MarketInfo {
  symbol: string;
  name: string;
  /** Minimum price increment in USD (converted from raw tickSize lots). */
  tickSize: number;
  maxLeverage: number;
}

interface RawMarket {
  symbol: string;
  marketStatus?: string;
  metadata?: { name?: string };
  /** Raw tick size in quote lots. USD tick = tickSize * 10^(baseLotsDecimals - 6). */
  tickSize?: number;
  baseLotsDecimals?: number;
  leverageTiers?: { maxLeverage?: number }[];
}

function toMarketInfo(m: RawMarket): MarketInfo {
  const rawTick = typeof m.tickSize === "number" ? m.tickSize : 0;
  const baseDec = typeof m.baseLotsDecimals === "number" ? m.baseLotsDecimals : 0;
  // Phoenix lots: 1 quote lot = 1e-6 USDC, 1 base lot = 10^-baseLotsDecimals.
  // USD tick = rawTick * 1e-6 / 10^-baseLotsDecimals.
  // Verified 2026-12-03 against live books: SOL 100/2 -> $0.01, BTC 100/4 -> $1,
  // NVDA 10/3 -> $0.01.
  const tickSize = rawTick * 10 ** (baseDec - 6);
  const maxLeverage = m.leverageTiers?.[0]?.maxLeverage ?? 1;
  return {
    symbol: m.symbol,
    name: m.metadata?.name ?? m.symbol,
    tickSize,
    maxLeverage,
  };
}

let marketsCache: MarketInfo[] | null = null;
let marketsCacheAt = 0;
const MARKETS_CACHE_TTL_MS = 60_000;

export async function fetchMarkets(): Promise<MarketInfo[]> {
  const now = Date.now();
  if (marketsCache && now - marketsCacheAt < MARKETS_CACHE_TTL_MS) {
    return marketsCache;
  }
  // Primary: /v1/view/exchange/markets. Fallback: /exchange/markets (same payload).
  let raw: RawMarket[];
  try {
    raw = await fetchJson<RawMarket[]>("/v1/view/exchange/markets");
  } catch {
    raw = await fetchJson<RawMarket[]>("/exchange/markets");
  }
  const active = raw.filter((m) => (m.marketStatus ?? "active") === "active");
  const list = (active.length > 0 ? active : raw).map(toMarketInfo);
  marketsCache = list;
  marketsCacheAt = Date.now();
  return list;
}

/** True when the symbol exists in the live market list (checked 2026-12-03). */
export async function isMarketAvailable(symbol: string): Promise<boolean> {
  const sym = normalizeSymbol(symbol);
  const markets = await fetchMarkets();
  return markets.some((m) => m.symbol === sym);
}

/** POPULAR_SYMBOLS filtered to symbols that actually exist on Phoenix. */
export async function getAvailablePopularSymbols(): Promise<string[]> {
  const markets = await fetchMarkets();
  const have = new Set(markets.map((m) => m.symbol));
  return POPULAR_SYMBOLS.filter((s) => have.has(s));
}

// ---------------------------------------------------------------------------
// Mark price
// ---------------------------------------------------------------------------

interface RawMarkPrice {
  slot?: number;
  markPrice?: { price?: number; slot?: number };
}

export async function fetchMarkPrice(symbol: string): Promise<{ price: number; slot: number }> {
  const sym = normalizeSymbol(symbol);
  const data = await fetchJson<RawMarkPrice>(`/v1/market/${sym}/mark-price`);
  const price = data.markPrice?.price;
  if (typeof price !== "number" || !Number.isFinite(price)) {
    throw new Error(`Phoenix mark-price for ${sym}: no price in response`);
  }
  return { price, slot: data.markPrice?.slot ?? data.slot ?? 0 };
}

// ---------------------------------------------------------------------------
// Order book
// ---------------------------------------------------------------------------

interface RawOrderbook {
  bids?: [number, number][];
  asks?: [number, number][];
}

export async function fetchOrderbook(
  symbol: string,
): Promise<{ bids: [number, number][]; asks: [number, number][] }> {
  const sym = normalizeSymbol(symbol);
  const data = await fetchJson<RawOrderbook>(`/v1/view/orderbook/${sym}`);
  return {
    bids: Array.isArray(data.bids) ? data.bids : [],
    asks: Array.isArray(data.asks) ? data.asks : [],
  };
}

// ---------------------------------------------------------------------------
// Candles
// ---------------------------------------------------------------------------

export interface Candle {
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  /** Epoch milliseconds, as returned by the API. */
  time: number;
}

interface RawCandle {
  open?: number;
  high?: number;
  low?: number;
  close?: number;
  volume?: number;
  time?: number;
}

export async function fetchCandles(
  symbol: string,
  timeframe: string,
  limit: number,
): Promise<Candle[]> {
  const sym = normalizeSymbol(symbol);
  if (!timeframe) {
    throw new Error("fetchCandles: timeframe is required (server returns 400 without it)");
  }
  const data = await fetchJson<RawCandle[]>(
    `/v1/candles/${sym}?timeframe=${encodeURIComponent(timeframe)}&limit=${limit}`,
  );
  return (Array.isArray(data) ? data : []).map((c) => ({
    open: c.open ?? 0,
    high: c.high ?? 0,
    low: c.low ?? 0,
    close: c.close ?? 0,
    volume: c.volume ?? 0,
    time: c.time ?? 0,
  }));
}

// ---------------------------------------------------------------------------
// Funding rates + all-prices snapshot (extra helpers, not part of the UI contract)
// ---------------------------------------------------------------------------

export interface FundingRate {
  timestamp: number;
  /** Funding rate as a decimal string, e.g. "0.001267". */
  fundingRatePercentage: string;
}

export async function fetchFundingRates(symbol: string): Promise<FundingRate[]> {
  const sym = normalizeSymbol(symbol);
  const data = await fetchJson<{ rates?: FundingRate[] }>(`/v1/funding/${sym}/rates`);
  return Array.isArray(data.rates) ? data.rates : [];
}

export interface MarketPrice {
  symbol: string;
  bestBid: number;
  bestAsk: number;
  mid: number;
  markPrice: number;
}

export async function fetchAllPrices(): Promise<MarketPrice[]> {
  const data = await fetchJson<{
    markets?: {
      symbol?: string;
      best_bid?: number;
      best_ask?: number;
      mid?: number;
      mark_price?: number;
    }[];
  }>("/exchange/prices");
  return (data.markets ?? []).map((m) => ({
    symbol: m.symbol ?? "",
    bestBid: m.best_bid ?? 0,
    bestAsk: m.best_ask ?? 0,
    mid: m.mid ?? 0,
    markPrice: m.mark_price ?? 0,
  }));
}
