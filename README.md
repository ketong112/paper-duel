# Paper Duel

Paper Duel is a paper-trading duel app on Phoenix perps (Solana). Two players
start with the same virtual balance, trade perpetuals against live Phoenix
market data, and the player with the higher portfolio value at the end of the
duel wins. No real funds are ever at risk — every trade is simulated.

**Live demo:** https://ketong112.github.io/paper-duel/

**Status:** built for the Solana Perps & Prediction Markets Hackathon, December 2026.
Submit target: 8 Dec 2026 (deadline 9 Dec 04:00 WIB).

## How it works

- **Paper trading, $10,000 virtual** per player. Market/limit orders, long/short,
  leverage 1–5x, taker fee 0.035%, maintenance margin 5%, forced liquidation.
- **Live Phoenix data** — REST + WebSocket from `perp-api.phoenix.trade`
  (markets, mark price, order book, candles, funding). No auth, no wallet, no
  on-chain transactions in the demo. If the WebSocket drops, the app falls back
  to REST polling and the connection badge says so.
- **Duels** — create a room (4-letter code) or quick-duel a bot; 15-minute timer;
  live leaderboard by equity. Solo practice mode vs a mean-reversion bot.
  Two tabs in the same browser sync in ~2 seconds via BroadcastChannel +
  localStorage. Click **"Watch a sample duel"** to see bots play instantly.
- **No Rust / no Anchor** — TypeScript only, on top of the Phoenix perp DEX
  (already live on Solana mainnet). Phoenix is a judge of this hackathon.

## Architecture

```
src/lib/phoenix.ts      REST client (markets, mark price, order book, candles, funding)
src/lib/phoenix-ws.ts   WebSocket client + connection status + REST polling fallback
src/lib/engine.ts       paper engine: accounts, positions, margin, PnL, liquidation
src/lib/duel.ts         duel rooms, timer, leaderboard, settlement
src/lib/store.ts        localStorage + BroadcastChannel sync (pluggable adapter)
src/lib/bot.ts          bot opponent (SMA mean-reversion, TP +3% / SL -4%)
src/pages/              Lobby, DuelPage (terminal), ResultScreen
src/components/         MarketList, CandleChart (SVG), OrderBook, OrderTicket,
                        PositionsPanel, Leaderboard
scripts/smoke-phoenix.mjs   live-data smoke test (node)
scripts/smoke-engine.ts     engine smoke test — 33/33 PASS (npm run smoke)
```

## Run locally

```bash
npm install
npm run dev
```

Then open the URL printed by Vite (usually http://localhost:5173).

## Build

```bash
npm run build
npm run preview   # serves the production build locally
```

## Author

ardi ketong
