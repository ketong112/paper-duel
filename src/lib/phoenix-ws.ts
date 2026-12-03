/**
 * Phoenix perpetuals — live WebSocket stream with REST polling fallback.
 *
 * WS: wss://perp-api.phoenix.trade/v1/ws
 * Subscribe format (verified live 2026-12-03):
 *   {"type":"subscribe","subscription":{"channel":"orderbook","symbol":"SOL"}}
 *   {"type":"subscribe","subscription":{"channel":"market","symbol":"SOL"}}
 * Other channels: trades, candles, fundingRate, allMids, exchange.
 *
 * Server messages (verified):
 *   {"channel":"subscriptionStatus","status":"subscribed","subscription":{...}}
 *   {"channel":"orderbook","symbol":"SOL","orderbook":{"bids":[[p,q]...],"asks":[[p,q]...]}}
 *   {"channel":"market","symbol":"SOL","markPx":67.32,"midPx":67.335,"funding":...,
 *    "openInterest":23618.02,"oraclePx":67.33,"prevDayPx":71.75,"dayNtlVlm":...}
 *
 * Behaviour:
 * - One shared socket for all subscribers; auto-reconnect with backoff
 *   (1s, 2s, 4s, 8s, 16s, max 30s); connect timeout 30s.
 * - If the WS is down or silent for a symbol for >10s, REST polling every
 *   5s takes over for that symbol; polling stops as soon as WS data flows.
 * - Uses the global WebSocket (browser + Node 22+), no extra dependency.
 *
 * Connection status (exported via getConnectionStatus /
 * subscribeConnectionStatus) reflects the REAL transport, never the tick
 * cadence: 'live' only while the WS is open and no symbol is on REST
 * polling; 'polling' while any subscribed symbol is fed by REST polling;
 * 'reconnecting' while the WS is down and a retry is pending/in flight;
 * 'connecting' before the first attempt has resolved either way.
 */

import { fetchMarkPrice, fetchOrderbook, normalizeSymbol, PHOENIX_WS_URL } from "./phoenix";

export interface MarketTick {
  price: number;
  bids: [number, number][];
  asks: [number, number][];
}

export type ConnectionStatus = "connecting" | "live" | "polling" | "reconnecting";

type TickCallback = (tick: MarketTick) => void;
type StatusCallback = (status: ConnectionStatus) => void;

const CONNECT_TIMEOUT_MS = 30_000;
const STALE_AFTER_MS = 10_000;
const POLL_INTERVAL_MS = 5_000;
const RECONNECT_BASE_MS = 1_000;
const RECONNECT_MAX_MS = 30_000;

interface SymbolState {
  symbol: string;
  callbacks: Set<TickCallback>;
  price: number | null;
  bids: [number, number][];
  asks: [number, number][];
  lastWsAt: number; // ms epoch of last WS message for this symbol (0 = never)
  pollTimer: ReturnType<typeof setInterval> | null;
  pollInFlight: boolean;
}

const symbols = new Map<string, SymbolState>();

let ws: WebSocket | null = null;
let connecting = false;
let reconnectAttempts = 0;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let watchdogTimer: ReturnType<typeof setInterval> | null = null;
let stopped = false;

const statusListeners = new Set<StatusCallback>();
let lastStatus: ConnectionStatus = "connecting";

/**
 * The real transport status. 'live' requires the WS open AND no subscribed
 * symbol currently fed by REST polling — a silent-but-open socket whose data
 * actually comes from polling must never read as Live.
 */
function computeStatus(): ConnectionStatus {
  const anyPolling = [...symbols.values()].some(
    (st) => st.callbacks.size > 0 && st.pollTimer !== null,
  );
  if (anyPolling) return "polling";
  if (ws !== null && ws.readyState === WebSocket.OPEN) return "live";
  if (connecting) return reconnectAttempts === 0 ? "connecting" : "reconnecting";
  if (reconnectTimer !== null) return "reconnecting";
  return "connecting";
}

