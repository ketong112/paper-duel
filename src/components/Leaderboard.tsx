import type { LeaderboardRow } from '../lib/duel.ts';
import { fmtSignedUsd, fmtUsd } from './format.ts';

interface Props {
  rows: LeaderboardRow[];
  /** Player id of "you" — matched by name since rows carry no id. */
  youName: string | null;
}

export default function Leaderboard({ rows, youName }: Props) {
  if (rows.length === 0) {
    return <div className="empty-state">No players yet.</div>;
  }
  return (
    <div>
      {rows.map((row, i) => (
        <div key={row.name} className={`lb-row${i === 0 ? ' leader' : ''}`}>
          <div className="rank">#{i + 1}</div>
          <div>
            <span className="nm">{row.name}</span>
            {youName !== null && row.name === youName && (
              <span className="tag you">YOU</span>
            )}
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
  );
}
