// Paper Duel — paper trading engine.
// Paper trading — no real funds, no on-chain transactions.
// Pure TypeScript: no React, no network calls, no imports from UI or data
// layers. The engine receives prices as plain numbers (best bid/ask, mark)
// supplied by the caller — it never fetches prices itself.
// All functions are pure: they never mutate their arguments and always
// return a new Account (deep copy of positions).

export type Side = 'long' | 'short';

export interface Position {
  symbol: string;
  side: Side;
  /** Base units, e.g. SOL for SOL-PERP. Notional USD = size * entryPrice. */
  size: number;
  entryPrice: number;
  leverage: number;
}

export interface Account {
  /** Cash collateral in USD. Includes margin locked in open positions. */
  balance: number;
  positions: Position[];
  /** Net realized PnL in USD, including fees paid. */
  realizedPnl: number;
  /** True once any position has been force-closed by liquidation. */
  liquidated: boolean;
}

/** Virtual starting capital per player (ATM-STUDY §5 concept A). */
export const STARTING_BALANCE = 10_000;
/** Phoenix taker fee, 0.035% per fill. */
export const TAKER_FEE_RATE = 0.00035;
/** Maintenance margin as a fraction of notional. */
export const MAINTENANCE_MARGIN_RATE = 0.05;
export const MIN_LEVERAGE = 1;
export const MAX_LEVERAGE = 5;

export function createAccount(): Account {
  return { balance: STARTING_BALANCE, positions: [], realizedPnl: 0, liquidated: false };
}

function cloneAccount(acct: Account): Account {
  return {
    balance: acct.balance,
    positions: acct.positions.map((p) => ({ ...p })),
    realizedPnl: acct.realizedPnl,
    liquidated: acct.liquidated,
  };
}

function validateLeverage(leverage: number): void {
  if (!Number.isFinite(leverage) || leverage < MIN_LEVERAGE || leverage > MAX_LEVERAGE) {
    throw new Error(`Leverage must be between ${MIN_LEVERAGE}x and ${MAX_LEVERAGE}x (got ${leverage})`);
  }
}

function feeFor(notionalUsd: number): number {
  return notionalUsd * TAKER_FEE_RATE;
}

/** Unrealized PnL of one position at a given mark price. */
export function positionUnrealizedPnl(pos: Position, markPrice: number): number {
  const dir = pos.side === 'long' ? 1 : -1;
  return (markPrice - pos.entryPrice) * pos.size * dir;
}

export function positionNotional(pos: Position, price: number): number {
  return pos.size * price;
}

export function positionMarginUsed(pos: Position, price: number): number {
  return positionNotional(pos, price) / pos.leverage;
}

/**
 * Open (or add to / net against) a position.
 *
 * @param price Fill price supplied by the caller: the best ask for a long,
 *   the best bid for a short (market order), or the limit price for a
 *   filled limit order. The engine never fetches prices itself.
 * @param sizeUsd Notional size in USD.
 * @param leverage 1–5x (default 1x at the call site; validated here).
 * @throws If leverage is out of range, size/price is invalid, or the
 *   required margin exceeds the account's free balance.
 */
