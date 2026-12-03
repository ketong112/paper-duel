#!/usr/bin/env node
/**
 * Smoke test for the Phoenix data layer (Paper Duel).
 * Uses only Node globals (fetch + WebSocket) against the same endpoints
 * src/lib/phoenix.ts / src/lib/phoenix-ws.ts use — no SDK, no auth.
 *
 * Checks:
 *   1. REST /v1/view/exchange/markets contains SOL (and the other 5 tickers)
 *   2. REST mark price for SOL
 *   3. REST order book for SOL (top bid / ask)
 *   4. REST candles for SOL (latest 1h candle)
 *   5. WS wss://perp-api.phoenix.trade/v1/ws — first live orderbook message
 *
 * Exit 0 when every check passes, 1 otherwise.
 */

const REST = "https://perp-api.phoenix.trade";
const WS_URL = "wss://perp-api.phoenix.trade/v1/ws";
const TIMEOUT_MS = 20_000;

let failures = 0;

function ok(label, value) {
  console.log(`  PASS  ${label}: ${value}`);
}

function fail(label, reason) {
  failures += 1;
  console.log(`  FAIL  ${label}: ${reason}`);
}

async function getJson(path) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(`${REST}${path}`, {
      signal: controller.signal,
      headers: { accept: "application/json" },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

async function restChecks() {
  console.log("[REST] markets");
  try {
    const markets = await getJson("/v1/view/exchange/markets");
    const symbols = new Set(markets.map((m) => m.symbol));
    for (const s of ["SOL", "BTC", "ETH", "NVDA", "TSLA", "AAPL"]) {
      if (symbols.has(s)) ok(`market ${s} exists`, "active");
      else fail(`market ${s} exists`, "not in market list");
    }
    ok("total markets", markets.length);
  } catch (e) {
    fail("markets", e.message);
  }

  console.log("[REST] SOL mark price");
  let markPrice = null;
  try {
    const data = await getJson("/v1/market/SOL/mark-price");
    markPrice = data?.markPrice?.price;
    if (typeof markPrice === "number") {
      ok("SOL mark price", `$${markPrice} (slot ${data?.markPrice?.slot ?? data?.slot})`);
    } else {
      fail("SOL mark price", "no price in response");
    }
  } catch (e) {
    fail("SOL mark price", e.message);
  }

  console.log("[REST] SOL order book");
  try {
    const book = await getJson("/v1/view/orderbook/SOL");
    const topBid = book?.bids?.[0];
    const topAsk = book?.asks?.[0];
    if (topBid && topAsk) {
      ok("SOL top bid", `$${topBid[0]} x ${topBid[1]}`);
      ok("SOL top ask", `$${topAsk[0]} x ${topAsk[1]}`);
      ok("SOL spread", `$${(topAsk[0] - topBid[0]).toFixed(4)}`);
    } else {
      fail("SOL order book", "empty bids/asks");
    }
  } catch (e) {
    fail("SOL order book", e.message);
  }

  console.log("[REST] SOL candles (1h)");
  try {
    const candles = await getJson("/v1/candles/SOL?timeframe=1h&limit=5");
    const last = Array.isArray(candles) ? candles[candles.length - 1] : null;
    if (last) {
      ok(
        "latest 1h candle",
        `${new Date(last.time).toISOString()} O $${last.open} H $${last.high} L $${last.low} C $${last.close} vol ${Number(last.volume).toFixed(2)}`,
      );
    } else {
      fail("SOL candles", "empty array");
    }
  } catch (e) {
    fail("SOL candles", e.message);
  }
  return markPrice;
}

function wsCheck() {
  return new Promise((resolve) => {
    console.log("[WS] connect + subscribe orderbook SOL");
    const t0 = Date.now();
    let socket;
    try {
      socket = new WebSocket(WS_URL);
    } catch (e) {
      fail("WS connect", e.message);
      resolve();
      return;
    }
    const timeout = setTimeout(() => {
      fail("WS first orderbook", "no orderbook message within 30s");
      try {
        socket.close();
      } catch {
        // ignore
      }
      resolve();
    }, 30_000);

    socket.addEventListener("open", () => {
      ok("WS connected", `${Date.now() - t0}ms`);
      socket.send(
        JSON.stringify({ type: "subscribe", subscription: { channel: "orderbook", symbol: "SOL" } }),
      );
    });
    socket.addEventListener("message", (event) => {
      let msg;
      try {
        msg = JSON.parse(String(event.data));
      } catch {
        return;
      }
      if (msg.channel === "orderbook" && msg.symbol === "SOL" && msg.orderbook) {
        const topBid = msg.orderbook.bids?.[0];
        const topAsk = msg.orderbook.asks?.[0];
        if (topBid && topAsk) {
          clearTimeout(timeout);
          ok("WS live top bid", `$${topBid[0]} x ${topBid[1]}`);
          ok("WS live top ask", `$${topAsk[0]} x ${topAsk[1]}`);
          try {
            socket.close();
          } catch {
            // ignore
          }
          resolve();
        }
      }
    });
    socket.addEventListener("error", () => {
      clearTimeout(timeout);
      fail("WS connect", "socket error");
      resolve();
    });
  });
}

const markPrice = await restChecks();
await wsCheck();

console.log("");
if (failures === 0) {
  console.log(`SMOKE OK — SOL live mark price $${markPrice}`);
  process.exit(0);
} else {
  console.log(`SMOKE FAILED — ${failures} check(s) failed`);
  process.exit(1);
}
