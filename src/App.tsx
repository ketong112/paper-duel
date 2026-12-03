import { useCallback, useState } from 'react';
import { createBotPlayer, DUEL_DURATION_MS, generateRoomCode, startSoloDuel } from './lib/duel.ts';
import type { Duel } from './lib/duel.ts';
import { saveDuel } from './lib/store.ts';
import Lobby from './pages/Lobby.tsx';
import type { DuelMode } from './pages/Lobby.tsx';
import DuelPage from './pages/DuelPage.tsx';

type Screen =
  | { kind: 'lobby' }
  | { kind: 'duel'; duel: Duel; meId: string | null; mode: DuelMode };

export default function App() {
  const [nickname, setNickname] = useState('ardi ketong');
  const [screen, setScreen] = useState<Screen>({ kind: 'lobby' });

  const enterDuel = useCallback((duel: Duel, meId: string | null, mode: DuelMode) => {
    setScreen({ kind: 'duel', duel, meId, mode });
  }, []);

  const goLobby = useCallback(() => setScreen({ kind: 'lobby' }), []);

  const handleRematchBot = useCallback(() => {
    const name = nickname.trim() || 'ardi ketong';
    const duel = startSoloDuel(name);
    setScreen({ kind: 'duel', duel, meId: duel.players[0].id, mode: 'quick' });
  }, [nickname]);

  /** Sample duel for judges: two bots already trading live. */
  const handleWatchDemo = useCallback(() => {
    const duel: Duel = {
      code: generateRoomCode(),
      status: 'live',
      endsAt: Date.now() + DUEL_DURATION_MS,
      players: [createBotPlayer('Demo Trader'), createBotPlayer()],
    };
    saveDuel(duel);
    setScreen({ kind: 'duel', duel, meId: null, mode: 'demo' });
  }, []);

  return (
    <>
      <header className="app-header">
        <span className="brand">
          Paper Duel <span>⚔</span>
        </span>
        <span className="paper-badge">
          <span className="dot" />
          Paper trading — no real funds, no on-chain transactions
        </span>
        <span className="header-spacer" />
        <span className="small muted">Solana Perps &amp; Prediction Markets Hackathon</span>
        {screen.kind === 'duel' && (
          <button type="button" className="btn btn-sm btn-ghost" onClick={goLobby}>
            Lobby
          </button>
        )}
      </header>

      {screen.kind === 'lobby' ? (
        <Lobby
          nickname={nickname}
          onNicknameChange={setNickname}
          onEnterDuel={enterDuel}
          onWatchDemo={handleWatchDemo}
        />
      ) : (
        <DuelPage
          key={screen.duel.code}
          duel={screen.duel}
          meId={screen.meId}
          mode={screen.mode}
          onExit={goLobby}
          onRematchBot={handleRematchBot}
        />
      )}

      <footer className="app-footer">
        <span className="paper-badge">
          <span className="dot" />
          Paper trading — no real funds, no on-chain transactions
        </span>
        <span>
          Live market data: Phoenix perpetuals (mainnet). Fills are simulated
          against the live order book — nothing is broadcast on-chain.
        </span>
        <span style={{ marginLeft: 'auto' }}>
          Built for the Solana Perps &amp; Prediction Markets Hackathon, Dec 2026.
        </span>
      </footer>
    </>
  );
}