export function openPosition(
  acct: Account,
  symbol: string,
  side: Side,
  sizeUsd: number,
  price: number,
  leverage: number,
): Account {
  if (!Number.isFinite(sizeUsd) || sizeUsd <= 0) throw new Error(`sizeUsd must be > 0 (got ${sizeUsd})`);
  if (!Number.isFinite(price) || price <= 0) throw new Error(`price must be > 0 (got ${price})`);
  validateLeverage(leverage);

  const next = cloneAccount(acct);
  const newSize = sizeUsd / price; // base units
  const fee = feeFor(sizeUsd);

  const existingIdx = next.positions.findIndex((p) => p.symbol === symbol);

  if (existingIdx === -1) {
    const margin = sizeUsd / leverage;
    if (margin > freeBalance(next)) {
      throw new Error(
        `Insufficient margin: need $${margin.toFixed(2)} (notional $${sizeUsd.toFixed(2)} @ ${leverage}x), free balance $${freeBalance(next).toFixed(2)}`,
      );
    }
    next.positions.push({ symbol, side, size: newSize, entryPrice: price, leverage });
    next.balance -= fee;
    next.realizedPnl -= fee;
    return next;
  }

  const existing = next.positions[existingIdx];
  if (existing.side === side) {
    // Add to the position: weighted-average entry, notional-weighted leverage.
    const oldNotional = existing.size * existing.entryPrice;
    const totalNotional = oldNotional + sizeUsd;
    const margin = sizeUsd / leverage;
    if (margin > freeBalance(next)) {
      throw new Error(
        `Insufficient margin: need $${margin.toFixed(2)}, free balance $${freeBalance(next).toFixed(2)}`,
      );
    }
    existing.entryPrice = (oldNotional + sizeUsd) / (existing.size + newSize);
    existing.leverage =
      (oldNotional * existing.leverage + sizeUsd * leverage) / totalNotional;
    existing.size += newSize;
    next.balance -= fee;
    next.realizedPnl -= fee;
    return next;
  }

  // Opposite side: net against the existing position (close/reduce/flip).
  const closeSize = Math.min(existing.size, newSize);
  const closeNotional = closeSize * price;
  const closeFee = feeFor(closeNotional);
  const pnl = (price - existing.entryPrice) * closeSize * (existing.side === 'long' ? 1 : -1);
  const netPnl = pnl - closeFee;
  next.balance += netPnl;
  next.realizedPnl += netPnl;

  const remainingSize = newSize - closeSize;
  if (remainingSize <= 0) {
    // Fully netted (or reduced). Drop the position if fully closed.
    existing.size -= closeSize;
    if (existing.size <= 1e-12) next.positions.splice(existingIdx, 1);
    // The taker fee on the new order's filled part is already covered by
    // closeFee on the netted notional; charge fee only on the remainder
    // (zero here) — nothing more to do.
    return next;
  }

  // Flip: remainder opens a fresh position on the new side.
  // Fee was charged on the netted part above; charge it on the remainder too.
  const remainderNotional = remainingSize * price;
  const remainderFee = feeFor(remainderNotional);
  const margin = remainderNotional / leverage;
  if (margin > freeBalance(next)) {
    // Not enough free margin for the flip: keep the netted result and
    // leave the remainder unfilled rather than failing the whole trade.
    // (The close half is already applied.)
    return next;
  }
  next.positions[existingIdx] = { symbol, side, size: remainingSize, entryPrice: price, leverage };
  next.balance -= remainderFee;
  next.realizedPnl -= remainderFee;
  return next;
}

/** Close an entire position at `price` (best bid for a long, best ask for a short). */
export function closePosition(acct: Account, symbol: string, price: number): Account {
  if (!Number.isFinite(price) || price <= 0) throw new Error(`price must be > 0 (got ${price})`);
  const next = cloneAccount(acct);
  const idx = next.positions.findIndex((p) => p.symbol === symbol);
  if (idx === -1) return next; // nothing to close; return an unchanged copy

  const pos = next.positions[idx];
  const pnl = positionUnrealizedPnl(pos, price);
  const fee = feeFor(pos.size * price);
  const netPnl = pnl - fee;
  next.balance += netPnl;
  next.realizedPnl += netPnl;
  next.positions.splice(idx, 1);
  return next;
}

export function markToMarket(
  acct: Account,
  prices: Record<string, number>,
): { equity: number; unrealizedPnl: number; marginUsed: number } {
  let unrealizedPnl = 0;
  let marginUsed = 0;
  for (const pos of acct.positions) {
    const mark = prices[pos.symbol];
    if (mark === undefined || !Number.isFinite(mark)) continue; // no quote: skip
    unrealizedPnl += positionUnrealizedPnl(pos, mark);
    marginUsed += positionMarginUsed(pos, mark);
  }
  return { equity: acct.balance + unrealizedPnl, unrealizedPnl, marginUsed };
}

/** Free (unlocked) balance available for new margin. */
export function freeBalance(acct: Account, prices?: Record<string, number>): number {
  if (!prices) {
    // Without live prices, margin is computed at entry prices.
    const used = acct.positions.reduce((sum, p) => sum + (p.size * p.entryPrice) / p.leverage, 0);
    return acct.balance - used;
  }
  return acct.balance - markToMarket(acct, prices).marginUsed;
}

