// Hand-built SVG charts for the v4 page (no chart library): donut, half gauge,
// progress ring, mini bars, a sparkline and a value-over-time line chart. Each draws in once on load (CSS transitions,
// which reduced motion turns off) and follows its value after that.
import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { linePath, niceTicks } from './portfolio/model.ts';

/** False on the first frame, then true, so a transition can run from "empty". */
export function useMounted(): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => {
    const f = requestAnimationFrame(() => setOn(true));
    return () => cancelAnimationFrame(f);
  }, []);
  return on;
}

export type Segment = { key: string; label: string; value: number; color: string; title?: string };

/** A donut with an optional centre. Segments draw in clockwise from the top. */
export function Donut({ segments, size = 148, thickness = 18, center, label }: { segments: Segment[]; size?: number; thickness?: number; center?: ReactNode; label: string }) {
  const mounted = useMounted();
  const r = (size - thickness) / 2;
  const c = 2 * Math.PI * r;
  const total = segments.reduce((n, s) => n + s.value, 0);
  const gap = segments.filter((s) => s.value > 0).length > 1 ? 2 : 0;
  let offset = 0;
  return (
    <div className="relative shrink-0" style={{ width: size, height: size }}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} role="img" aria-label={label} className="-rotate-90">
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--color-track)" strokeWidth={thickness} />
        {total > 0 &&
          segments.map((s) => {
            const len = (s.value / total) * c;
            const shown = Math.max(0, len - gap);
            const el = (
              <circle
                key={s.key}
                cx={size / 2}
                cy={size / 2}
                r={r}
                fill="none"
                stroke={s.color}
                strokeWidth={thickness}
                strokeDasharray={mounted ? `${shown} ${c - shown}` : `0 ${c}`}
                strokeDashoffset={-offset}
                style={{ transition: 'stroke-dasharray 0.9s cubic-bezier(0.3,0.7,0.2,1), stroke-dashoffset 0.9s' }}
              >
                <title>{s.title ?? `${s.label}: ${s.value}`}</title>
              </circle>
            );
            offset += len;
            return el;
          })}
      </svg>
      {center && <div className="absolute inset-0 flex flex-col items-center justify-center text-center">{center}</div>}
    </div>
  );
}

/**
 * A half-circle gauge from 0 to 100 with an accent-to-teal arc and a dark
 * needle that sweeps to the value (and to any new value later).
 */
export function HalfGauge({ pct, width = 200, label, children }: { pct: number; width?: number; label: string; children?: ReactNode }) {
  const mounted = useMounted();
  const id = useId().replace(/:/g, '');
  const stroke = Math.round(width * 0.09);
  const r = width / 2 - stroke / 2 - 2;
  const cx = width / 2;
  const cy = width / 2;
  const h = width / 2 + 8;
  const v = Math.max(0, Math.min(100, pct));
  const shown = mounted ? v : 0;
  const arc = `M ${cx - r} ${cy} A ${r} ${r} 0 0 1 ${cx + r} ${cy}`;
  return (
    <div className="relative" style={{ width, height: h }}>
      <svg width={width} height={h} viewBox={`0 0 ${width} ${h}`} role="img" aria-label={label}>
        <defs>
          <linearGradient id={`g${id}`} x1="0" x2="1" y1="0" y2="0">
            <stop offset="0" stopColor="var(--color-accent)" />
            <stop offset="1" stopColor="var(--color-accent-2)" />
          </linearGradient>
        </defs>
        <path d={arc} fill="none" stroke="var(--color-track)" strokeWidth={stroke} strokeLinecap="round" />
        <path
          d={arc}
          fill="none"
          stroke={`url(#g${id})`}
          strokeWidth={stroke}
          strokeLinecap="round"
          pathLength={100}
          strokeDasharray={`${shown} 100`}
          style={{ transition: 'stroke-dasharray 1.1s cubic-bezier(0.3,0.7,0.2,1)', opacity: v === 0 ? 0 : 1 }}
        />
        <g style={{ transform: `rotate(${-90 + shown * 1.8}deg)`, transformOrigin: `${cx}px ${cy}px`, transition: 'transform 1.2s cubic-bezier(0.34,1.4,0.5,1)' }}>
          <line x1={cx} y1={cy} x2={cx} y2={cy - r + stroke * 0.9} stroke="var(--color-ink)" strokeWidth={3} strokeLinecap="round" />
        </g>
        <circle cx={cx} cy={cy} r={6} fill="var(--color-ink)" />
        <circle cx={cx} cy={cy} r={2.5} fill="var(--color-card)" />
      </svg>
      {children}
    </div>
  );
}

