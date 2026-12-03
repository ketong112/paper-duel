import type { MarketTick } from '../lib/phoenix-ws.ts';
import { fmtPrice, fmtQty } from './format.ts';

interface Props {
  tick: MarketTick | null;
  symbol: string;
}

const TOP = 8;

export default function OrderBook({ tick, symbol }: Props) {
  if (!tick || (tick.bids.length === 0 && tick.asks.length === 0)) {
    return (
      <div className="empty-state">
        Waiting for the {symbol} order book…
      </div>
    );
  }
  const asks = tick.asks.slice(0, TOP);
  const bids = tick.bids.slice(0, TOP);
  const maxQty = Math.max(
    0,
    ...asks.map(([, q]) => q),
    ...bids.map(([, q]) => q),
  );
  const bestAsk = asks.length > 0 ? asks[0][0] : null;
  const bestBid = bids.length > 0 ? bids[0][0] : null;
  const mid = bestAsk !== null && bestBid !== null ? (bestAsk + bestBid) / 2 : tick.price;
  const spread =
    bestAsk !== null && bestBid !== null ? bestAsk - bestBid : null;

  return (
    <div>
      <table className="book-table">
        <tbody>
          {[...asks].reverse().map(([price, qty]) => (
            <tr className="ask" key={`a-${price}`}>
              <td>
                <span>{fmtQty(qty)}</span>
              </td>
              <td>
                <span
                  className="book-depth"
                  style={{
                    width: `${maxQty > 0 ? (qty / maxQty) * 100 : 0}%`,
                    background: '#f43f5e',
                  }}
                />
                <span>{fmtPrice(price)}</span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="book-mid">
        ${fmtPrice(mid)}
        {spread !== null && (
          <span className="muted small" style={{ marginLeft: 8 }}>
            spread ${fmtPrice(spread)}
          </span>
        )}
      </div>
      <table className="book-table">
        <tbody>
          {bids.map(([price, qty]) => (
            <tr className="bid" key={`b-${price}`}>
              <td>
                <span>{fmtQty(qty)}</span>
              </td>
              <td>
                <span
                  className="book-depth"
                  style={{
                    width: `${maxQty > 0 ? (qty / maxQty) * 100 : 0}%`,
                    background: '#22c55e',
                  }}
                />
                <span>{fmtPrice(price)}</span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
