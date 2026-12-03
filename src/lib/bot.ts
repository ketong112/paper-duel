// Paper Duel — bot opponent.
// Paper trading — no real funds, no on-chain transactions.
// The bot trades through the SAME paper engine as human players
// (openPosition / closePosition in ./engine.ts) — it only *decides*
// what to do; the caller executes the decision with the engine.
// Strategy: light mean-reversion on the live price (short MA vs long MA)
// with a random pause of 5–20 seconds between actions, small size
// ($500–$2,000 notional).

import type { Account, Side } from './engine.ts';
import { createPlayer } from './duel.ts';
import type { Player } from './duel.ts';

const BOT_NAMES = ['AlgoBot', 'PaperBot', 'MeanRevy', 'QuantKid', 'BotNaga', 'Satoshi Jr'];

export const BOT_MIN_NOTIONAL_USD = 500;
export const BOT_MAX_NOTIONAL_USD = 2_000;
/** Random pause between bot actions: 5–20 seconds. */
export const BOT_MIN_DELAY_MS = 5_000;
export const BOT_MAX_DELAY_MS = 20_000;

/** Mean-reversion lookback: compare the recent average against this window. */
const SHORT_WINDOW = 5;
const LONG_WINDOW = 20;
/** Trade only when price is at least 0.2% away from the long average. */
const DEVIATION_THRESHOLD = 0.002;
/** 25% of the time the bot sits out even on a signal (spacing + noise). */
const SKIP_PROBABILITY = 0.25;

export function createBotPlayer(name?: string): Player {
  const botName =
    name?.trim() ||
    BOT_NAMES[Math.floor(Math.random() * BOT_NAMES.length)];
  return createPlayer(botName, true);
}

/** Random delay (ms) before the bot's next action: 5,000–20,000. */
export function nextBotDelayMs(): number {
  return BOT_MIN_DELAY_MS + Math.random() * (BOT_MAX_DELAY_MS - BOT_MIN_DELAY_MS);
}

function sma(values: number[]): number {
  return values.reduce((sum, v) => sum + v, 0) / values.length;
}

/**
 * Decide the bot's next trade from live price history (most recent last).
 * Returns null when there is no signal, not enough history, or the bot
 * already holds a position in this symbol (one position at a time).
 * The caller executes a non-null decision via engine.openPosition with
 * the current best bid/ask as the fill price.
 */
export function botDecide(
  priceHistory: number[],
  account: Account,
  symbol: string,
): { side: Side; sizeUsd: number } | null {
  if (priceHistory.length < LONG_WINDOW) return null;
  if (account.positions.some((p) => p.symbol === symbol)) return null;

  const recent = priceHistory.slice(-SHORT_WINDOW);
  const window = priceHistory.slice(-LONG_WINDOW);
  const shortAvg = sma(recent);
  const longAvg = sma(window);
  const latest = priceHistory[priceHistory.length - 1];

  let side: Side | null = null;
  if (latest < longAvg * (1 - DEVIATION_THRESHOLD)) {
    // Price below its mean → expect a bounce → long.
    side = 'long';
  } else if (latest > longAvg * (1 + DEVIATION_THRESHOLD)) {
    // Price above its mean → expect a pullback → short.
    side = 'short';
  }
  if (!side) return null;
  // Sanity: the short average should agree with the direction.
  if (side === 'long' && shortAvg > longAvg) return null;
  if (side === 'short' && shortAvg < longAvg) return null;

  if (Math.random() < SKIP_PROBABILITY) return null;

  const sizeUsd =
    BOT_MIN_NOTIONAL_USD + Math.random() * (BOT_MAX_NOTIONAL_USD - BOT_MIN_NOTIONAL_USD);
  return { side, sizeUsd: Math.round(sizeUsd) };
}

/**
 * Decide whether the bot should close its open position in `symbol`:
 * take profit at +3% of notional or cut the loss at -4%.
 * Returns true when the position should be closed at the current price.
 */
export function botShouldClose(account: Account, symbol: string, price: number): boolean {
  const pos = account.positions.find((p) => p.symbol === symbol);
  if (!pos) return false;
  const notional = pos.size * pos.entryPrice;
  if (notional <= 0) return false;
  const dir = pos.side === 'long' ? 1 : -1;
  const pnlPct = ((price - pos.entryPrice) * pos.size * dir) / notional;
  return pnlPct >= 0.03 || pnlPct <= -0.04;
}
