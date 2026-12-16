import React, { useId, useLayoutEffect, useRef, useState } from 'react';
import type { RichMapMarker } from '../../../../../shared/rich-schema';
import { useRichTheme } from '../useRichTheme';
import land from './earth-50m.json';
import './rich-map.css';

type Props = {
  title?: string;
  markers: RichMapMarker[];
  route?: boolean;
  selected?: number;
  onSelect: (index: number) => void;
};

const H = 284;
let coastline: Path2D | undefined;

// Cut the globe at the widest empty interval, not necessarily at +/-180°.
// This keeps e.g. Fiji and Samoa together instead of framing the entire earth.
function frame(points: RichMapMarker[], width: number) {
  const longitudes = points.map(point => point.lng).sort((a, b) => a - b);
  let gap = -1, start = 0;
  for (const [i, lng] of longitudes.entries()) {
    const next = longitudes[i + 1] ?? longitudes[0] + 360;
    if (gap < next - lng) { gap = next - lng; start = next; }
  }
  const center = start + (360 - gap) / 2;
  const latitudes = points.map(point => point.lat);
  const north = Math.max(...latitudes), south = Math.min(...latitudes);
  const lat = (north + south) / 2;
  const ratio = Math.max(0.05, Math.cos(lat * Math.PI / 180));
  const extent = Math.max(0.01, (360 - gap) * ratio);
  const span = Math.max(0.01, north - south);
  const scale = Math.min(Math.max(48, width - 108) / extent, (H - 110) / span, points.length === 1 ? 65 : 20000);
  return { lng: ((center + 540) % 360) - 180, lat, scale, ratio };
}

const wrap = (deg: number) => (((deg + 180) % 360 + 360) % 360) - 180;
type Position = { lat: number; lng: number };
type Drag = { id: number; x: number; y: number; anchor: Position; scale: number; sx: number };
const clampLat = (lat: number) => Math.min(90, Math.max(-90, lat));

