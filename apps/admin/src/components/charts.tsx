// One series over days as thin bars: one hue (validated on white), 4px rounded data ends on the baseline, a 2px
// gap between bars, a recessive grid, and a per-bar hover tooltip with a hit area the full height of the plot.
// A single series needs no legend: the card's title names it.
import { useState } from 'react';

export function BarSeries({ data, format, color = '#6CC205', height = 180 }: {
  data: { label: string; value: number; sub?: string }[]; format: (n: number) => string; color?: string; height?: number;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const W = 640;
  const H = height;
  const pad = { l: 44, r: 8, t: 8, b: 22 };
  const max = Math.max(1, ...data.map((d) => d.value));
  const nice = niceMax(max);
  const plotW = W - pad.l - pad.r;
  const plotH = H - pad.t - pad.b;
  const slot = plotW / Math.max(1, data.length);
  const bw = Math.max(2, Math.min(18, slot - 2));
  const y = (v: number) => pad.t + plotH - (v / nice) * plotH;
  const ticks = [0, nice / 2, nice];
  return (
    <div className="relative">
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label="Bar chart">
        {ticks.map((t) => (
          <g key={t}>
            <line x1={pad.l} x2={W - pad.r} y1={y(t)} y2={y(t)} stroke="#E5E4DE" strokeWidth={1} />
            <text x={pad.l - 6} y={y(t) + 3} textAnchor="end" fontSize={10} fill="#6B6E67">{short(t)}</text>
          </g>
        ))}
        {data.map((d, i) => {
          const x = pad.l + i * slot + (slot - bw) / 2;
          const h = Math.max(0, y(0) - y(d.value));
          const r = Math.min(4, bw / 2, h);
          return (
            <g key={i} onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)}>
              <rect x={pad.l + i * slot} y={pad.t} width={slot} height={plotH} fill="transparent" />
              {h > 0 && <path d={roundedTop(x, y(d.value), bw, h, r)} fill={color} opacity={hover === null || hover === i ? 1 : 0.45} />}
              {(i === 0 || i === data.length - 1 || i % Math.ceil(data.length / 6) === 0) && (
                <text x={x + bw / 2} y={H - 6} textAnchor="middle" fontSize={10} fill="#6B6E67">{d.label}</text>
              )}
            </g>
          );
        })}
      </svg>
      {hover !== null && data[hover] && (
        <div className="pointer-events-none absolute -translate-x-1/2 rounded-lg border border-line bg-white px-2.5 py-1.5 text-xs shadow-md"
          style={{ left: `${((pad.l + hover * slot + slot / 2) / W) * 100}%`, top: 0 }}>
          <div className="font-medium">{data[hover].label}</div>
          <div className="tabular-nums">{format(data[hover].value)}</div>
          {data[hover].sub && <div className="text-ink-mute">{data[hover].sub}</div>}
        </div>
      )}
    </div>
  );
}

const roundedTop = (x: number, top: number, w: number, h: number, r: number) =>
  `M${x},${top + h} L${x},${top + r} Q${x},${top} ${x + r},${top} L${x + w - r},${top} Q${x + w},${top} ${x + w},${top + r} L${x + w},${top + h} Z`;

function niceMax(v: number) {
  const p = 10 ** Math.floor(Math.log10(v));
  return [1, 2, 2.5, 5, 10].map((m) => m * p).find((n) => n >= v) ?? v;
}
const short = (n: number) => (n >= 100000 ? `${Math.round(n / 1000)}k` : n >= 1000 ? `${(n / 1000).toFixed(n % 1000 ? 1 : 0)}k` : String(Math.round(n)));
