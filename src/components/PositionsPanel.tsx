import type { Account } from '../lib/engine.ts';
import { freeBalance, markToMarket, positionUnrealizedPnl } from '../lib/engine.ts';
import { fmtPrice, fmtQty, fmtSignedUsd, fmtUsd } from './format.ts';

interface PlayerView {
  id: string;
  name: string;
  account: Account;
  isBot: boolean;
  isYou: boolean;
}

interface Props {
  players: PlayerView[];
  prices: Record<string, number>;
  /** Called with (playerId, symbol) when the user closes a position. */
  onClose: (playerId: string, symbol: string) => void;
  /** Only the "you" player's positions can be closed. */
  closablePlayerId: string | null;
}

export default function PositionsPanel({ players, prices, onClose, closablePlayerId }: Props) {
  return (
    <div className="panel">
      <div className="panel-head">
        <span>Positions &amp; PnL</span>
      </div>
      {players.map((p) => {
        const { equity, unrealizedPnl, marginUsed } = markToMarket(p.account, prices);
        const free = freeBalance(p.account, prices);
        return (
          <div key={p.id} style={{ borderBottom: '1px solid var(--border-soft)' }}>
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                padding: '10px 14px 0',
                fontSize: 13,
              }}
            >
              <strong>
                {p.name}
                {p.isYou && <span className="tag you" style={{ marginLeft: 6 }}>YOU</span>}
                {p.isBot && (
                  <span className="tag bot" style={{ marginLeft: 6 }}>BOT</span>
                )}
              </strong>
              <span className="num" style={{ fontWeight: 700 }}>
                Equity {fmtUsd(equity)}
              </span>
            </div>
            {p.account.liquidated && (
              <div className="warn-box" style={{ margin: '8px 14px 0' }}>
                Liquidated — one or more positions were force-closed when
                equity fell below maintenance margin.
              </div>
            )}
            {p.account.positions.length === 0 ? (
              <div className="empty-state" style={{ padding: '14px 16px' }}>
                No open positions.
              </div>
            ) : (
              <div>
                {p.account.positions.map((pos) => {
                  const mark = prices[pos.symbol];
                  const pnl =
                    mark !== undefined ? positionUnrealizedPnl(pos, mark) : 0;
                  const canClose = closablePlayerId === p.id && mark !== undefined;
                  return (
                    <div
                      key={`${pos.symbol}-${pos.side}`}
                      className="pos-row"
                    >
                      <div className="pos-main">
                        <div>
                          <span className={`side-tag ${pos.side}`}>
                            {pos.side === 'long' ? 'LONG' : 'SHORT'}
                          </span>{' '}
                          <strong>{pos.symbol}</strong>
                          <span className="muted tiny"> {pos.leverage}x</span>
                        </div>
                        <div className={`num ${pnl >= 0 ? 'up' : 'down'}`} style={{ fontWeight: 700 }}>
                          {fmtSignedUsd(pnl)}
                        </div>
                      </div>
                      <div className="pos-sub">
                        <span>
                          Size <span className="num">{fmtQty(pos.size)}</span>
                        </span>
                        <span>
                          Entry <span className="num">${fmtPrice(pos.entryPrice)}</span>
                        </span>
                        <span>
                          Mark{' '}
                          <span className="num">
                            {mark !== undefined ? `$${fmtPrice(mark)}` : '—'}
                          </span>
                        </span>
                        {canClose && (
                          <button
                            type="button"
                            className="btn btn-sm"
                            onClick={() => onClose(p.id, pos.symbol)}
                          >
                            Close
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
            <div className="acct-summary">
              <div>
                <div className="k">Balance</div>
                <div className="v">{fmtUsd(p.account.balance)}</div>
              </div>
              <div>
                <div className="k">Unrealized PnL</div>
                <div className={`v ${unrealizedPnl >= 0 ? 'up' : 'down'}`}>
                  {fmtSignedUsd(unrealizedPnl)}
                </div>
              </div>
              <div>
                <div className="k">Realized PnL</div>
                <div className={`v ${p.account.realizedPnl >= 0 ? 'up' : 'down'}`}>
                  {fmtSignedUsd(p.account.realizedPnl)}
                </div>
              </div>
              <div>
                <div className="k">Margin used / free</div>
                <div className="v">
                  {fmtUsd(marginUsed, 0)} / {fmtUsd(free, 0)}
                </div>
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}
