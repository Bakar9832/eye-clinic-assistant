import { useLayoutEffect, useRef, useState } from 'react';
import { metricOf, metricValue, percent, promptName, runName, when } from './format';
import type { Run } from './types';

const H = 190;
/** The box beside a dot (w-52 is 13rem, which grows with the page's text size). */
const TIP_REM = 13;
const PAD = { left: 56, right: 16, top: 14, bottom: 26 };

/** The next round number up, so the axis ends on something readable. */
function niceMax(max: number): number {
  if (max <= 0) return 1;
  const step = 10 ** Math.floor(Math.log10(max));
  return [1, 2, 4, 5, 10].map((n) => n * step).find((n) => n >= max)!;
}

/**
 * One measure over the runs, oldest first. A line joins only runs of the same model and
 * prompt: joining different models would draw a trend that isn't one. Runs that didn't
 * measure it leave a gap and are counted below the chart.
 */
export function TrendChart({ runs, metricKey, title, selected }: { runs: Run[]; metricKey: string; title: string; selected?: string }) {
  const [active, setActive] = useState<string | null>(null);
  // Drawn at its real width, one unit per pixel, so the labels stay readable on a phone.
  const box = useRef<HTMLDivElement>(null);
  const [W, setW] = useState(560);
  useLayoutEffect(() => {
    if (!box.current || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(([entry]) => setW(Math.max(200, entry.contentRect.width)));
    observer.observe(box.current);
    return () => observer.disconnect();
  }, []);
  const points = runs.flatMap((run, i) => {
    const metric = metricOf(run, metricKey);
    return metric && metric.value !== null ? [{ run, metric, value: metric.value, i }] : [];
  });
  if (points.length === 0) return <Figure title={title}><p className="p-6 text-center text-sm text-ink-muted">Not measured in these runs.</p></Figure>;

  const unit = points[0].metric.unit;
  const max = unit === 'percent' ? 1 : unit === 'count' ? Math.max(4, niceMax(Math.max(...points.map((p) => p.value)))) : niceMax(Math.max(...points.map((p) => p.value)));
  const x = (i: number) => PAD.left + (runs.length === 1 ? 0.5 : i / (runs.length - 1)) * (W - PAD.left - PAD.right - 12) + 6;
  const y = (v: number) => H - PAD.bottom - (v / max) * (H - PAD.top - PAD.bottom);
  const nameOf = (run: Run) => `${run.model}|${run.promptVariant}`;
  const series = [...new Set(points.map((p) => nameOf(p.run)))].map((name) => points.filter((p) => nameOf(p.run) === name));
  const shown = points.find((p) => p.run.id === active);
  const missing = runs.length - points.length;
  const tip = () => {
    const width = TIP_REM * parseFloat(getComputedStyle(document.documentElement).fontSize || '16');
    const beside = x(shown!.i) > W / 2 ? x(shown!.i) - width - 14 : x(shown!.i) + 14;
    return Math.min(Math.max(0, beside), Math.max(0, W - width));
  };
  const tick = (v: number) => metricValue({ ...points[0].metric, value: v });

  return (
    <Figure title={title}>
      <div ref={box} className="relative">
        <svg viewBox={`0 0 ${W} ${H}`} className="block w-full" role="group" aria-label={`${title}, ${points.length} runs`}>
          {[0, max / 2, max].map((v) => (
            <g key={v}>
              <line x1={PAD.left} x2={W - PAD.right} y1={y(v)} y2={y(v)} className="stroke-line" />
              <text x={PAD.left - 8} y={y(v) + 4} textAnchor="end" className="fill-ink-muted text-[12px] tabular-nums">
                {tick(v)}
              </text>
            </g>
          ))}
          {[...new Set([0, runs.length - 1])].map((i) => (
            <text key={i} x={x(i)} y={H - 6} textAnchor={runs.length === 1 ? 'middle' : i === 0 ? 'start' : 'end'} className="fill-ink-muted text-[12px]">
              {when(runs[i].startedAt).split(',')[0]}
            </text>
          ))}
          {series.map((list) => (
            <polyline
              key={list[0].run.id}
              points={list.map((p) => `${x(p.i)},${y(p.value)}`).join(' ')}
              fill="none"
              strokeWidth={2}
              strokeLinejoin="round"
              className={list[0].run.promptVariant === 'full' ? 'stroke-accent' : 'stroke-slate-400'}
            />
          ))}
          {points.map((p) => (
            <g
              key={p.run.id}
              tabIndex={0}
              role="img"
              aria-label={`${runName(p.run)}, ${p.run.model}, ${promptName(p.run.promptVariant)}, ${when(p.run.startedAt)}: ${metricValue(p.metric)}`}
              onMouseEnter={() => setActive(p.run.id)}
              onMouseLeave={() => setActive(null)}
              onFocus={() => setActive(p.run.id)}
              onBlur={() => setActive(null)}
            >
              {/* Bigger than the dot, so it's easy to point at. */}
              <circle cx={x(p.i)} cy={y(p.value)} r={14} fill="transparent" />
              {p.run.id === selected && <circle cx={x(p.i)} cy={y(p.value)} r={9} fill="none" strokeWidth={1.5} className="stroke-ink" />}
              <circle cx={x(p.i)} cy={y(p.value)} r={5} strokeWidth={2} className={p.run.promptVariant === 'full' ? 'fill-accent stroke-white' : 'fill-white stroke-slate-500'} />
            </g>
          ))}
        </svg>
        {shown && (
          <div
            aria-hidden
            className="pointer-events-none absolute z-10 w-52 rounded-lg border border-line bg-white p-2.5 text-sm"
            // Below the dot when there's no room beside it, so it never covers the dot.
            style={{ left: tip(), top: W < 480 ? y(shown.value) + 14 : y(shown.value), transform: W < 480 ? undefined : 'translateY(-50%)' }}
          >
            <p className="font-semibold tabular-nums">
              {metricValue(shown.metric)}
              {shown.metric.numerator !== null && <span className="font-normal text-ink-muted"> · {shown.metric.numerator} of {shown.metric.denominator}</span>}
            </p>
            <p>{runName(shown.run)}</p>
            <p className="text-ink-muted">
              {shown.run.model}, {promptName(shown.run.promptVariant).toLowerCase()}
            </p>
            <p className="text-ink-muted">{when(shown.run.startedAt)}</p>
          </div>
        )}
      </div>
      {missing > 0 && <p className="text-sm text-ink-muted">Not measured in {missing} of {runs.length} runs.</p>}
    </Figure>
  );
}

/** Says what the marks in the trend charts mean, once for all of them. */
export function TrendLegend({ selected }: { selected: boolean }) {
  return (
    <ul className="flex flex-wrap gap-x-5 gap-y-1 text-sm text-ink-muted">
      <li className="flex items-center gap-2">
        <span aria-hidden className="size-2.5 rounded-full bg-accent" /> Full prompt
      </li>
      <li className="flex items-center gap-2">
        <span aria-hidden className="size-2.5 rounded-full border-2 border-slate-500 bg-white" /> Minimal prompt
      </li>
      {selected && (
        <li className="flex items-center gap-2">
          <span aria-hidden className="flex size-4 items-center justify-center rounded-full border-[1.5px] border-ink">
            <span className="size-2 rounded-full bg-accent" />
          </span>
          The run shown on this page
        </li>
      )}
      <li>Lines join runs of the same model and prompt.</li>
    </ul>
  );
}

function Figure({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <figure className="card space-y-2 p-4">
      <figcaption className="font-medium">{title}</figcaption>
      {children}
    </figure>
  );
}

/** A share per category as bars, with a mark where the baseline was. */
export function CategoryBars({ rows, withBaseline }: { rows: { category: string; value: number | null; baseline: number | null; of: string }[]; withBaseline: boolean }) {
  return (
    <div className="card space-y-3 p-4">
      {withBaseline && (
        <ul className="flex flex-wrap gap-x-5 gap-y-1 text-sm text-ink-muted">
          <li className="flex items-center gap-2">
            <span aria-hidden className="h-3 w-5 rounded-r bg-accent" /> This run
          </li>
          <li className="flex items-center gap-2">
            <span aria-hidden className="h-4 w-0.5 bg-ink" /> Baseline
          </li>
        </ul>
      )}
      <ul className="space-y-2.5">
        {rows.map((r) => (
          <li key={r.category} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 text-sm sm:grid-cols-[11rem_minmax(0,1fr)_9rem]">
            <span>{r.category}</span>
            <span aria-hidden className="relative h-4 rounded-r bg-slate-100 max-sm:order-last max-sm:col-span-2">
              <span className="absolute inset-y-0 left-0 rounded-r bg-accent" style={{ width: `${(r.value ?? 0) * 100}%` }} />
              {withBaseline && r.baseline !== null && <span className="absolute -inset-y-1 w-0.5 -translate-x-1/2 bg-ink ring-2 ring-white" style={{ left: `${r.baseline * 100}%` }} />}
            </span>
            <span className="text-right tabular-nums">
              {percent(r.value)} <span className="text-ink-muted">{withBaseline && r.baseline !== null ? `was ${percent(r.baseline)}` : r.of}</span>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Counts as bars, largest first. */
export function CountBars({ rows }: { rows: { label: string; count: number }[] }) {
  const max = Math.max(...rows.map((r) => r.count));
  return (
    <ul className="card space-y-2.5 p-4">
      {rows.map((r) => (
        <li key={r.label} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 text-sm sm:grid-cols-[15rem_minmax(0,1fr)_2rem]">
          <span>{r.label}</span>
          <span aria-hidden className="h-4 max-sm:order-last max-sm:col-span-2">
            <span className="block h-full rounded-r bg-accent" style={{ width: `${(r.count / max) * 100}%` }} />
          </span>
          <span className="text-right tabular-nums">{r.count}</span>
        </li>
      ))}
    </ul>
  );
}
