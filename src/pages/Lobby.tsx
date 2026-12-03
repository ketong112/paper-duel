import { useState } from 'react';
import { createDuel, joinDuel, startSoloDuel } from '../lib/duel.ts';
import type { Duel } from '../lib/duel.ts';

interface Props {
  nickname: string;
  onNicknameChange: (name: string) => void;
  onEnterDuel: (duel: Duel, meId: string | null, mode: DuelMode) => void;
  onWatchDemo: () => void;
}

export type DuelMode = 'versus' | 'quick' | 'practice' | 'demo';

export default function Lobby({ nickname, onNicknameChange, onEnterDuel, onWatchDemo }: Props) {
  const [joinCode, setJoinCode] = useState('');
  const [error, setError] = useState<string | null>(null);

  const name = nickname.trim() || 'ardi ketong';

  function handleCreate() {
    setError(null);
    const duel = createDuel(name);
    onEnterDuel(duel, duel.players[0].id, 'versus');
  }

  function handleJoin() {
    setError(null);
    const duel = joinDuel(joinCode, name);
    if (!duel) {
      setError(
        'That code was not found, or the duel already started / is full. Check the code and try again.',
      );
      return;
    }
    onEnterDuel(duel, duel.players[duel.players.length - 1].id, 'versus');
  }

  function handleQuick() {
    setError(null);
    const duel = startSoloDuel(name);
    onEnterDuel(duel, duel.players[0].id, 'quick');
  }

  function handlePractice() {
    setError(null);
    const duel = startSoloDuel(name);
    onEnterDuel(duel, duel.players[0].id, 'practice');
  }

  return (
    <div className="lobby-wrap">
      <div className="hero">
        <h1>
          Paper Duel <span>— trade. outsmart. win.</span>
        </h1>
        <p>
          Head-to-head paper-trading duels on live Phoenix perpetuals. You get
          $10,000 in virtual funds, 15 minutes on the clock, and the real
          Solana order book. Highest equity wins — no wallet, no real money.
        </p>
        <p style={{ marginTop: 12 }}>
          <span className="paper-badge">
            <span className="dot" />
            Paper trading — no real funds, no on-chain transactions
          </span>
        </p>
      </div>

      <div className="lobby-grid">
        <div className="panel lobby-card">
          <div className="panel-body">
            <h2>Your nickname</h2>
            <p className="desc">
              Shown on the leaderboard. No account, no sign-in.
            </p>
            <label className="field" htmlFor="nickname">
              Nickname
            </label>
            <input
              id="nickname"
              className="input"
              type="text"
              maxLength={24}
              value={nickname}
              onChange={(e) => onNicknameChange(e.target.value)}
              placeholder="ardi ketong"
            />

            <div className="lobby-actions" style={{ marginTop: 18 }}>
              <button type="button" className="btn btn-primary btn-block" onClick={handleCreate}>
                Create Duel — get a room code
              </button>
              <div className="join-row">
                <input
                  className="input mono"
                  type="text"
                  maxLength={4}
                  value={joinCode}
                  onChange={(e) => setJoinCode(e.target.value.toUpperCase())}
                  placeholder="CODE"
                  aria-label="Duel room code"
                />
                <button type="button" className="btn" onClick={handleJoin}>
                  Join Duel
                </button>
              </div>
              <div className="row">
                <button type="button" className="btn btn-block" onClick={handleQuick}>
                  Quick Duel vs Bot
                </button>
                <button type="button" className="btn btn-block" onClick={handlePractice}>
                  Practice (solo vs Bot)
                </button>
              </div>
              {error && <div className="error-box">{error}</div>}
            </div>
          </div>
        </div>

        <div className="panel lobby-card">
          <div className="panel-body">
            <h2>How a duel works</h2>
            <ol className="howto">
              <li>
                <b>$10,000 virtual</b> per player. Trade SOL, BTC, ETH and
                US stocks (NVDA, TSLA, AAPL) perpetuals.
              </li>
              <li>
                <b>Live Phoenix prices</b> — fills are simulated against the
                real mainnet order book, with the real 0.035% taker fee.
              </li>
              <li>
                <b>15 minutes.</b> Long or short, up to 5x leverage. Watch
                out — positions liquidate below maintenance margin.
              </li>
              <li>
                <b>Highest equity wins.</b> The leaderboard updates on every
                price tick.
              </li>
              <li>
                <b>Two tabs, one duel:</b> create a room, then open this page
                in a second tab and join with the code.
              </li>
            </ol>
            <div className="demo-strip">
              <span className="small muted">
                Just looking? Watch a duel already in progress.
              </span>
              <button type="button" className="btn" onClick={onWatchDemo}>
                Watch a sample duel
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