/**
 * Force-close every position whose maintenance margin exceeds the account
 * equity, at the given mark prices. Liquidated positions are closed at
 * mark (taker fee applies) and `liquidated` is set to true. If the realized
 * loss wipes the account, balance is clamped at 0 (bankruptcy).
 * Pure: returns a new Account; the input is untouched.
 */
export function checkLiquidation(acct: Account, prices: Record<string, number>): Account {
  const { equity } = markToMarket(acct, prices);
  const next = cloneAccount(acct);
  let hit = false;
  for (let i = next.positions.length - 1; i >= 0; i--) {
    const pos = next.positions[i];
    const mark = prices[pos.symbol];
    if (mark === undefined || !Number.isFinite(mark)) continue;
    const maintenanceMargin = positionNotional(pos, mark) * MAINTENANCE_MARGIN_RATE;
    if (equity < maintenanceMargin) {
      const pnl = positionUnrealizedPnl(pos, mark);
      const fee = feeFor(pos.size * mark);
      next.balance += pnl - fee;
      next.realizedPnl += pnl - fee;
      next.positions.splice(i, 1);
      hit = true;
    }
  }
  if (hit) {
    next.liquidated = true;
    if (next.balance < 0) next.balance = 0;
  }
  return next;
}

/** True if any position would be liquidated at the given mark prices. */
export function isLiquidatable(acct: Account, prices: Record<string, number>): boolean {
  const { equity } = markToMarket(acct, prices);
  return acct.positions.some((pos) => {
    const mark = prices[pos.symbol];
    if (mark === undefined || !Number.isFinite(mark)) return false;
    return equity < positionNotional(pos, mark) * MAINTENANCE_MARGIN_RATE;
  });
}

// ---------------------------------------------------------------------------
// Limit orders (kept outside Account so the contract shape stays untouched).
// A limit order executes when the market touches its limit price:
//   - long (buy): executes when price <= limitPrice
//   - short (sell): executes when price >= limitPrice
// ---------------------------------------------------------------------------

export interface LimitOrder {
  id: string;
  symbol: string;
  side: Side;
  /** Notional size in USD. */
  sizeUsd: number;
  limitPrice: number;
  leverage: number;
}

let limitOrderSeq = 0;

export function createLimitOrder(
  symbol: string,
  side: Side,
  sizeUsd: number,
  limitPrice: number,
  leverage: number,
): LimitOrder {
  if (!Number.isFinite(sizeUsd) || sizeUsd <= 0) throw new Error('sizeUsd must be > 0');
  if (!Number.isFinite(limitPrice) || limitPrice <= 0) throw new Error('limitPrice must be > 0');
  validateLeverage(leverage);
  limitOrderSeq += 1;
  return {
    id: `lo-${Date.now().toString(36)}-${limitOrderSeq}`,
    symbol,
    side,
    sizeUsd,
    limitPrice,
    leverage,
  };
}

/** True if the market price has touched this limit order's trigger. */
export function limitOrderTouched(order: LimitOrder, price: number): boolean {
  return order.side === 'long' ? price <= order.limitPrice : price >= order.limitPrice;
}

/**
 * Check all pending limit orders against current prices, fill the touched
 * ones through the same engine (market fill at the limit price), and return
 * the new account plus the orders that are still pending.
 * Orders that fail (e.g. insufficient margin) stay pending.
 */
export function processLimitOrders(
  acct: Account,
  orders: LimitOrder[],
  prices: Record<string, number>,
): { account: Account; filled: LimitOrder[]; remaining: LimitOrder[] } {
  let account = acct;
  const filled: LimitOrder[] = [];
  const remaining: LimitOrder[] = [];
  for (const order of orders) {
    const price = prices[order.symbol];
    if (price === undefined || !Number.isFinite(price) || !limitOrderTouched(order, price)) {
      remaining.push(order);
      continue;
    }
    try {
      account = openPosition(account, order.symbol, order.side, order.sizeUsd, order.limitPrice, order.leverage);
      filled.push(order);
    } catch {
      remaining.push(order); // e.g. insufficient margin — keep waiting
    }
  }
  return { account, filled, remaining };
}