function notifyStatus(): void {
  const s = computeStatus();
  if (s === lastStatus) return;
  lastStatus = s;
  for (const cb of [...statusListeners]) {
    try {
      cb(s);
    } catch {
      // A crashing listener must not break the stream for the others.
    }
  }
}

/** Current connection status (see computeStatus). */
export function getConnectionStatus(): ConnectionStatus {
  return computeStatus();
}

/**
 * Subscribe to connection-status changes (fires on every change only).
 * Read the current value with getConnectionStatus() — e.g. as a React
 * useState initializer — so no setState runs synchronously in an effect.
 * Returns an unsubscribe function.
 */
export function subscribeConnectionStatus(cb: StatusCallback): () => void {
  statusListeners.add(cb);
  return () => {
    statusListeners.delete(cb);
  };
}

function now(): number {
  return Date.now();
}

function getState(symbol: string): SymbolState {
  let st = symbols.get(symbol);
  if (!st) {
    st = {
      symbol,
      callbacks: new Set(),
      price: null,
      bids: [],
      asks: [],
      lastWsAt: 0,
      pollTimer: null,
      pollInFlight: false,
    };
    symbols.set(symbol, st);
  }
  return st;
}

function emit(st: SymbolState): void {
  if (st.price === null) return;
  if (st.callbacks.size === 0) return;
  const tick: MarketTick = { price: st.price, bids: st.bids, asks: st.asks };
  for (const cb of [...st.callbacks]) {
    try {
      cb(tick);
    } catch {
      // A crashing subscriber must not break the stream for the others.
    }
  }
}

function sendSubscribe(symbol: string): void {
  if (!ws || ws.readyState !== WebSocket.OPEN) return;
  for (const channel of ["orderbook", "market"] as const) {
    try {
      ws.send(
        JSON.stringify({ type: "subscribe", subscription: { channel, symbol } }),
      );
    } catch {
      // Socket died mid-send; the reconnect path will resubscribe.
    }
  }
}

function scheduleReconnect(): void {
  if (stopped || reconnectTimer !== null) return;
  const delay = Math.min(RECONNECT_BASE_MS * 2 ** reconnectAttempts, RECONNECT_MAX_MS);
  reconnectAttempts += 1;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connect();
  }, delay);
  notifyStatus();
}

function connect(): void {
  if (stopped || connecting || (ws && ws.readyState === WebSocket.OPEN)) return;
  connecting = true;
  notifyStatus();

  let socket: WebSocket;
  try {
    socket = new WebSocket(PHOENIX_WS_URL);
  } catch {
    connecting = false;
    scheduleReconnect();
    notifyStatus();
    return;
  }
  ws = socket;

  const connectTimer = setTimeout(() => {
    // Connect timed out (15s was seen timing out once; contract says 30s).
    if (socket.readyState !== WebSocket.OPEN) {
      try {
        socket.close();
      } catch {
        // Already gone.
      }
    }
  }, CONNECT_TIMEOUT_MS);

  socket.addEventListener("open", () => {
    clearTimeout(connectTimer);
    connecting = false;
    reconnectAttempts = 0;
    notifyStatus();
    // Resubscribe everything (also after a reconnect).
    for (const st of symbols.values()) {
      if (st.callbacks.size > 0) sendSubscribe(st.symbol);
    }
  });

  socket.addEventListener("message", (event) => {
    let msg: {
      channel?: string;
      symbol?: string;
      orderbook?: { bids?: [number, number][]; asks?: [number, number][] };
      markPx?: number;
      midPx?: number;
    };
    try {
      msg = JSON.parse(String(event.data)) as typeof msg;
    } catch {
      return;
    }
    if (!msg.symbol || (msg.channel !== "orderbook" && msg.channel !== "market")) {
      return; // subscriptionStatus acks and other channels are ignored here.
    }
    const st = symbols.get(normalizeSymbol(msg.symbol));
    if (!st || st.callbacks.size === 0) return;
    st.lastWsAt = now();
    stopPolling(st);
    if (msg.channel === "orderbook" && msg.orderbook) {
      if (Array.isArray(msg.orderbook.bids)) st.bids = msg.orderbook.bids;
      if (Array.isArray(msg.orderbook.asks)) st.asks = msg.orderbook.asks;
      if (st.price === null && st.bids.length > 0 && st.asks.length > 0) {
        st.price = (st.bids[0][0] + st.asks[0][0]) / 2;
      } else if (st.price === null && st.bids.length > 0) {
        st.price = st.bids[0][0];
      }
    } else if (msg.channel === "market") {
      if (typeof msg.markPx === "number") st.price = msg.markPx;
      else if (typeof msg.midPx === "number") st.price = msg.midPx;
    }
    emit(st);
  });

  const onDown = () => {
    clearTimeout(connectTimer);
    connecting = false;
    if (ws === socket) ws = null;
    scheduleReconnect();
    notifyStatus();
  };
  socket.addEventListener("close", onDown);
  socket.addEventListener("error", onDown);
}

