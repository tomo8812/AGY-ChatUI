import { useId, useRef, useState, type PointerEvent } from 'react';
import type { RichPlot3DEdge, RichPlot3DPoint } from '../../../../../shared/rich-schema';
import './rich-plot-3d.css';

type View = { yaw: number; pitch: number; zoom: number };
const initialView: View = { yaw: -0.58, pitch: 0.43, zoom: 1 };
const pitchLimit = Math.PI / 2 - 0.06;
const boundedPitch = (pitch: number) => Math.min(pitchLimit, Math.max(-pitchLimit, pitch));
const angle = (value: number) => value % (Math.PI * 2);
type Turn = { pointer: number; x: number; y: number; view: View };
type Props = {
  title?: string; points: RichPlot3DPoint[]; edges: RichPlot3DEdge[];
  selected?: number; onSelect: (index: number) => void;
};

export default function RichPlot3D({ title, points, edges, selected, onSelect }: Props) {
  const [view, setView] = useState(initialView);
  const [touchRotate, setTouchRotate] = useState(false);
  const [picked, setPicked] = useState(-1);
  const turn = useRef<Turn | null>(null);
  const surface = useRef<HTMLDivElement>(null);
  const activate = useRef<HTMLButtonElement>(null);
  const hint = useId();
  const active = selected ?? picked;
  const choice = points[active];
  const c = Math.cos(view.yaw), s = Math.sin(view.yaw), cp = Math.cos(view.pitch), sp = Math.sin(view.pitch);
  const project = (x: number, y: number, z: number) => {
    const u = x * c + z * s;
    const w = z * c - x * s;
    return { x: 160 + u * 66 * view.zoom, y: 130 - (y * cp - w * sp) * 66 * view.zoom, depth: y * sp + w * cp };
  };
  const min = (axis: 'x'|'y'|'z') => Math.min(...points.map(p => p[axis]));
  const max = (axis: 'x'|'y'|'z') => Math.max(...points.map(p => p[axis]));
  const center = (axis: 'x'|'y'|'z') => (min(axis) + max(axis)) / 2;
  const spans = [max('x')-min('x'), max('y')-min('y'), max('z')-min('z')];
  const divisor = Math.hypot(...spans) / 2 || 1;
  const cx = center('x'), cy = center('y'), cz = center('z');
  const projected = points.map((p, index) => ({
    ...project((p.x-cx)/divisor,(p.y-cy)/divisor,(p.z-cz)/divisor), index,
  }));
  const byDepth = [...projected].sort((a,b) => a.depth-b.depth);
  const sortedEdges = [...edges].sort((a,b) =>
    projected[a.from].depth + projected[a.to].depth - projected[b.from].depth - projected[b.to].depth);
  const origin = project(0,0,0);
  const axes = [project(1.4,0,0),project(0,1.4,0),project(0,0,1.4)];
  const label = (index: number) => points[index].label || `点 ${index + 1}`;
  const select = (index: number) => { setPicked(index); onSelect(index); };
  const start = (event: PointerEvent<HTMLDivElement>) => {
    if (!event.isPrimary || event.button !== 0 || turn.current ||
        (event.pointerType !== 'mouse' && !touchRotate) ||
        !(event.target instanceof Element) || event.target.closest('[data-plot-point]')) return;
    turn.current = { pointer:event.pointerId, x:event.clientX, y:event.clientY, view };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const move = (event: PointerEvent<HTMLDivElement>) => {
    const held = turn.current;
    if (!held || held.pointer !== event.pointerId) return;
    setView({ ...held.view,
      yaw: angle(held.view.yaw + (event.clientX - held.x) * 0.012),
      pitch: boundedPitch(held.view.pitch - (event.clientY - held.y) * 0.012) });
  };
  const end = (event: PointerEvent<HTMLDivElement>) => {
    if (turn.current?.pointer === event.pointerId) turn.current = null;
  };

  return <section className="rich-plot-3d" aria-label={title || '3次元プロット'}>
    <strong>{title || '3次元プロット'}</strong>
    <div ref={surface} className="rich-plot-stage" role="group" aria-label="回転できるプロット"
      data-rotating={touchRotate || undefined} tabIndex={touchRotate ? 0 : -1} aria-describedby={touchRotate ? hint : undefined}
      onPointerDown={start} onPointerMove={move} onPointerUp={end} onPointerCancel={end} onLostPointerCapture={end}
      onKeyDown={event => {
        if (!touchRotate || event.nativeEvent.isComposing) return;
        if (event.key === 'Escape') {
          event.preventDefault(); event.stopPropagation(); setTouchRotate(false); activate.current?.focus({preventScroll:true});
          return;
        }
        if (event.target !== event.currentTarget) return;
        const dx = event.key === 'ArrowLeft' ? -.18 : event.key === 'ArrowRight' ? .18 : 0;
        const dy = event.key === 'ArrowUp' ? -.18 : event.key === 'ArrowDown' ? .18 : 0;
        if (!dx && !dy) return;
        event.preventDefault();
        setView(previous => ({ ...previous, yaw:angle(previous.yaw+dx), pitch:boundedPitch(previous.pitch+dy) }));
      }}>
      <svg viewBox="0 0 320 260" aria-hidden="true" focusable="false">
        {axes.map((p,i)=><g className="rich-plot-axis" key={i}>
          <line x1={origin.x} y1={origin.y} x2={p.x} y2={p.y} strokeDasharray="4 3"/>
          <text x={p.x+3} y={p.y-3}>{['X','Y','Z'][i]}</text>
        </g>)}
        {sortedEdges.map(({from,to},i)=><line className="rich-plot-edge" key={i}
          x1={projected[from].x} y1={projected[from].y} x2={projected[to].x} y2={projected[to].y}/>)}
        {byDepth.map(p=><circle className="rich-plot-point" key={p.index} cx={p.x} cy={p.y}
          r={p.index===active ? 7 : 5} data-plot-point={p.index} data-active={p.index===active || undefined}
          onClick={() => select(p.index)}/>)}
        {choice && <text className="rich-plot-selected" x={projected[active].x+9} y={projected[active].y-8}>{active+1}</text>}
      </svg>
    </div>
    <div className="rich-plot-actions" role="group" aria-label="視点の操作">
      <button type="button" ref={activate} aria-pressed={touchRotate} onClick={event => {
        turn.current=null;
        setTouchRotate(!touchRotate);
        if (!touchRotate && event.detail === 0) surface.current?.focus({preventScroll:true});
      }}>立体を回転</button>
      <button type="button" aria-label="立体を縮小" disabled={view.zoom<=.5}
        onClick={() => setView(p=>({...p,zoom:Math.max(.5,p.zoom/1.4)}))}>−</button>
      <button type="button" aria-label="立体を拡大" disabled={view.zoom>=3}
        onClick={() => setView(p=>({...p,zoom:Math.min(3,p.zoom*1.4)}))}>＋</button>
      <button type="button" disabled={view===initialView} onClick={() => setView(initialView)}>視点をリセット</button>
    </div>
    {touchRotate && <p id={hint} className="rich-plot-info">ドラッグまたは矢印キーで回転できます。Escで通常のスクロールに戻ります。</p>}
    <div className="rich-plot-options" role="group" aria-label="点を選ぶ">
      {points.map((_p,i)=><button type="button" key={i} aria-pressed={i===active} onClick={()=>select(i)}>{i+1}. {label(i)}</button>)}
    </div>
    <p className="rich-plot-info">軸は向きの目安です。交点は表示の中心で、原点とは限りません。</p>
    {choice && <p className="rich-plot-info" aria-live="polite">X: {choice.x}　Y: {choice.y}　Z: {choice.z}</p>}
  </section>;
}
