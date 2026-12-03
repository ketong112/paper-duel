import { useEffect, useMemo, useRef, useState } from 'react';
import {
  fetchCandles,
  fetchFundingRates,
  fetchMarkets,
  getAvailablePopularSymbols,
  POPULAR_SYMBOLS,
} from '../lib/phoenix.ts';
import type { Candle, MarketInfo } from '../lib/phoenix.ts';
import { subscribeMarket } from '../lib/phoenix-ws.ts';
import type { MarketTick } from '../lib/phoenix-ws.ts';
import {
  checkLiquidation,
  closePosition,
  createLimitOrder,
  freeBalance,
  openPosition,
  processLimitOrders,
} from '../lib/engine.ts';
import type { LimitOrder } from '../lib/engine.ts';
import {
  DUEL_DURATION_MS,
  getLeaderboard,
  settleDuel,
} from '../lib/duel.ts';
import type { Duel } from '../lib/duel.ts';
import { createBotPlayer, botDecide, botShouldClose, nextBotDelayMs } from '../lib/bot.ts';
import { removeDuel, saveDuel, subscribe as subscribeDuel } from '../lib/store.ts';
import MarketList from '../components/MarketList.tsx';
import CandleChart from '../components/CandleChart.tsx';
import OrderBook from '../components/OrderBook.tsx';
import OrderTicket from '../components/OrderTicket.tsx';
import type { OrderSubmit } from '../components/OrderTicket.tsx';
import PositionsPanel from '../components/PositionsPanel.tsx';
import Leaderboard from '../components/Leaderboard.tsx';
import ResultScreen from './ResultScreen.tsx';
import { fmtClock, fmtPct, fmtPrice } from '../components/format.ts';
import type { DuelMode } from './Lobby.tsx';

type ConnStatus = 'connecting' | 'live' | 'polling' | 'reconnecting';

interface Props {
  duel: Duel;
  meId: string | null;
  mode: DuelMode;
  onExit: () => void;
  onRematchBot: () => void;
}

const BOT_LEVERAGE = 2;