export default function RichMap({ title, markers, route, selected, onSelect }: Props) {
  const dark = useRichTheme() === 'dark';
  const canvas = useRef<HTMLCanvasElement>(null);
  const surface = useRef<HTMLDivElement>(null);
  const panButton = useRef<HTMLButtonElement>(null);
  const drag = useRef<Drag | null>(null);
  const hintId = useId();
  const mapId = useId();
  const [panning, setPanning] = useState(false);
  const [camera, setCamera] = useState<Position | null>(null);
  const [width, setWidth] = useState(360);
  const [group, setGroup] = useState('');
  const [picked, setPicked] = useState(-1);
  const groups = [...new Set(markers.map(point => point.category).filter((s): s is string => !!s))];
  const filter = groups.includes(group) ? group : '';
  const visible = markers.map((point, index) => ({ ...point, index })).filter(p => !filter || p.category === filter);
  const focus = visible.find(p => p.index === (selected ?? picked));
  const [zoom, setZoom] = useState(1);
  const base = frame(visible, width);
  const center = camera ?? (zoom > 1 && focus ? focus : base);
  const scale = base.scale * zoom, sx = scale * base.ratio;
  const coords = visible.map(p => ({
    ...p, x: width / 2 + sx * wrap(p.lng - center.lng), y: H / 2 - scale * (p.lat - center.lat),
  }));
  const choose = (index: number) => { setPicked(index); onSelect(index); };
  const acceptDrag = (event: React.PointerEvent<HTMLDivElement>) => {
    // Never intercept ordinary one-finger scrolling through an answer.
    if (!event.isPrimary || event.button !== 0 || drag.current ||
        (event.pointerType !== 'mouse' && !panning) ||
        !(event.target instanceof Element) || event.target.closest('button')) return;
    drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, anchor: center, scale, sx };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const moveDrag = (event: React.PointerEvent<HTMLDivElement>) => {
    const start = drag.current;
    if (!start || start.id !== event.pointerId) return;
    const dx = event.clientX - start.x, dy = event.clientY - start.y;
    if (Math.hypot(dx, dy) < 2) return;
    setCamera({
      lng: wrap(start.anchor.lng - dx / start.sx),
      lat: clampLat(start.anchor.lat + dy / start.scale),
    });
  };
  const release = (event: React.PointerEvent<HTMLDivElement>) => {
    if (drag.current?.id === event.pointerId) drag.current = null;
  };
  const fit = () => { drag.current = null; setCamera(null); setZoom(1); };
  const dismissPan = () => {
    drag.current = null;
    setPanning(false);
    panButton.current?.focus({preventScroll:true});
  };
  const local = scale > 300;
  const distance = 111.195 * Math.min(width / 4, 76) / scale;
  const order = Math.floor(Math.log10(distance));
  const step = ([5, 2, 1].find(step => step * 10 ** order <= distance) ?? 1) * 10 ** order;

  useLayoutEffect(() => {
    const element = canvas.current!;
    const resize = () => setWidth(Math.max(1, Math.round(element.getBoundingClientRect().width)));
    const observer = new ResizeObserver(resize);
    observer.observe(element);
    resize();
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    const element = canvas.current!;
    const ctx = element.getContext('2d');
    if (!ctx) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2, 2048 / width);
    element.width = Math.round(width * dpr);
    element.height = Math.round(H * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = dark ? '#192c3c' : '#d8ecfe';
    ctx.fillRect(0, 0, width, H);
    if (!local && typeof Path2D !== 'undefined') {
      coastline ??= new Path2D(land.path);
      ctx.fillStyle = dark ? '#33463e' : '#eef1e8';
      for (const shift of [-360, 0, 360]) {
        ctx.save();
        ctx.translate(width / 2 + (shift - 180 - center.lng) * sx, H / 2 + (center.lat - 90) * scale);
        ctx.scale(sx / 100, scale / 100);
        ctx.fill(coastline, 'evenodd');
        ctx.restore();
      }
    } else {
      // At street scale the coastline would imply false positional accuracy.
      ctx.fillStyle = dark ? '#243337' : '#edf2f1';
      ctx.fillRect(0, 0, width, H);
    }
    ctx.lineWidth = 1;
    ctx.strokeStyle = dark ? '#e3f0ff15' : '#324a6720';
    const grid = Math.max(24, step * scale / 111.195);
    ctx.beginPath();
    for (let x = (width / 2) % grid; x < width; x += grid) { ctx.moveTo(x, 0); ctx.lineTo(x, H); }
    for (let y = (H / 2) % grid; y < H; y += grid) { ctx.moveTo(0, y); ctx.lineTo(width, y); }
    ctx.stroke();
    if (route && coords.length > 1) {
      ctx.beginPath();
      let lastX = Infinity;
      for (const { x, y } of coords) {
        // Do not draw a spurious line across the map if a manual pan cuts
        // the route at the wrapped edge of the longitude range.
        if (Math.abs(x - lastX) > 180 * sx) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
        lastX = x;
      }
      ctx.lineWidth = 2.5;
      ctx.lineJoin = 'round';
      ctx.setLineDash([6, 5]);
      ctx.strokeStyle = dark ? '#bed7f9' : '#305a8f';
      ctx.stroke();
    }
  }, [width, scale, sx, center.lng, center.lat, step, dark, local, route, markers, filter]);

  return <section className="rich-geo" aria-label={title || '地点の概要'}>
    {title && <strong className="rich-geo-title">{title}</strong>}
    {groups.length > 1 && <div className="rich-geo-options" role="group" aria-label="分類">
      {['', ...groups].map(name => <button key={name} type="button" aria-pressed={filter === name}
        onClick={() => { setGroup(name); fit(); }}>{name || 'すべて'}</button>)}
    </div>}
    <div id={mapId} ref={surface} className="rich-geo-surface" role="group" aria-label="地図の表示範囲"
      style={{ height: H }} data-panning={panning || undefined}
      tabIndex={panning ? 0 : -1} aria-describedby={panning ? hintId : undefined}
      onPointerDown={acceptDrag} onPointerMove={moveDrag}
      onPointerUp={release} onPointerCancel={release} onLostPointerCapture={release}
      onKeyDown={event => {
        if (!panning || event.nativeEvent.isComposing) return;
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          dismissPan();
          return;
        }
        if (event.target !== event.currentTarget) return;
        const dx = event.key === 'ArrowLeft' ? -64 : event.key === 'ArrowRight' ? 64 : 0;
        const dy = event.key === 'ArrowUp' ? 64 : event.key === 'ArrowDown' ? -64 : 0;
        if (!dx && !dy) return;
        event.preventDefault();
        setCamera(previous => ({
          lng: wrap((previous ?? center).lng + dx / sx),
          lat: clampLat((previous ?? center).lat + dy / scale),
        }));
      }}>
      <canvas aria-hidden="true" ref={canvas}/>
      {coords.map(({ x, y, index, label }) => {
        if (x < 19 || x > width - 19 || y < 20 || y > H - 20) return null;
        const active = focus?.index === index;
        return <button key={index} type="button" className="rich-geo-pin" style={{ left: x, top: y }}
          aria-label={label} aria-pressed={active} onClick={() => choose(index)}>
          <b>{index + 1}</b>
          {(active || (coords.length <= 5 && !coords.some(o => o.index < index && Math.abs(o.x - x) < 108 && Math.abs(o.y - y) < 52))) &&
            <span style={{ maxWidth: Math.max(32, Math.min(154, Math.min(x, width - x) * 2 - 8)) }}>{label}</span>}
        </button>;
      })}
      <div className="rich-geo-zoom">
        <button aria-label="地図を縮小" type="button" disabled={zoom === 1} onClick={() => setZoom(zoom / 2)}>−</button>
        <button aria-label="地図を拡大" type="button" disabled={zoom >= 16} onClick={() => setZoom(zoom * 2)}>＋</button>
      </div>
      <div className="rich-geo-scale"><i style={{ width: step * scale / 111.195 }} />
        {step < 1 ? Math.round(step * 1000) + ' m' : step + ' km'}</div>
    </div>
    <div className="rich-geo-camera" role="group" aria-label="地図の操作">
      <button ref={panButton} type="button" aria-pressed={panning} aria-controls={mapId}
        onClick={event => {
          if (panning) dismissPan();
          else {
            setPanning(true);
            if (event.detail === 0) surface.current?.focus({preventScroll:true});
          }
        }}>地図を移動</button>
      <button type="button" disabled={!camera && zoom === 1 && !filter} onClick={() => {
        setGroup('');
        fit();
      }}>全地点を表示</button>
    </div>
    {panning && <p className="rich-geo-pan-hint" id={hintId}>ドラッグまたは矢印キーで移動できます。もう一度「地図を移動」を押すと通常のスクロールに戻ります。</p>}
    <div className="rich-geo-options" role="group" aria-label="地点">
      {visible.map(p => <button key={p.index} type="button" aria-pressed={focus?.index === p.index}
        onClick={() => choose(p.index)}>{p.index + 1}. {p.label}</button>)}
    </div>
    <div className="rich-geo-caption" aria-live="polite">
      {focus && <div><b>{focus.label}</b>　{focus.lat.toFixed(4)}, {focus.lng.toFixed(4)}</div>}
      {local ? '地点の位置関係（道路表示なし）' : '概略図 · Natural Earth'}
      {route && coords.length > 1 ? ' · 破線は直線で結んだ順路' : ''}
    </div>
  </section>;
}
