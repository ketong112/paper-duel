// Smoke test for the Paper Duel engine + duel logic.
// Paper trading — no real funds, no on-chain transactions.
// Run: npx tsx scripts/smoke-engine.ts
// Imports the real TS sources (src/lib/*) — no build step needed.

import {
  createAccount,
  openPosition,
  closePosition,
  markToMarket,
  checkLiquidation,
  createLimitOrder,
  processLimitOrders,
} from '../src/lib/engine.ts';
import { createDuel, joinDuel, getLeaderboard } from '../src/lib/duel.ts';
import { botDecide, createBotPlayer } from '../src/lib/bot.ts';
import { subscribe } from '../src/lib/store.ts';

let failures = 0;

function check(name: string, cond: boolean, detail = ''): void {
  if (cond) {
    console.log(`  PASS  ${name}${detail ? ` — ${detail}` : ''}`);
  } else {
    failures += 1;
    console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

function approx(a: number, b: number, tol = 0.01): boolean {
  return Math.abs(a - b) <= tol;
}

console.log('== 1. createAccount ==');
const acct0 = createAccount();
check('starting balance is $10,000', acct0.balance === 10_000, `balance=${acct0.balance}`);
check('no positions', acct0.positions.length === 0);

console.log('== 2. Open long SOL $1,000 @ $67 (1x) ==');
const acct1 = openPosition(acct0, 'SOL', 'long', 1_000, 67, 1);
check('input account untouched (pure)', acct0.positions.length === 0 && acct0.balance === 10_000);
check('position opened', acct1.positions.length === 1 && acct1.positions[0].side === 'long');
check('size = 1000/67 SOL', approx(acct1.positions[0].size, 1000 / 67, 1e-9), `size=${acct1.positions[0].size}`);
check('taker fee 0.035% deducted', approx(acct1.balance, 10_000 - 0.35), `balance=${acct1.balance}`);

console.log('== 3. Mark to $70 — equity must rise ==');
const mtm = markToMarket(acct1, { SOL: 70 });
const expectedUnrealized = (70 - 67) * (1000 / 67); // ≈ $44.78
check('unrealized PnL ≈ $44.78', approx(mtm.unrealizedPnl, expectedUnrealized), `unrealized=${mtm.unrealizedPnl.toFixed(2)}`);
check('equity > $10,000', mtm.equity > 10_000, `equity=${mtm.equity.toFixed(2)}`);
check('equity ≈ $10,044.43', approx(mtm.equity, 10_000 - 0.35 + expectedUnrealized), `equity=${mtm.equity.toFixed(2)}`);
check('margin used = $1,000 @1x', approx(mtm.marginUsed, 1000 / 67 * 70, 0.01), `marginUsed=${mtm.marginUsed.toFixed(2)}`);

console.log('== 4. Close @ $70 — realized PnL ==');
const acct2 = closePosition(acct1, 'SOL', 70);
const closeFee = (1000 / 67) * 70 * 0.00035; // ≈ $0.37
const expectedRealized = expectedUnrealized - 0.35 - closeFee; // open fee + close fee
check('position closed', acct2.positions.length === 0);
check(
  'realized PnL ≈ $44.06 (net of both fees)',
  approx(acct2.realizedPnl, expectedRealized),
  `realizedPnl=${acct2.realizedPnl.toFixed(2)}`,
);
check('balance ≈ $10,044.06', approx(acct2.balance, 10_000 + expectedRealized), `balance=${acct2.balance.toFixed(2)}`);

console.log('== 5. Liquidation: long $50,000 @ $67 (5x), price crashes to $40 ==');
let acct3 = createAccount();
acct3 = openPosition(acct3, 'SOL', 'long', 50_000, 67, 5); // margin $10,000 = full balance
const mtmCrash = markToMarket(acct3, { SOL: 40 });
check('equity deeply negative pre-liquidation', mtmCrash.equity < 0, `equity=${mtmCrash.equity.toFixed(2)}`);
const acct4 = checkLiquidation(acct3, { SOL: 40 });
check('liquidated flag set', acct4.liquidated === true);
check('position force-closed', acct4.positions.length === 0);
check('balance clamped at $0 (bankrupt, not negative)', acct4.balance === 0, `balance=${acct4.balance}`);
check('original account untouched (pure)', acct3.positions.length === 1 && acct3.liquidated === false);

console.log('== 6. Limit order: buy $1,000 SOL @ $65 ==');
let acct5 = createAccount();
const lo = createLimitOrder('SOL', 'long', 1_000, 65, 1);
let res = processLimitOrders(acct5, [lo], { SOL: 67 });
check('not filled at $67 (above limit)', res.filled.length === 0 && res.remaining.length === 1);
res = processLimitOrders(res.account, res.remaining, { SOL: 65 });
check('filled when price touches $65', res.filled.length === 1 && res.remaining.length === 0);
check('position opened at limit price', res.account.positions.length === 1 && res.account.positions[0].entryPrice === 65);

console.log('== 7. Duel: create / join / leaderboard ==');
const duel = createDuel('ardi ketong');
check('room code is 4 letters', /^[A-Z]{4}$/.test(duel.code), `code=${duel.code}`);
check('starts in lobby', duel.status === 'lobby');
check('join with bad code returns null', joinDuel('ZZZZ', 'teman') === null);
const joined = joinDuel(duel.code, 'teman');
check('join succeeds and goes live', joined !== null && joined.status === 'live' && joined.players.length === 2);
check('15-minute timer set', joined !== null && joined.endsAt > Date.now() && joined.endsAt - Date.now() <= 15 * 60 * 1000);
if (joined) {
  // Give player 1 a winning long, then check the leaderboard order.
  const p1Account = openPosition(joined.players[0].account, 'SOL', 'long', 1_000, 67, 1);
  const duelWithTrade = { ...joined, players: [{ ...joined.players[0], account: p1Account }, joined.players[1]] };
  const board = getLeaderboard(duelWithTrade, { SOL: 70 });
  check('leaderboard sorted by equity desc', board[0].name === 'ardi ketong' && board[0].equity > board[1].equity,
    `1st=${board[0].name} $${board[0].equity.toFixed(2)} | 2nd=${board[1].name} $${board[1].equity.toFixed(2)}`);
}

console.log('== 8. Bot ==');
const bot = createBotPlayer();
check('bot player flagged isBot', bot.isBot === true, `name=${bot.name}`);
check('botDecide needs 20+ prices', botDecide([70, 71, 72], bot.account, 'SOL') === null);
// Mean reversion: flat 70, then a dip to 67 — bot should want to go long.
const history = [...Array(20).fill(70), 69, 68.5, 68, 67.5, 67];
let decision: ReturnType<typeof botDecide> = null;
for (let i = 0; i < 30 && !decision; i++) decision = botDecide(history, bot.account, 'SOL');
check('bot goes long after a dip below the mean', decision !== null && decision.side === 'long',
  decision ? `side=${decision.side} size=$${decision.sizeUsd}` : 'no decision in 30 tries');
if (decision) {
  check('bot size within $500–$2,000', decision.sizeUsd >= 500 && decision.sizeUsd <= 2000, `size=$${decision.sizeUsd}`);
  const botWithPos = openPosition(bot.account, 'SOL', decision.side, decision.sizeUsd, 67, 1);
  check('bot holds back while a position is open', botDecide(history, botWithPos, 'SOL') === null);
}

console.log('== 9. Store subscribe (in-memory fallback in Node) ==');
let notified = 0;
const unsub = subscribe(() => {
  notified += 1;
});
createDuel('subscriber-test');
check('subscriber notified on save', notified >= 1, `notifications=${notified}`);
unsub();

console.log(failures === 0 ? '\nALL SMOKE TESTS PASSED' : `\n${failures} SMOKE TEST(S) FAILED`);
process.exit(failures === 0 ? 0 : 1);
