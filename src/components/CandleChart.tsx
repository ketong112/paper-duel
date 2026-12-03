import type { Candle } from '../lib/phoenix.ts';
import { fmtPrice } from './format.ts';

interface Props {
  candles: Candle[];
  livePrice: number | null;
  loading: boolean;
  symbol: string;
}

const W = 720;
const H = 240;
const PAD_L = 8;
const PAD_R = 62;
const PAD_T = 10;
const PAD_B = 18;

/** Custom SVG candlestick chart (no chart library). */
export default function CandleChart({ candles, livePrice, loading, symbol }: Props) {
  if (loading) {
    return (
      <div className="empty-state">
        <span className="spinner" /> Loading chart…
      </div>
    );
  }
  if (candles.length < 2) {
    return (
      <div className="empty-state">
        No candle data for {symbol} yet — the chart will appear once Phoenix
        returns candles.
      </div>
    );
  }

  const shown = candles.slice(-60);
  let min = Infinity;
  let max = -Infinity;
  for (const c of shown) {
    if (c.low < min) min = c.low;
    if (c.high > max) max = c.high;
  }
  if (livePrice !== null) {
    if (livePrice < min) min = livePrice;
    if (livePrice > max) max = livePrice;
  }
  if (!Number.isFinite(min) || !Number.isFinite(max) || max <= min) {
    min = shown[0].low;
    max = shown[0].high;
    if (max <= min) max = min + 1;
  }
  const pad = (max - min) * 0.06 || 1;
  min -= pad;
  max += pad;

  const plotW = W - PAD_L - PAD_R;
  const plotH = H - PAD_T - PAD_B;
  const slot = plotW / shown.length;
  const bodyW = Math.max(2, Math.min(9, slot * 0.62));
  const y = (p: number) => PAD_T + ((max - p) / (max - min)) * plotH;
  const x = (i: number) => PAD_L + i * slot + slot / 2;

  const lastClose = livePrice ?? shown[shown.length - 1].close;
  const firstOpen = shown[0].open;
  const gridPrices = [0.25, 0.5, 0.75].map((f) => min + (max - min) * f);

  return (
    <svg
      className="chart-svg"
      viewBox={`0 0 ${W} ${H}`}
      role="img"
      aria-label={`Candlestick chart for ${symbol}`}
    >
      {[min, ...gridPrices, max].map((p) => (
        <g key={p}>
          <line
            x1={PAD_L}
            x2={W - PAD_R}
            y1={y(p)}
            y2={y(p)}
            stroke="#1a2436"
            strokeWidth="1"
          />
          <text
            x={W - PAD_R + 6}
            y={y(p) + 4}
            fill="#64748b"
            fontSize="11"
            fontFamily="ui-monospace, monospace"
          >
            {fmtPrice(p)}
          </text>
        </g>
      ))}
      {shown.map((c, i) => {
        const up = c.close >= c.open;
        const color = up ? '#22c55e' : '#f43f5e';
        const top = y(Math.max(c.open, c.close));
        const bottom = y(Math.min(c.open, c.close));
        return (
          <g key={c.time || i}>
            <line x1={x(i)} x2={x(i)} y1={y(c.high)} y2={y(c.low)} stroke={color} strokeWidth="1" />
            <rect
              x={x(i) - bodyW / 2}
              y={top}
              width={bodyW}
              height={Math.max(1, bottom - top)}
              fill={color}
            />
          </g>
        );
      })}
      {/* Live price line */}
      <line
        x1={PAD_L}
        x2={W - PAD_R}
        y1={y(lastClose)}
        y2={y(lastClose)}
        stroke={lastClose >= firstOpen ? '#22c55e' : '#f43f5e'}
        strokeWidth="1"
        strokeDasharray="4 3"
        opacity="0.7"
      />
      <text
        x={W - PAD_R + 6}
        y={y(lastClose) + 4}
        fill={lastClose >= firstOpen ? '#22c55e' : '#f43f5e'}
        fontSize="11"
        fontWeight="700"
        fontFamily="ui-monospace, monospace"
      >
        {fmtPrice(lastClose)}
      </text>
    </svg>
  );
}