/** A small progress ring (0–100). */
export function Ring({ pct, size = 44, thickness = 6, color = 'var(--color-accent)', label }: { pct: number; size?: number; thickness?: number; color?: string; label: string }) {
  const mounted = useMounted();
  const r = (size - thickness) / 2;
  const c = 2 * Math.PI * r;
  const len = (Math.max(0, Math.min(100, pct)) / 100) * c;
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} role="img" aria-label={label} className="-rotate-90 shrink-0">
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--color-track)" strokeWidth={thickness} />
      <circle
        cx={size / 2}
        cy={size / 2}
        r={r}
        fill="none"
        stroke={color}
        strokeWidth={thickness}
        strokeLinecap="round"
        strokeDasharray={`${mounted ? len : 0} ${c}`}
        style={{ transition: 'stroke-dasharray 1.1s cubic-bezier(0.3,0.7,0.2,1)', opacity: pct <= 0 ? 0 : 1 }}
      />
    </svg>
  );
}

/** Small vertical bars, one per value, each in its own colour. */
export function MiniBars({ bars, height = 40, label }: { bars: { key: string; value: number; color: string; title: string }[]; height?: number; label: string }) {
  const mounted = useMounted();
  const max = Math.max(1, ...bars.map((b) => b.value));
  const w = 7;
  const gap = 4;
  const width = Math.max(w, bars.length * (w + gap) - gap);
  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} role="img" aria-label={label} className="shrink-0">
      {bars.length === 0 && <rect x={0} y={height - 3} width={w} height={3} rx={1.5} fill="var(--color-track)" />}
      {bars.map((b, i) => {
        const h = Math.max(3, (b.value / max) * height);
        return (
          <rect
            key={b.key}
            x={i * (w + gap)}
            width={w}
            rx={2}
            y={mounted ? height - h : height - 3}
            height={mounted ? h : 3}
            fill={b.value ? b.color : 'var(--color-track)'}
            style={{ transition: `y 0.8s ${i * 0.06}s cubic-bezier(0.3,0.7,0.2,1), height 0.8s ${i * 0.06}s cubic-bezier(0.3,0.7,0.2,1)` }}
          >
            <title>{b.title}</title>
          </rect>
        );
      })}
    </svg>
  );
}

/** A colour swatch for legends; a small square so it isn't confused with a status dot. */
export const Swatch = ({ color, hollow }: { color: string; hollow?: boolean }) => (
  <span aria-hidden className="inline-block size-2.5 shrink-0 rounded-[3px]" style={hollow ? { border: `1.5px dashed ${color}` } : { background: color }} />
);

/** A small line with no axes, for a card. The label says what it shows. */
export function Sparkline({ values, width = 120, height = 36, color = 'var(--color-accent)', label }: { values: number[]; width?: number; height?: number; color?: string; label: string }) {
  const mounted = useMounted();
  const d = linePath(values, width, height, 3);
  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} role="img" aria-label={label} className="shrink-0 overflow-visible">
      {values.length < 2 ? (
        <line x1={0} x2={width} y1={height / 2} y2={height / 2} stroke="var(--color-track)" strokeWidth={2} strokeLinecap="round" />
      ) : (
        <path d={d} fill="none" stroke={color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" pathLength={1} strokeDasharray={1} strokeDashoffset={mounted ? 0 : 1} style={{ transition: 'stroke-dashoffset 1s cubic-bezier(0.3,0.7,0.2,1)' }} />
      )}
    </svg>
  );
}

