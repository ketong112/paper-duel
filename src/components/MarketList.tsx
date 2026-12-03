import type { MarketInfo } from '../lib/phoenix.ts';
import type { MarketTick } from '../lib/phoenix-ws.ts';
import { fmtPct, fmtPrice } from './format.ts';

interface Props {
  markets: MarketInfo[];
  ticks: Record<string, MarketTick>;
  /** 24h-ish change per symbol (fraction, e.g. 0.02 = +2%). */
  changes: Record<string, number>;
  selected: string;
  onSelect: (symbol: string) => void;
  loading: boolean;
}

export default function MarketList({ markets, ticks, changes, selected, onSelect, loading }: Props) {
  if (loading) {
    return (
      <div className="empty-state">
        <span className="spinner" /> Loading markets…
      </div>
    );
  }
  if (markets.length === 0) {
    return (
      <div className="empty-state">
        No markets available from Phoenix right now. Check your connection
        and reload.
      </div>
    );
  }
  return (
    <div>
      {markets.map((m) => {
        const tick = ticks[m.symbol];
        const chg = changes[m.symbol];
        return (
          <button
            key={m.symbol}
            type="button"
            className={`market-row${selected === m.symbol ? ' active' : ''}`}
            onClick={() => onSelect(m.symbol)}
          >
            <span>
              <span className="sym">{m.symbol}-PERP</span>
              <br />
              <span className="mname">{m.name}</span>
            </span>
            <span>
              <span className="price">
                {tick && tick.price > 0 ? `$${fmtPrice(tick.price)}` : '—'}
              </span>
              <br />
              <span className={`chg ${chg !== undefined ? (chg >= 0 ? 'up' : 'down') : ''}`}>
                {chg !== undefined ? fmtPct(chg) : '—'}
              </span>
            </span>
          </button>
        );
      })}
    </div>
  );
}
