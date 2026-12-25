import React, { useState, useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";
import {
  ResponsiveContainer,
  ComposedChart,
  CartesianGrid,
  XAxis,
  YAxis,
  Line,
  Bar,
  Area,
  Scatter,
  Tooltip,
  PieChart,
  Pie,
  Cell,
} from "recharts";
import { getNiceTickValues } from "recharts-scale";
const color = (i) => "var(--theme-series-" + ((i % 6) + 1) + ")";
const fmt = (v) =>
  Number(v).toLocaleString("ja-JP", { maximumFractionDigits: 3 });
// Render text in the chart's HTML layout, not into a fixed-size SVG viewport.
// Recharts supplies the anchor in plot coordinates (including keyboard focus).
function PieTip({ host, anchor, title, seriesLabel, value, ratio, swatch }) {
  const tip = useRef(null);
  useLayoutEffect(() => {
    const el = tip.current;
    const plot = host.querySelector(".recharts-responsive-container");
    if (!el || !plot) return;
    const position = () => {
      const bounds = plot.getBoundingClientRect(), parent = host.getBoundingClientRect();
      const clamp = (v, size, limit) => Math.max(4, Math.min(v, limit - size - 4));
      const edge = (p, size, limit) =>
        clamp(p + 9 + size <= limit ? p + 9 : p - size - 9, size, limit);
      el.style.left = `${bounds.left - parent.left + edge(anchor.x, el.offsetWidth, bounds.width)}px`;
      el.style.top = `${bounds.top - parent.top + edge(anchor.y, el.offsetHeight, bounds.height)}px`;
    };
    position();
    const observer = new ResizeObserver(position);
    observer.observe(el);
    observer.observe(plot);
    return () => observer.disconnect();
  }, [host, anchor.x, anchor.y]);
  return createPortal(
    <div className="oi-tip oi-pie-tip" role="status" ref={tip}>
      <b><i aria-hidden="true" style={{ background: swatch }} />{title}</b>
      {ratio != null
        ? <div><span>割合</span><strong>{fmt(ratio)}%</strong></div>
        : <div><span>{seriesLabel}</span><strong>{fmt(value)}</strong></div>}
    </div>,
    host,
  );
}

export function Graph({
  kind,
  rows,
  series,
  category,
  height,
  stacked,
  percent,
  orientation,
}) {
  const [off, hide] = useState([]),
    [hover, focus] = useState(null);
  const circle = kind === "pie" || kind === "donut",
    points = kind === "scatter",
    bars = kind === "bar",
    area = kind === "area",
    horizontal = bars && orientation === "horizontal";
  const keys = circle ? rows.map((r) => String(r[category])) : series;
  const active = keys.map((_, i) => i).filter((i) => !off.includes(i));
  const visible = active.length ? active : keys.map((_, i) => i);
  const root = React.useRef(null);
  React.useEffect(() => {
    if (!circle || hover == null) return;
    const outside = (e) => {
      if (!root.current?.contains(e.target)) focus(null);
    };
    document.addEventListener("pointerdown", outside, true);
    return () => document.removeEventListener("pointerdown", outside, true);
  }, [circle, hover]);
  const shade = (i) => (circle && i < 4 ? "var(--pie-" + i + ")" : color(i));
  function selectSector(e) {
    // Touch capture keeps the original target even when crossing a boundary.
    const el = document.elementFromPoint(e.clientX, e.clientY);
    const sector = el?.closest(".recharts-pie-sector");
    const list = root.current.querySelectorAll(".recharts-pie-sector");
    const i = Array.prototype.indexOf.call(list, sector);
    if (i >= 0) focus(data[i].index);
    else if (e.pointerType === "mouse" || e.type === "pointerdown") focus(null);
  }
  function pieLabel({ payload, tooltipPosition: anchor }) {
    if (payload.index !== hover || !root.current) return null;
    return <PieTip host={root.current} anchor={anchor} title={payload.x}
      seriesLabel={series[0]} value={payload.v0} swatch={shade(hover)}
      ratio={percent && total > 0 ? 100 * payload.v0 / total : null} />;
  }
  if (!series.length) return null;
  const table = rows.map((row, index) => ({
    index,
    x: points ? Number(row[category]) : String(row[category] ?? ""),
    ...Object.fromEntries(
      series.map((name, i) => [
        "v" + i,
        typeof row[name] === "number" ? row[name] : null,
      ]),
    ),
  }));
  const data = circle ? table.filter((r) => visible.includes(r.index)) : table;
  const total = circle ? data.reduce((n, r) => n + (r.v0 || 0), 0) : 0;
  const stack = stacked && (area || bars);
  let lo = bars || area ? 0 : Infinity,
    hi = bars || area ? 0 : -Infinity;
  for (const row of table) {
    let neg = 0,
      pos = 0;
    for (const i of visible) {
      const v = row["v" + i];
      if (v == null) continue;
      if (v > 0) pos += v;
      else neg += v;
      lo = Math.min(lo, stack ? neg : v);
      hi = Math.max(hi, stack ? pos : v);
    }
  }
  const ticks = getNiceTickValues(
    [Number.isFinite(lo) ? lo : 0, Number.isFinite(hi) ? hi : 1],
    5,
  );
  const axis = {
    axisLine: false,
    tickLine: false,
    tick: { fontSize: 12, fill: "var(--color-text-secondary)" },
    tickMargin: 9,
  };
  const Plot = bars ? Bar : area ? Area : points ? Scatter : Line;
  const tip = (
    <Tooltip
      cursor={
        bars
          ? { fill: "currentColor", opacity: 0.05 }
          : { stroke: "currentColor", opacity: 0.14 }
      }
      isAnimationActive={false}
      wrapperStyle={{ outline: "none" }}
      content={({ active, payload, label }) => {
        if (!active || !payload?.length) return null;
        const row = payload[0].payload;
        return (
          <div className="oi-tip">
            <b>{points ? category + " " + fmt(row.x) : label}</b>
            {(points ? payload.slice(1, 2) : payload).map((p, j) => (
              <div key={j}>
                <i
                  style={{
                    background: color(
                      points ? (hover ?? 0) : series.indexOf(p.name),
                    ),
                  }}
                />
                {points ? keys[hover ?? 0] : p.name}{" "}
                <strong>{fmt(p.value)}</strong>
              </div>
            ))}
          </div>
        );
      }}
    />
  );
  return (
    <div
      ref={root}
      data-horizontal-gesture=""
      data-chart-orientation={bars ? (horizontal ? "horizontal" : "vertical") : undefined}
      className={circle ? "oi-chart oi-pie" : "oi-chart"}
      onPointerDown={circle ? selectSector : undefined}
      onPointerMove={circle ? selectSector : undefined}
      onPointerLeave={(e) => {
        if (e.pointerType === "mouse") focus(null);
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") focus(null);
      }}
    >
      <ResponsiveContainer
        width="100%"
        height={Math.max(120, Math.min(680, height ?? (circle ? 270 : 246)))}
      >
        {circle ? (
          <PieChart>
            <Pie
              data={data}
              dataKey="v0"
              nameKey="x"
              startAngle={90}
              endAngle={-270}
              outerRadius="94%"
              innerRadius={kind === "donut" ? "48%" : 0}
              stroke="var(--pie-border)"
              strokeWidth={2}
              labelLine={false}
              label={pieLabel}
              onFocus={(_, i) => focus(data[i].index)}
              isAnimationActive={false}
            >
              {data.map((r) => (
                <Cell
                  key={r.index}
                  fill={shade(r.index)}
                  opacity={hover == null || hover === r.index ? 1 : 0.45}
                />
              ))}
            </Pie>
          </PieChart>
        ) : (
          <ComposedChart
            layout={horizontal ? "vertical" : "horizontal"}
            data={table}
            margin={{ left: 0, top: 12, bottom: 4, right: 14 }}
            stackOffset="sign"
          >
            <CartesianGrid
              stroke="currentColor"
              strokeOpacity={0.08}
              vertical={horizontal} horizontal={!horizontal}
              strokeDasharray="4 5"
            />
            {horizontal ? <>
              <XAxis {...axis} type="number" ticks={ticks} domain={[ticks[0], ticks[ticks.length-1]]} tickFormatter={fmt}/>
              <YAxis {...axis} type="category" dataKey="x" width={64}/>
            </> : <><XAxis
              {...axis}
              dataKey="x"
              type={points ? "number" : "category"}
              padding={bars ? undefined : { left: 7, right: 6 }}
            />
            <YAxis
              {...axis}
              width={50}
              ticks={ticks}
              domain={[ticks[0], ticks[ticks.length - 1]]}
              tickFormatter={fmt}
            />
            </>}
            {tip}
            {visible.map((i) => (
              <Plot
                key={i}
                dataKey={"v" + i}
                name={keys[i]}
                fill={color(i)}
                stroke={bars ? "none" : color(i)}
                strokeWidth={1.6}
                fillOpacity={area ? 0.18 : 1}
                {...(bars
                  ? { radius: stack ? 0 : horizontal ? [0,5,5,0] : [5, 5, 0, 0], maxBarSize: 68 }
                  : points
                    ? { data: table, onMouseEnter: () => focus(i) }
                    : { dot: { r: 3, strokeWidth: 0 }, activeDot: { r: 4 } })}
                stackId={stack ? "total" : undefined}
                isAnimationActive={false}
              />
            ))}
          </ComposedChart>
        )}
      </ResponsiveContainer>
      <div className="oi-legend">
        {keys.map((key, i) => (
          <button
            key={i}
            type="button"
            aria-pressed={visible.includes(i)}
            disabled={visible.length === 1 && visible.includes(i)}
            onClick={() => {
              focus(null);
              hide(off.includes(i) ? off.filter((x) => x !== i) : [...off, i]);
            }}
          >
            <i style={{ background: shade(i) }} />
            {key}
            {off.length > 0 && visible.includes(i) && " ×"}
          </button>
        ))}
      </div>
    </div>
  );
}
