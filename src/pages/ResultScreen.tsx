import type { LeaderboardRow } from '../lib/duel.ts';
import { fmtSignedUsd, fmtUsd } from '../components/format.ts';

interface Props {
  rows: LeaderboardRow[];
  mode: string;
  onPlayAgain: () => void;
  onRematchBot: () => void;
}

export default function ResultScreen({ rows, mode, onPlayAgain, onRematchBot }: Props) {
  const winner = rows[0] ?? null;
  const isDraw =
    rows.length > 1 && rows[0].equity === rows[1].equity;
  return (
    <div className="result-wrap">
      <div className="trophy" aria-hidden>
        🏆
      </div>
      <h1>{isDraw ? "It's a draw!" : 'Duel over'}</h1>
      {winner && !isDraw && (
        <div className="winner-name">
          {winner.name} wins{mode === 'practice' ? ' the practice round' : ''}!
        </div>
      )}
      {winner && isDraw && (
        <div className="winner-name">Dead even — both finish at {fmtUsd(winner.equity)}.</div>
      )}
      <div className="panel" style={{ textAlign: 'left', marginBottom: 20 }}>
        <div className="panel-head">
          <span>Final standings</span>
        </div>
        {rows.map((row, i) => (
          <div key={row.name} className={`lb-row${i === 0 ? ' leader' : ''}`}>
            <div className="rank">#{i + 1}</div>
            <div>
              <span className="nm">{row.name}</span>
              {row.isBot && <span className="tag bot">BOT</span>}
            </div>
            <div>
              <div className="eq">{fmtUsd(row.equity)}</div>
              <div className={`pl ${row.pnl >= 0 ? 'up' : 'down'}`}>
                {fmtSignedUsd(row.pnl)}
              </div>
            </div>
          </div>
        ))}
      </div>
      <div style={{ display: 'flex', gap: 10, justifyContent: 'center', flexWrap: 'wrap' }}>
        <button type="button" className="btn btn-primary" onClick={onRematchBot}>
          Rematch vs Bot
        </button>
        <button type="button" className="btn" onClick={onPlayAgain}>
          Back to Lobby
        </button>
      </div>
      <p className="small muted" style={{ marginTop: 18 }}>
        Paper trading — no real funds, no on-chain transactions.
      </p>
    </div>
  );
}
