import { useMemo, useState } from 'react';
import type { MarketTick } from '../lib/phoenix-ws.ts';
import { TAKER_FEE_RATE } from '../lib/engine.ts';
import type { LimitOrder } from '../lib/engine.ts';
import { fmtPrice, fmtUsd } from './format.ts';

export type OrderType = 'market' | 'limit';

export interface OrderSubmit {
  type: OrderType;
  side: 'long' | 'short';
  sizeUsd: number;
  limitPrice: number | null;
  leverage: number;
}

interface Props {
  symbol: string;
  tick: MarketTick | null;
  maxLeverage: number;
  freeBalance: number;
  pendingLimits: LimitOrder[];
  disabled: boolean;
  onSubmit: (order: OrderSubmit) => string | null;
  onCancelLimit: (id: string) => void;
}

const QUICK_SIZES = [100, 500, 1000, 2500];

export default function OrderTicket({
  symbol,
  tick,
  maxLeverage,
  freeBalance,
  pendingLimits,
  disabled,
  onSubmit,
  onCancelLimit,
}: Props) {
  const [type, setType] = useState<OrderType>('market');
  const [sizeUsd, setSizeUsd] = useState(1000);
  const [leverage, setLeverage] = useState(1);
  const [limitPrice, setLimitPrice] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [flash, setFlash] = useState<string | null>(null);

  const bestAsk = tick && tick.asks.length > 0 ? tick.asks[0][0] : null;
  const bestBid = tick && tick.bids.length > 0 ? tick.bids[0][0] : null;
  const mark = tick?.price ?? null;
  const levCap = Math.min(5, Math.max(1, maxLeverage || 5));

  const parsedLimit = type === 'limit' ? Number(limitPrice) : NaN;

  const estimates = useMemo(() => {
    const margin = sizeUsd / leverage;
    const fee = sizeUsd * TAKER_FEE_RATE;
    return { margin, fee };
  }, [sizeUsd, leverage]);

  const canTrade = !disabled && mark !== null && mark > 0;

  function submit(side: 'long' | 'short') {
    setError(null);
    setFlash(null);
    if (type === 'limit') {
      if (!Number.isFinite(parsedLimit) || parsedLimit <= 0) {
        setError('Enter a valid limit price.');
        return;
      }
    }
    if (!Number.isFinite(sizeUsd) || sizeUsd <= 0) {
      setError('Size must be greater than $0.');
      return;
    }
    const err = onSubmit({
      type,
      side,
      sizeUsd,
      limitPrice: type === 'limit' ? parsedLimit : null,
      leverage,
    });
    if (err) {
      setError(err);
    } else if (type === 'limit') {
      setFlash(`Limit ${side} order placed at $${fmtPrice(parsedLimit)} — it will fill when the market touches that price.`);
    }
  }

  const myLimits = pendingLimits.filter((o) => o.symbol === symbol);

  return (
    <div className="panel">
      <div className="panel-head">
        <span>Order Ticket — {symbol}-PERP</span>
        <span className="tiny" style={{ textTransform: 'none', letterSpacing: 0 }}>
          Max {levCap}x
        </span>
      </div>
      <div className="panel-body">
        <div className="seg" role="tablist" aria-label="Order type">
          <button
            type="button"
            className={type === 'market' ? 'active' : ''}
            onClick={() => setType('market')}
          >
            Market
          </button>
          <button
            type="button"
            className={type === 'limit' ? 'active' : ''}
            onClick={() => setType('limit')}
          >
            Limit
          </button>
        </div>

        <div className="ticket-grid">
          <div className="full">
            <label className="field" htmlFor="ticket-size">
              Size (USD notional)
            </label>
            <input
              id="ticket-size"
              className="input mono"
              type="number"
              min={1}
              step={10}
              value={sizeUsd}
              onChange={(e) => setSizeUsd(Number(e.target.value))}
              disabled={disabled}
            />
            <div className="quick-sizes" style={{ marginTop: 7 }}>
              {QUICK_SIZES.map((s) => (
                <button
                  key={s}
                  type="button"
                  className={sizeUsd === s ? 'on' : ''}
                  onClick={() => setSizeUsd(s)}
                  disabled={disabled}
                >
                  ${s.toLocaleString('en-US')}
                </button>
              ))}
            </div>
          </div>

          {type === 'limit' && (
            <div className="full">
              <label className="field" htmlFor="ticket-limit">
                Limit price (USD)
                {mark !== null && (
                  <span className="muted" style={{ fontWeight: 400 }}>
                    {' '}
                    — mark ${fmtPrice(mark)}
                  </span>
                )}
              </label>
              <input
                id="ticket-limit"
                className="input mono"
                type="number"
                min={0}
                step="any"
                placeholder={mark !== null ? fmtPrice(mark) : '0.00'}
                value={limitPrice}
                onChange={(e) => setLimitPrice(e.target.value)}
                disabled={disabled}
              />
            </div>
          )}

          <div className="full">
            <label className="field" htmlFor="ticket-lev">
              Leverage — {leverage}x
              <span className="muted" style={{ fontWeight: 400 }}>
                {' '}
                (free balance {fmtUsd(freeBalance)})
              </span>
            </label>
            <input
              id="ticket-lev"
              className="lev-range"
              type="range"
              min={1}
              max={levCap}
              step={1}
              value={leverage}
              onChange={(e) => setLeverage(Number(e.target.value))}
              disabled={disabled}
            />
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                color: 'var(--muted-2)',
                fontSize: 11,
              }}
            >
              <span>1x</span>
              <span>{levCap}x</span>
            </div>
          </div>
        </div>

        <dl className="estimate">
          <dt>Est. margin required</dt>
          <dd>{fmtUsd(estimates.margin)}</dd>
          <dt>Est. taker fee (0.035%)</dt>
          <dd>{fmtUsd(estimates.fee)}</dd>
          <dt>Est. fill — long</dt>
          <dd>
            {type === 'market'
              ? bestAsk !== null
                ? `$${fmtPrice(bestAsk)}`
                : '—'
              : parsedLimit > 0
                ? `$${fmtPrice(parsedLimit)}`
                : '—'}
          </dd>
          <dt>Est. fill — short</dt>
          <dd>
            {type === 'market'
              ? bestBid !== null
                ? `$${fmtPrice(bestBid)}`
                : '—'
              : parsedLimit > 0
                ? `$${fmtPrice(parsedLimit)}`
                : '—'}
          </dd>
        </dl>

        {error && (
          <div className="error-box" style={{ marginBottom: 12 }}>
            {error}
          </div>
        )}
        {flash && (
          <div className="info-box" style={{ marginBottom: 12 }}>
            {flash}
          </div>
        )}

        <div className="ticket-actions">
          <button
            type="button"
            className="btn btn-long"
            disabled={!canTrade}
            onClick={() => submit('long')}
          >
            Buy Long
          </button>
          <button
            type="button"
            className="btn btn-short"
            disabled={!canTrade}
            onClick={() => submit('short')}
          >
            Sell Short
          </button>
        </div>
        {!canTrade && !disabled && (
          <p className="small muted" style={{ marginTop: 10 }}>
            Waiting for live prices before orders can be placed…
          </p>
        )}
        <p className="tiny muted" style={{ marginTop: 12, marginBottom: 0 }}>
          Paper trading — no real funds, no on-chain transactions. Fills are
          simulated against the live Phoenix order book.
        </p>

        {myLimits.length > 0 && (
          <div style={{ marginTop: 14 }}>
            <div className="small" style={{ fontWeight: 700, marginBottom: 6 }}>
              Pending limit orders — {symbol}
            </div>
            {myLimits.map((o) => (
              <div
                key={o.id}
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: 8,
                  fontSize: 13,
                  padding: '6px 0',
                  borderBottom: '1px solid var(--border-soft)',
                }}
              >
                <span>
                  <span className={`side-tag ${o.side}`}>{o.side.toUpperCase()}</span>{' '}
                  <span className="num">{fmtUsd(o.sizeUsd, 0)}</span> @{' '}
                  <span className="num">${fmtPrice(o.limitPrice)}</span> · {o.leverage}x
                </span>
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  onClick={() => onCancelLimit(o.id)}
                >
                  Cancel
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