/** The width of an element, following resizes. */
function useWidth<T extends HTMLElement>(fallback: number): [React.RefObject<T | null>, number] {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(fallback);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setWidth(Math.max(200, Math.floor(e.contentRect.width))));
    setWidth(Math.max(200, Math.floor(el.getBoundingClientRect().width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, width];
}

/** faded: drawn as a lighter dashed line from the previous point (an estimate). marker: a small dot for money in or out that day. */
export type LinePoint = { key: string; y: number; xLabel: string; ariaLabel: string; faded?: boolean; marker?: 'in' | 'out'; markerHollow?: boolean; markerTitle?: string };

/**
 * A line chart with a y axis, a few x labels, a hover crosshair and points you
 * can reach with Tab and move between with the arrow keys (Home/End for the
 * ends). `onActive` reports the point under the pointer or focus (null when
 * none), so the caller can show its own readout.
 */
export function LineChart({ points, formatY, label, onActive, height = 240 }: { points: LinePoint[]; formatY: (v: number) => string; label: string; onActive?: (i: number | null) => void; height?: number }) {
  const mounted = useMounted();
  const id = useId().replace(/:/g, '');
  const [wrap, width] = useWidth<HTMLDivElement>(640);
  const [active, setActive] = useState<number | null>(null);
  const [focus, setFocus] = useState(points.length - 1);
  const refs = useRef<(SVGCircleElement | null)[]>([]);
  useEffect(() => setFocus(points.length - 1), [points.length]);
  const pick = (i: number | null) => {
    setActive(i);
    onActive?.(i);
  };

  const m = { top: 10, right: 10, bottom: 24, left: 56 };
  const w = width - m.left - m.right;
  const h = height - m.top - m.bottom;
  const ys = points.map((p) => p.y);
  const lo = Math.min(...ys);
  const hi = Math.max(...ys);
  const ticks = niceTicks(lo, hi, 4);
  const min = Math.min(lo, ticks[0] ?? lo);
  const max = Math.max(hi, ticks.at(-1) ?? hi);
  const span = max - min || 1;
  const x = (i: number) => m.left + (points.length === 1 ? w / 2 : (i / (points.length - 1)) * w);
  const y = (v: number) => m.top + (max === min ? h / 2 : (1 - (v - min) / span) * h);
  const d = points.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)} ${y(p.y).toFixed(1)}`).join(' ');
  // The line in two styles: a segment is faded when it starts at a faded point.
  const part = (faded: boolean) =>
    points
      .map((p, i) => {
        if (i === 0 || !!points[i - 1].faded !== faded) return '';
        const startNew = i === 1 || !!points[i - 2].faded !== faded;
        return `${startNew ? `M${x(i - 1).toFixed(1)} ${y(points[i - 1].y).toFixed(1)} ` : ''}L${x(i).toFixed(1)} ${y(p.y).toFixed(1)}`;
      })
      .join(' ');
  const solid = part(false);
  const faded = part(true);
  const area = points.length > 1 ? `${d} L${x(points.length - 1).toFixed(1)} ${m.top + h} L${m.left} ${m.top + h} Z` : '';
  // A few date labels, evenly spaced, always ending on the last point.
  const labelEvery = Math.max(1, Math.ceil(points.length / Math.max(2, Math.floor(w / 90))));
  const xLabels: number[] = [];
  for (let i = 0; i < points.length; i += labelEvery) xLabels.push(i);
  if (points.length && xLabels.at(-1) !== points.length - 1) {
    if (points.length - 1 - xLabels.at(-1)! < labelEvery / 2 && xLabels.length > 1) xLabels.pop();
    xLabels.push(points.length - 1);
  }

  const nearest = (clientX: number, svg: SVGSVGElement) => {
    const r = svg.getBoundingClientRect();
    const px = ((clientX - r.left) / r.width) * width;
    if (points.length < 2) return 0;
    return Math.max(0, Math.min(points.length - 1, Math.round(((px - m.left) / w) * (points.length - 1))));
  };
  const onKey = (e: KeyboardEvent, i: number) => {
    const next = e.key === 'ArrowRight' || e.key === 'ArrowUp' ? i + 1 : e.key === 'ArrowLeft' || e.key === 'ArrowDown' ? i - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? points.length - 1 : null;
    if (next === null) return;
    e.preventDefault();
    const n = Math.max(0, Math.min(points.length - 1, next));
    setFocus(n);
    refs.current[n]?.focus();
  };

  return (
    <div ref={wrap} className="w-full min-w-0">
      <svg
        width="100%"
        height={height}
        viewBox={`0 0 ${width} ${height}`}
        role="group"
        aria-label={label}
        className="block touch-none select-none"
        onPointerMove={(e) => pick(nearest(e.clientX, e.currentTarget))}
        onPointerLeave={() => pick(null)}
      >
        <defs>
          <linearGradient id={`a${id}`} x1="0" x2="0" y1="0" y2="1">
            <stop offset="0" stopColor="var(--color-accent)" stopOpacity="0.18" />
            <stop offset="1" stopColor="var(--color-accent)" stopOpacity="0" />
          </linearGradient>
        </defs>
        {ticks.map((t) => (
          <g key={t} aria-hidden>
            <line x1={m.left} x2={m.left + w} y1={y(t)} y2={y(t)} stroke="var(--color-line)" strokeDasharray="2 4" />
            <text x={m.left - 8} y={y(t)} dy="0.32em" textAnchor="end" className="fill-muted text-[11px] tnum">
              {formatY(t)}
            </text>
          </g>
        ))}
        {xLabels.map((i) => (
          <text key={points[i].key} aria-hidden x={x(i)} y={height - 6} textAnchor={i === 0 ? 'start' : i === points.length - 1 ? 'end' : 'middle'} className="fill-muted text-[11px]">
            {points[i].xLabel}
          </text>
        ))}
        {area && <path d={area} fill={`url(#a${id})`} style={{ opacity: mounted ? 1 : 0, transition: 'opacity 0.8s 0.3s' }} aria-hidden />}
        {faded && <path d={faded} fill="none" stroke="var(--color-accent)" strokeOpacity={0.45} strokeWidth={2} strokeDasharray="4 3" strokeLinejoin="round" style={{ opacity: mounted ? 1 : 0, transition: 'opacity 0.8s' }} aria-hidden />}
        {solid && <path d={solid} fill="none" stroke="var(--color-accent)" strokeWidth={2.25} strokeLinejoin="round" strokeLinecap="round" style={{ opacity: mounted ? 1 : 0, transition: 'opacity 0.8s' }} aria-hidden />}
        {points.map((p, i) =>
          p.marker ? (
            <circle
              key={`m${p.key}`}
              cx={x(i)}
              cy={y(p.y)}
              r={3.5}
              fill={p.markerHollow ? 'var(--color-card)' : p.marker === 'in' ? 'var(--color-live)' : 'var(--color-chart-chats)'}
              stroke={p.markerHollow ? (p.marker === 'in' ? 'var(--color-live)' : 'var(--color-chart-chats)') : 'var(--color-card)'}
              strokeWidth={1.5}
              aria-hidden
            >
              {p.markerTitle && <title>{p.markerTitle}</title>}
            </circle>
          ) : null,
        )}
        {active !== null && points[active] && (
          <g aria-hidden>
            <line x1={x(active)} x2={x(active)} y1={m.top} y2={m.top + h} stroke="var(--color-muted)" strokeWidth={1} strokeDasharray="3 3" />
            <circle cx={x(active)} cy={y(points[active].y)} r={4.5} fill="var(--color-card)" stroke="var(--color-accent)" strokeWidth={2.5} />
          </g>
        )}
        {points.map((p, i) => (
          <circle
            key={p.key}
            ref={(el) => {
              refs.current[i] = el;
            }}
            cx={x(i)}
            cy={y(p.y)}
            r={6}
            fill="transparent"
            tabIndex={i === focus ? 0 : -1}
            role="img"
            aria-label={p.ariaLabel}
            className="outline-none [&:focus-visible]:stroke-accent"
            strokeWidth={2}
            onFocus={() => {
              setFocus(i);
              pick(i);
            }}
            onBlur={() => pick(null)}
            onKeyDown={(e) => onKey(e, i)}
          />
        ))}
      </svg>
    </div>
  );
}