export default function DuelPage({ duel: initialDuel, meId, mode, onExit, onRematchBot }: Props) {
  const [duel, setDuelState] = useState<Duel>(initialDuel);
  const duelRef = useRef<Duel>(initialDuel);
  const code = initialDuel.code;

  const [markets, setMarkets] = useState<MarketInfo[]>([]);
  const [symbols, setSymbols] = useState<string[]>([]);
  const [marketsLoading, setMarketsLoading] = useState(true);
  const [selected, setSelected] = useState<string>('SOL');
  const selectedRef = useRef('SOL');
  const [ticks, setTicks] = useState<Record<string, MarketTick>>({});
  const ticksRef = useRef<Record<string, MarketTick>>({});
  const [changes, setChanges] = useState<Record<string, number>>({});
  const [candles, setCandles] = useState<Candle[]>([]);
  const [candlesLoading, setCandlesLoading] = useState(true);
  const [funding, setFunding] = useState<string | null>(null);
  const [connStatus, setConnStatus] = useState<ConnStatus>('connecting');
  const [now, setNow] = useState(() => Date.now());
  const [limitOrders, setLimitOrders] = useState<Record<string, LimitOrder[]>>({});
  const limitOrdersRef = useRef<Record<string, LimitOrder[]>>({});

  const pendingTicksRef = useRef<Record<string, MarketTick>>({});
  const ticksDirtyRef = useRef(false);
  const lastArrivalRef = useRef<Record<string, number>>({});
  const lastGapRef = useRef<Record<string, number>>({});
  const historyRef = useRef<Record<string, number[]>>({});

  function setSelectedBoth(sym: string) {
    selectedRef.current = sym;
    setSelected(sym);
  }

  function applyDuel(next: Duel) {
    duelRef.current = next;
    setDuelState(next);
    saveDuel(next);
  }

  function applyDuelLocal(next: Duel) {
    // Incoming sync from another tab — update state without re-saving.
    duelRef.current = next;
    setDuelState(next);
  }

  // Cross-tab duel sync.
  useEffect(() => {
    return subscribeDuel((incoming) => {
      if (incoming.code === code) applyDuelLocal(incoming);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [code]);

  // Load markets (only the popular symbols that actually exist).
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [all, available] = await Promise.all([fetchMarkets(), getAvailablePopularSymbols()]);
        if (cancelled) return;
        const wanted = available.length > 0 ? available : [...POPULAR_SYMBOLS];
        const have = new Set(wanted);
        const list = all.filter((m) => have.has(m.symbol));
        const ordered = wanted
          .map((s) => list.find((m) => m.symbol === s))
          .filter((m): m is MarketInfo => Boolean(m));
        setMarkets(ordered);
        setSymbols(ordered.map((m) => m.symbol));
        if (ordered.length > 0) setSelectedBoth(ordered[0].symbol);
      } catch {
        if (!cancelled) setMarkets([]);
      } finally {
        if (!cancelled) setMarketsLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Subscribe to live ticks for every symbol; flush into state ~4x/sec.
  useEffect(() => {
    if (symbols.length === 0) return;
    const unsubs = symbols.map((sym) =>
      subscribeMarket(sym, (tick) => {
        const nowMs = Date.now();
        const prev = lastArrivalRef.current[sym] ?? 0;
        if (prev > 0) lastGapRef.current[sym] = nowMs - prev;
        lastArrivalRef.current[sym] = nowMs;
        pendingTicksRef.current = { ...pendingTicksRef.current, [sym]: tick };
        ticksDirtyRef.current = true;
      }),
    );
    const flush = setInterval(() => {
      if (!ticksDirtyRef.current) return;
      ticksDirtyRef.current = false;
      const snap = pendingTicksRef.current;
      ticksRef.current = snap;
      setTicks(snap);
      // Price history for the bot (all symbols, capped).
      for (const [sym, tick] of Object.entries(snap)) {
        const hist = historyRef.current[sym] ?? [];
        hist.push(tick.price);
        if (hist.length > 100) hist.splice(0, hist.length - 100);
        historyRef.current[sym] = hist;
      }
      // Connection status from the selected symbol's tick cadence.
      const sel = selectedRef.current;
      const last = lastArrivalRef.current[sel] ?? 0;
      const gap = lastGapRef.current[sel] ?? 0;
      const age = Date.now() - last;
      let status: ConnStatus;
      if (last === 0) status = 'connecting';
      else if (age > 10_000) status = 'reconnecting';
      else if (gap >= 3_500) status = 'polling';
      else status = 'live';
      setConnStatus((prev) => (prev === status ? prev : status));
    }, 300);
    return () => {
      clearInterval(flush);
      unsubs.forEach((u) => u());
    };
  }, [symbols]);

  // Day change per symbol (from 24 x 1h candles), fetched once.
  useEffect(() => {
    if (symbols.length === 0) return;
    let cancelled = false;
    (async () => {
      const out: Record<string, number> = {};
      await Promise.all(
        symbols.map(async (sym) => {
          try {
            const cs = await fetchCandles(sym, '1h', 24);
            if (cs.length >= 2 && cs[0].open > 0) {
              out[sym] = (cs[cs.length - 1].close - cs[0].open) / cs[0].open;
            }
          } catch {
            // Leave this symbol without a change figure.
          }
        }),
      );
      if (!cancelled) setChanges(out);
    })();
    return () => {
      cancelled = true;
    };
  }, [symbols]);

  // Candles for the selected symbol (+ refresh every 60s).
  useEffect(() => {
    let cancelled = false;
    setCandlesLoading(true);
    const load = async () => {
      try {
        const cs = await fetchCandles(selected, '1h', 60);
        if (!cancelled) {
          setCandles(cs);
          // Seed the bot's price history with candle closes so the bot can
          // act on its first 5–20s tick even when ticks arrive slowly
          // (REST polling fallback). Live ticks keep appending after this.
          if (cs.length >= 20) {
            historyRef.current[selected] = cs.map((c) => c.close).slice(-100);
          }
        }
      } catch {
        if (!cancelled) setCandles([]);
      } finally {
        if (!cancelled) setCandlesLoading(false);
      }
    };
    void load();
    const timer = setInterval(() => void load(), 60_000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [selected]);

  // Funding rate for the selected symbol (+ refresh every 60s).
  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const rates = await fetchFundingRates(selected);
        if (!cancelled && rates.length > 0) {
          setFunding(rates[rates.length - 1].fundingRatePercentage);
        }
      } catch {
        // Keep the previous value (or null).
      }
    };
    void load();
    const timer = setInterval(() => void load(), 60_000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [selected]);

  // 1-second clock for the duel timer.
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  // Settle the duel when the timer expires.
  useEffect(() => {
    const d = duelRef.current;
    if (d.status === 'live' && d.endsAt > 0 && now >= d.endsAt) {
      applyDuel(settleDuel(d, now));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [now]);

  // Per-tick processing: limit-order fills + liquidation checks.
  useEffect(() => {
    const d = duelRef.current;
    if (d.status !== 'live' || Object.keys(ticks).length === 0) return;
    const prices: Record<string, number> = {};
    for (const [sym, tick] of Object.entries(ticks)) {
      if (tick.price > 0) prices[sym] = tick.price;
    }
    if (Object.keys(prices).length === 0) return;

    let next = d;
    let changed = false;

    // Limit orders (only the human player has any).
    const ordersByPlayer = limitOrdersRef.current;
    for (const player of d.players) {
      const pending = ordersByPlayer[player.id];
      if (!pending || pending.length === 0) continue;
      const res = processLimitOrders(player.account, pending, prices);
      if (res.filled.length > 0) {
        changed = true;
        const remaining = res.remaining;
        limitOrdersRef.current = { ...ordersByPlayer, [player.id]: remaining };
        setLimitOrders(limitOrdersRef.current);
        next = {
          ...next,
          players: next.players.map((p) =>
            p.id === player.id ? { ...p, account: res.account } : p,
          ),
        };
      }
    }

    // Liquidation — markToMarket alone never liquidates, so this call matters.
    for (const player of next.players) {
      const checked = checkLiquidation(player.account, prices);
      if (
        checked.positions.length !== player.account.positions.length ||
        checked.liquidated !== player.account.liquidated ||
        checked.balance !== player.account.balance
      ) {
        changed = true;
        next = {
          ...next,
          players: next.players.map((p) =>
            p.id === player.id ? { ...p, account: checked } : p,
          ),
        };
      }
    }

    if (changed) applyDuel(next);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ticks]);

  // Bot loop: every bot player acts every 5–20s through the same engine.
  useEffect(() => {
    if (duel.status !== 'live') return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const runBotActions = () => {
      const d = duelRef.current;
      if (d.status !== 'live') return;
      const ticksNow = ticksRef.current;
      const prices: Record<string, number> = {};
      for (const [sym, tick] of Object.entries(ticksNow)) {
        if (tick.price > 0) prices[sym] = tick.price;
      }
      if (Object.keys(prices).length === 0) return;
      const sym = selectedRef.current;
      const hist = historyRef.current[sym] ?? [];

      let next = d;
      let changed = false;
      for (const player of d.players) {
        if (!player.isBot) continue;
        let acct = player.account;
        // Take profit / cut loss on open positions.
        for (const pos of [...acct.positions]) {
          const price = prices[pos.symbol];
          if (!price) continue;
          if (botShouldClose(acct, pos.symbol, price)) {
            const t = ticksNow[pos.symbol];
            const fill =
              pos.side === 'long' ? t?.bids[0]?.[0] : t?.asks[0]?.[0];
            acct = closePosition(acct, pos.symbol, fill ?? price);
            changed = true;
          }
        }
        // Mean-reversion decision on the selected symbol.
        const decision = botDecide(hist, acct, sym);
        if (decision) {
          const t = ticksNow[sym];
          const fill =
            decision.side === 'long' ? t?.asks[0]?.[0] : t?.bids[0]?.[0];
          const price = fill ?? prices[sym];
          if (price) {
            try {
              acct = openPosition(
                acct,
                sym,
                decision.side,
                decision.sizeUsd,
                price,
                BOT_LEVERAGE,
              );
              changed = true;
            } catch {
              // Insufficient margin etc. — bot sits this one out.
            }
          }
        }
        if (acct !== player.account) {
          next = {
            ...next,
            players: next.players.map((p) =>
              p.id === player.id ? { ...p, account: acct } : p,
            ),
          };
        }
      }
      if (changed) applyDuel(next);
    };

    const loop = () => {
      timer = setTimeout(() => {
        if (cancelled) return;
        runBotActions();
        loop();
      }, nextBotDelayMs());
    };
    loop();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [duel.status]);

  // --- Derived values -------------------------------------------------------

  const prices = useMemo(() => {
    const out: Record<string, number> = {};
    for (const [sym, tick] of Object.entries(ticks)) {
      if (tick.price > 0) out[sym] = tick.price;
    }
    return out;
  }, [ticks]);

  const me = meId ? duel.players.find((p) => p.id === meId) ?? null : null;
  const selectedTick = ticks[selected] ?? null;
  const selectedMarket = markets.find((m) => m.symbol === selected);
  const rows = getLeaderboard(duel, prices);
  const remainingMs = duel.status === 'live' ? Math.max(0, duel.endsAt - now) : 0;
  const totalMs = DUEL_DURATION_MS;
  const timeFrac = totalMs > 0 ? remainingMs / totalMs : 0;
  const isDemo = mode === 'demo';
  const isOver = duel.status === 'done';

  // Live-update the last candle with the current price.
  const liveCandles = useMemo(() => {
    if (candles.length === 0 || !selectedTick || selectedTick.price <= 0) return candles;
    const last = candles[candles.length - 1];
    const updated: Candle = {
      ...last,
      close: selectedTick.price,
      high: Math.max(last.high, selectedTick.price),
      low: Math.min(last.low, selectedTick.price),
    };
    return [...candles.slice(0, -1), updated];
  }, [candles, selectedTick]);

  // --- Actions --------------------------------------------------------------

  function handleOrderSubmit(order: OrderSubmit): string | null {
    const d = duelRef.current;
    if (!me) return 'You are spectating this duel.';
    const t = ticksRef.current[selected];
    if (order.type === 'limit') {
      try {
        const lo = createLimitOrder(
          selected,
          order.side,
          order.sizeUsd,
          order.limitPrice ?? 0,
          order.leverage,
        );
        const next = {
          ...limitOrdersRef.current,
          [me.id]: [...(limitOrdersRef.current[me.id] ?? []), lo],
        };
        limitOrdersRef.current = next;
        setLimitOrders(next);
        return null;
      } catch (err) {
        return err instanceof Error ? err.message : 'Could not place the limit order.';
      }
    }
    const fill = order.side === 'long' ? t?.asks[0]?.[0] : t?.bids[0]?.[0];
    const price = fill ?? t?.price;
    if (!price) return 'No live price yet — wait for the order book to load.';
    try {
      const acct = openPosition(
        me.account,
        selected,
        order.side,
        order.sizeUsd,
        price,
        order.leverage,
      );
      applyDuel({
        ...d,
        players: d.players.map((p) => (p.id === me.id ? { ...p, account: acct } : p)),
      });
      return null;
    } catch (err) {
      return err instanceof Error ? err.message : 'Order failed.';
    }
  }

  function handleClose(playerId: string, symbol: string) {
    const d = duelRef.current;
    const player = d.players.find((p) => p.id === playerId);
    if (!player) return;
    const pos = player.account.positions.find((p) => p.symbol === symbol);
    if (!pos) return;
    const t = ticksRef.current[symbol];
    const fill = pos.side === 'long' ? t?.bids[0]?.[0] : t?.asks[0]?.[0];
    const price = fill ?? t?.price;
    if (!price) return;
    const acct = closePosition(player.account, symbol, price);
    applyDuel({
      ...d,
      players: d.players.map((p) => (p.id === playerId ? { ...p, account: acct } : p)),
    });
  }

  function handleCancelLimit(id: string) {
    if (!me) return;
    const next = {
      ...limitOrdersRef.current,
      [me.id]: (limitOrdersRef.current[me.id] ?? []).filter((o) => o.id !== id),
    };
    limitOrdersRef.current = next;
    setLimitOrders(next);
  }

  function handleAddBot() {
    const d = duelRef.current;
    if (d.status !== 'lobby') return;
    applyDuel({
      ...d,
      status: 'live',
      endsAt: Date.now() + DUEL_DURATION_MS,
      players: [...d.players, createBotPlayer()],
    });
  }

  function handleCancelDuel() {
    removeDuel(code);
    onExit();
  }

  const connLabel: Record<ConnStatus, string> = {
    connecting: 'Connecting…',
    live: 'Live',
    polling: 'Polling fallback',
    reconnecting: 'Reconnecting…',
  };

  // --- Render: waiting lobby --------------------------------------------------

  if (duel.status === 'lobby') {
    return (
      <div className="duel-wrap">
        <div className="duel-topbar">
          <span className="brand">
            Paper Duel <span>/ waiting room</span>
          </span>
          <span className="header-spacer" />
          <span className={`conn-badge ${connStatus}`}>{connLabel[connStatus]}</span>
          <button type="button" className="btn btn-sm" onClick={onExit}>
            Leave
          </button>
        </div>
        <div style={{ maxWidth: 560, margin: '48px auto', width: '100%' }}>
          <div className="panel">
            <div className="panel-body" style={{ textAlign: 'center' }}>
              <h2 style={{ margin: '0 0 4px' }}>Duel room created</h2>
              <p className="muted small" style={{ margin: '0 0 8px' }}>
                Share this code — your opponent joins from another tab or
                device with the same code.
              </p>
              <div className="code-big">{duel.code}</div>
              <p className="muted small">
                Waiting for an opponent… the 15-minute timer starts when they
                join.
              </p>
              <div
                style={{
                  display: 'flex',
                  gap: 10,
                  justifyContent: 'center',
                  marginTop: 18,
                  flexWrap: 'wrap',
                }}
              >
                <button
                  type="button"
                  className="btn"
                  onClick={() => void navigator.clipboard?.writeText(duel.code)}
                >
                  Copy code
                </button>
                <button type="button" className="btn btn-primary" onClick={handleAddBot}>
                  Play vs Bot instead
                </button>
                <button type="button" className="btn btn-ghost" onClick={handleCancelDuel}>
                  Cancel duel
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  }

  // --- Render: results ----------------------------------------------------------

  if (isOver) {
    return (
      <div className="duel-wrap">
        <ResultScreen
          rows={rows}
          mode={mode}
          onPlayAgain={onExit}
          onRematchBot={onRematchBot}
        />
      </div>
    );
  }

  // --- Render: live terminal ------------------------------------------------------

  const chg = changes[selected];
  return (
    <div className="duel-wrap">
      <div className="duel-topbar">
        <span className="room-code">ROOM {duel.code}</span>
        {isDemo && (
          <span className="info-box" style={{ padding: '4px 10px' }}>
            Sample duel — spectating two bots. Jump in from the lobby to trade
            yourself.
          </span>
        )}
        {mode === 'practice' && (
          <span className="muted small">Practice — solo vs Bot, no stakes</span>
        )}
        <span className="header-spacer" />
        <span className={`timer ${remainingMs < 60_000 ? 'low' : ''}`}>
          {fmtClock(remainingMs)}
        </span>
        <div className={`timer-bar ${remainingMs < 60_000 ? 'low' : ''}`}>
          <div style={{ width: `${Math.round(timeFrac * 100)}%` }} />
        </div>
        <span className={`conn-badge ${connStatus}`}>
          <span className="dot" />
          {connLabel[connStatus]}
        </span>
        <button type="button" className="btn btn-sm" onClick={onExit}>
          Exit duel
        </button>
      </div>

      <div className="duel-grid">
        {/* Left: markets */}
        <div className="panel">
          <div className="panel-head">
            <span>Markets</span>
            <span className="tiny" style={{ textTransform: 'none', letterSpacing: 0 }}>
              Phoenix · live
            </span>
          </div>
          <MarketList
            markets={markets}
            ticks={ticks}
            changes={changes}
            selected={selected}
            onSelect={setSelectedBoth}
            loading={marketsLoading}
          />
        </div>

        {/* Center: chart + order book + ticket */}
        <div className="duel-center">
          <div className="panel">
            <div className="chart-head">
              <span className="sym">{selected}-PERP</span>
              <span className="big-price">
                {selectedTick && selectedTick.price > 0
                  ? `$${fmtPrice(selectedTick.price)}`
                  : '—'}
              </span>
              {chg !== undefined && (
                <span className={`num ${chg >= 0 ? 'up' : 'down'}`}>{fmtPct(chg)}</span>
              )}
              <span className="muted small" style={{ marginLeft: 'auto' }}>
                1h candles · live mark
              </span>
            </div>
            <div style={{ padding: '6px 8px 10px' }}>
              <CandleChart
                candles={liveCandles}
                livePrice={selectedTick?.price ?? null}
                loading={candlesLoading}
                symbol={selected}
              />
            </div>
          </div>

          <div className="center-split">
            <div className="panel">
              <div className="panel-head">
                <span>Order book — {selected}</span>
                <span className="tiny" style={{ textTransform: 'none', letterSpacing: 0 }}>
                  top 8
                </span>
              </div>
              <OrderBook tick={selectedTick} symbol={selected} />
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  padding: '10px 14px',
                  borderTop: '1px solid var(--border-soft)',
                  fontSize: 12.5,
                }}
              >
                <span className="muted">
                  Funding (latest):{' '}
                  <span className="num" style={{ color: 'var(--text)' }}>
                    {funding !== null
                      ? fmtPct(Number(funding), 4)
                      : '—'}
                  </span>
                </span>
                <span className="muted">
                  Max lev: {Math.min(5, selectedMarket?.maxLeverage ?? 5)}x (duel cap)
                </span>
              </div>
            </div>

            {me && !isDemo ? (
              <OrderTicket
                symbol={selected}
                tick={selectedTick}
                maxLeverage={selectedMarket?.maxLeverage ?? 5}
                freeBalance={freeBalance(me.account, prices)}
                pendingLimits={me ? limitOrders[me.id] ?? [] : []}
                disabled={duel.status !== 'live'}
                onSubmit={handleOrderSubmit}
                onCancelLimit={handleCancelLimit}
              />
            ) : (
              <div className="panel">
                <div className="panel-head">
                  <span>Order ticket</span>
                </div>
                <div className="panel-body">
                  <p className="muted" style={{ marginTop: 0 }}>
                    You are spectating this sample duel — both sides are bots
                    trading live against the Phoenix order book.
                  </p>
                  <button type="button" className="btn btn-primary btn-block" onClick={onExit}>
                    Back to lobby — start your own duel
                  </button>
                  <p className="tiny muted" style={{ marginBottom: 0 }}>
                    Paper trading — no real funds, no on-chain transactions.
                  </p>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Right: leaderboard + positions */}
        <div className="duel-right">
          <div className="panel">
            <div className="panel-head">
              <span>Leaderboard</span>
              <span className="tiny" style={{ textTransform: 'none', letterSpacing: 0 }}>
                live · by equity
              </span>
            </div>
            <Leaderboard rows={rows} youName={me ? me.name : null} />
          </div>
          <PositionsPanel
            players={duel.players.map((p) => ({
              id: p.id,
              name: p.name,
              account: p.account,
              isBot: p.isBot,
              isYou: p.id === meId,
            }))}
            prices={prices}
            onClose={handleClose}
            closablePlayerId={meId}
          />
        </div>
      </div>
    </div>
  );
}
