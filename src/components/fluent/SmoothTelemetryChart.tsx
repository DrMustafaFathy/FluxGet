import React, { useId, useMemo } from "react";

export interface BezierSeries {
  id: string;
  name: string;
  color: string;
  data: number[];
  speedBps?: number;
}

interface SmoothTelemetryChartProps {
  series: BezierSeries[];
  height?: number;
  className?: string;
}

/**
 * Generates a smooth monotonic-feeling Cubic Bezier SVG path through data points.
 */
function buildCubicBezierPath(points: Array<{ x: number; y: number }>): string {
  if (points.length === 0) return "";
  if (points.length === 1) return `M ${points[0].x} ${points[0].y}`;
  let d = `M ${points[0].x.toFixed(2)} ${points[0].y.toFixed(2)}`;
  for (let i = 0; i < points.length - 1; i++) {
    const p0 = points[i];
    const p1 = points[i + 1];
    const dx = (p1.x - p0.x) * 0.45;
    d += ` C ${(p0.x + dx).toFixed(2)} ${p0.y.toFixed(2)}, ${(p1.x - dx).toFixed(2)} ${p1.y.toFixed(2)}, ${p1.x.toFixed(2)} ${p1.y.toFixed(2)}`;
  }
  return d;
}

export const SmoothTelemetryChart: React.FC<SmoothTelemetryChartProps> = ({
  series,
  height = 180,
  className = "",
}) => {
  const uid = useId().replace(/:/g, "");
  const viewW = 520;
  const viewH = height;
  const padTop = 14;
  const padBottom = 10;
  const padRight = 8;
  const padLeft = 4;
  const plotW = viewW - padLeft - padRight;
  const plotH = viewH - padTop - padBottom;

  const { maxVal, normalized } = useMemo(() => {
    const clean = series.filter((s) => Array.isArray(s.data) && s.data.length > 0);
    let max = 0;
    for (const s of clean) {
      for (const v of s.data) {
        if (Number.isFinite(v) && v > max) max = v;
      }
    }
    const safeMax = max > 0 ? max * 1.15 : 1;
    const norm = clean.map((s) => {
      const arr = s.data.length === 1 ? [0, s.data[0]] : s.data;
      const step = arr.length > 1 ? plotW / (arr.length - 1) : plotW;
      const pts = arr.map((v, idx) => {
        const clamped = Math.max(0, Number.isFinite(v) ? v : 0);
        return {
          x: padLeft + idx * step,
          y: padTop + plotH - (clamped / safeMax) * plotH,
        };
      });
      const linePath = buildCubicBezierPath(pts);
      const last = pts[pts.length - 1];
      const first = pts[0];
      const baseY = padTop + plotH;
      const areaPath =
        pts.length > 0
          ? `${linePath} L ${last.x.toFixed(2)} ${baseY.toFixed(2)} L ${first.x.toFixed(2)} ${baseY.toFixed(2)} Z`
          : "";
      return { ...s, pts, linePath, areaPath, last };
    });
    return { maxVal: max, normalized: norm };
  }, [series, plotW, plotH]);

  const gridLines = [0, 0.33, 0.66, 1];

  return (
    <svg
      viewBox={`0 0 ${viewW} ${viewH}`}
      preserveAspectRatio="none"
      className={`w-full block overflow-visible ${className}`}
      style={{ height }}
      aria-hidden="true"
    >
      <defs>
        {normalized.map((s, idx) => (
          <linearGradient key={s.id} id={`cp-grad-${uid}-${idx}`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={s.color} stopOpacity="0.28" />
            <stop offset="100%" stopColor={s.color} stopOpacity="0.02" />
          </linearGradient>
        ))}
      </defs>

      {gridLines.map((ratio, idx) => {
        const y = padTop + plotH * ratio;
        return (
          <line
            key={idx}
            x1={padLeft}
            y1={y}
            x2={viewW - padRight}
            y2={y}
            stroke="var(--cp-outline-variant)"
            strokeOpacity={ratio === 1 ? "0.8" : "0.45"}
            strokeWidth="1"
            strokeDasharray={ratio === 1 ? undefined : "4 4"}
          />
        );
      })}

      {maxVal === 0 && (
        <line
          x1={padLeft}
          y1={padTop + plotH}
          x2={viewW - padRight}
          y2={padTop + plotH}
          stroke="var(--cp-outline-variant)"
          strokeWidth="1.5"
        />
      )}

      {normalized.map((s, idx) => (
        <g key={s.id}>
          {s.areaPath && (
            <path d={s.areaPath} fill={`url(#cp-grad-${uid}-${idx})`} />
          )}
          {s.linePath && (
            <path
              d={s.linePath}
              fill="none"
              stroke={s.color}
              strokeWidth="2.4"
              strokeLinecap="round"
              strokeLinejoin="round"
              vectorEffect="non-scaling-stroke"
            />
          )}
        </g>
      ))}

      {normalized.map((s) =>
        s.last ? (
          <circle
            key={`${s.id}-dot`}
            cx={s.last.x}
            cy={s.last.y}
            r="3.8"
            fill={s.color}
            stroke="var(--cp-surface-low)"
            strokeWidth="1.5"
          />
        ) : null
      )}
    </svg>
  );
};