async function pollOnce(st: SymbolState): Promise<void> {
  if (st.pollInFlight || st.callbacks.size === 0) return;
  st.pollInFlight = true;
  try {
    const [mark, book] = await Promise.all([
      fetchMarkPrice(st.symbol),
      fetchOrderbook(st.symbol),
    ]);
    // A WS message may have arrived while polling; WS data always wins.
    if (now() - st.lastWsAt < STALE_AFTER_MS && st.lastWsAt > 0) return;
    st.price = mark.price;
    st.bids = book.bids;
    st.asks = book.asks;
    emit(st);
  } catch {
    // Poll failures are silent; the next 5s tick retries.
  } finally {
    st.pollInFlight = false;
  }
}

function startPolling(st: SymbolState): void {
  if (st.pollTimer !== null) return;
  void pollOnce(st);
  st.pollTimer = setInterval(() => void pollOnce(st), POLL_INTERVAL_MS);
  notifyStatus();
}

function stopPolling(st: SymbolState): void {
  if (st.pollTimer !== null) {
    clearInterval(st.pollTimer);
    st.pollTimer = null;
    notifyStatus();
  }
}

function ensureWatchdog(): void {
  if (watchdogTimer !== null) return;
  watchdogTimer = setInterval(() => {
    const wsLive = ws !== null && ws.readyState === WebSocket.OPEN;
    for (const st of symbols.values()) {
      if (st.callbacks.size === 0) continue;
      const silentFor = st.lastWsAt === 0 ? Infinity : now() - st.lastWsAt;
      if (!wsLive || silentFor > STALE_AFTER_MS) {
        startPolling(st);
      }
    }
  }, 1_000);
}

/**
 * Subscribe to live price + order book for a symbol.
 * WS live when available; REST polling every 5s when the WS is down or
 * silent for >10s. The callback fires on every price/book update.
 * Returns an unsubscribe function.
 */
export function subscribeMarket(symbol: string, cb: TickCallback): () => void {
  const sym = normalizeSymbol(symbol);
  stopped = false;
  const st = getState(sym);
  st.callbacks.add(cb);
  ensureWatchdog();
  if (ws === null || ws.readyState === WebSocket.CLOSED || ws.readyState === WebSocket.CLOSING) {
    connect();
  } else if (ws.readyState === WebSocket.OPEN) {
    sendSubscribe(sym);
  }
  // If the WS is still connecting, the "open" handler resubscribes.
  // If it never comes up, the watchdog starts REST polling within ~1s
  // (lastWsAt === 0 counts as stale immediately).
  if (st.lastWsAt === 0) startPolling(st);

  let done = false;
  return () => {
    if (done) return;
    done = true;
    st.callbacks.delete(cb);
    if (st.callbacks.size === 0) {
      stopPolling(st);
      // NOTE: no "unsubscribe" frame is sent — that message shape was not
      // verified against the live server, and a bad frame risks killing the
      // shared socket. The server keeps sending for this symbol but the
      // messages are ignored once nobody listens.
    }
  };
}
