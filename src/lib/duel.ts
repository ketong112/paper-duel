// Paper Duel — duels & leaderboard.
// Paper trading — no real funds, no on-chain transactions.
// Pure TypeScript (no React, no network). Duel state is persisted through
// the store adapter in ./store.ts so the persistence layer can later be
// swapped (e.g. Firebase) without touching this file or the UI.

import { createAccount, markToMarket } from './engine.ts';
import type { Account } from './engine.ts';
import { loadDuel, saveDuel } from './store.ts';
import { createBotPlayer } from './bot.ts';

// Re-exported so the UI can import the bot player factory from either module.
export { createBotPlayer } from './bot.ts';

/** A duel lasts 15 minutes from the moment the second player joins. */
export const DUEL_DURATION_MS = 15 * 60 * 1000;

export interface Player {
  id: string;
  name: string;
  account: Account;
  isBot: boolean;
}

export interface Duel {
  code: string;
  status: 'lobby' | 'live' | 'done';
  /** Epoch ms when the duel ends (set when the duel goes live). */
  endsAt: number;
  players: Player[];
}

function uid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `p-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ'; // no I, L, O — avoids confusion

export function generateRoomCode(): string {
  let code = '';
  for (let i = 0; i < 4; i++) {
    code += CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)];
  }
  return code;
}

export function createPlayer(name: string, isBot = false): Player {
  return { id: uid(), name: name.trim() || 'Player', account: createAccount(), isBot };
}

/**
 * Create a new duel in the lobby. The host waits for a second player;
 * the duel goes live (timer starts) when someone joins via joinDuel,
 * or immediately when a bot is added via startSoloDuel.
 */
export function createDuel(playerName: string): Duel {
  const duel: Duel = {
    code: generateRoomCode(),
    status: 'lobby',
    endsAt: 0, // set when the duel goes live
    players: [createPlayer(playerName)],
  };
  saveDuel(duel);
  return duel;
}

/**
 * Join a duel by room code (case-insensitive). Reads the duel from the
 * store (localStorage in the browser). Returns null when the code does
 * not exist, the duel is already live/done, or it already has 2 players.
 * On success the duel goes live and the 15-minute timer starts.
 */
export function joinDuel(code: string, playerName: string): Duel | null {
  const normalized = code.trim().toUpperCase();
  if (!normalized) return null;
  const duel = loadDuel(normalized);
  if (!duel) return null;
  if (duel.status !== 'lobby' || duel.players.length >= 2) return null;

  const next: Duel = {
    ...duel,
    status: 'live',
    endsAt: Date.now() + DUEL_DURATION_MS,
    players: [...duel.players, createPlayer(playerName)],
  };
  saveDuel(next);
  return next;
}

/**
 * Solo mode: duel against a bot. The duel goes live immediately with a
 * 15-minute timer.
 */
export function startSoloDuel(playerName: string, botName?: string): Duel {
  const duel: Duel = {
    code: generateRoomCode(),
    status: 'live',
    endsAt: Date.now() + DUEL_DURATION_MS,
    players: [createPlayer(playerName), createBotPlayer(botName)],
  };
  saveDuel(duel);
  return duel;
}

/** Mark a duel done once its timer has expired. Pure: returns a new Duel. */
export function settleDuel(duel: Duel, now: number = Date.now()): Duel {
  if (duel.status === 'live' && duel.endsAt > 0 && now >= duel.endsAt) {
    return { ...duel, status: 'done' };
  }
  return duel;
}

export function isDuelOver(duel: Duel, now: number = Date.now()): boolean {
  return duel.status === 'done' || (duel.status === 'live' && duel.endsAt > 0 && now >= duel.endsAt);
}

export interface LeaderboardRow {
  name: string;
  pnl: number;
  equity: number;
  isBot: boolean;
}

/**
 * Leaderboard ordered by equity (== PnL, since every player starts with
 * the same $10,000 virtual capital) descending. The winner is row [0]
 * once the timer has expired.
 */
export function getLeaderboard(
  duel: Duel,
  prices: Record<string, number>,
): LeaderboardRow[] {
  return duel.players
    .map((player) => {
      const { equity, unrealizedPnl } = markToMarket(player.account, prices);
      return {
        name: player.name,
        pnl: player.account.realizedPnl + unrealizedPnl,
        equity,
        isBot: player.isBot,
      };
    })
    .sort((a, b) => b.equity - a.equity);
}

/** The current winner (highest equity), or null when the duel has no players. */
export function getWinner(
  duel: Duel,
  prices: Record<string, number>,
): LeaderboardRow | null {
  const rows = getLeaderboard(duel, prices);
  return rows[0] ?? null;
}
