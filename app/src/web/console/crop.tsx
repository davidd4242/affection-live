import {useEffect, useRef, useState} from 'react';
import type {KeyboardEvent, PointerEvent} from 'react';
import {Btn, Range, Sheet} from './kit';

const VIEW = 260, OUT = 384;
/** 选头像：拖动挪位置，滚轮或滑条放大，圆圈里就是画面上看到的部分 */
export function Crop({src, done, close}: {src: HTMLImageElement; done: (data: string) => void; close: () => void}) {
  const base = VIEW / Math.min(src.width, src.height), box = useRef<HTMLDivElement>(null), from = useRef<[number, number] | null>(null);
  const keep = (x: number, y: number, z: number) => { const mx = Math.max(0, (src.width * base * z - VIEW) / 2), my = Math.max(0, (src.height * base * z - VIEW) / 2); return {x: Math.min(mx, Math.max(-mx, x)), y: Math.min(my, Math.max(-my, y)), z}; };
  // 竖图的脸多半在上面，先对准顶部
  const [at, setAt] = useState(() => keep(0, src.height > src.width * 1.15 ? 1e4 : 0, 1));
  const zoom = (z: number) => setAt(a => { const n = Math.min(4, Math.max(1, z)); return keep(a.x * n / a.z, a.y * n / a.z, n); });
  const move = (dx: number, dy: number) => setAt(a => keep(a.x + dx, a.y + dy, a.z));
  // 滚轮要拦住整页滚动，React 的 onWheel 拦不住
  useEffect(() => { const el = box.current!, f = (e: WheelEvent) => { e.preventDefault(); setAt(a => { const n = Math.min(4, Math.max(1, a.z * Math.exp(-e.deltaY / 400))); return keep(a.x * n / a.z, a.y * n / a.z, n); }); }; el.addEventListener('wheel', f, {passive: false}); return () => el.removeEventListener('wheel', f); }, []);
  const down = (e: PointerEvent) => { e.currentTarget.setPointerCapture(e.pointerId); from.current = [e.clientX, e.clientY]; };
  const drag = (e: PointerEvent) => { if (!from.current) return; move(e.clientX - from.current[0], e.clientY - from.current[1]); from.current = [e.clientX, e.clientY]; };
  const key = (e: KeyboardEvent) => { const d = ({ArrowLeft: [-6, 0], ArrowRight: [6, 0], ArrowUp: [0, -6], ArrowDown: [0, 6]} as Record<string, [number, number]>)[e.key]; if (d) { e.preventDefault(); move(...d); } };
  const save = () => {
    const c = document.createElement('canvas'), k = OUT / VIEW, w = src.width * base * at.z * k, h = src.height * base * at.z * k; c.width = c.height = OUT;
    const g = c.getContext('2d')!; g.imageSmoothingQuality = 'high'; g.drawImage(src, OUT / 2 + at.x * k - w / 2, OUT / 2 + at.y * k - h / 2, w, h); done(c.toDataURL('image/webp', .92)); close();
  };
  return <Sheet title="调整头像" close={close}>
    <div className="crop" ref={box} tabIndex={0} role="img" aria-label="拖动调整头像位置" onPointerDown={down} onPointerMove={drag} onPointerUp={() => { from.current = null; }} onPointerCancel={() => { from.current = null; }} onKeyDown={key}>
      <img src={src.src} alt="" draggable={false} style={{width: src.width * base, height: src.height * base, transform: `translate(-50%,-50%) translate(${at.x}px,${at.y}px) scale(${at.z})`}}/><i/></div>
    <div className="zoom"><span>放大</span><Range label="放大" min={100} max={400} value={Math.round(at.z * 100)} set={v => zoom(v / 100)}/></div>
    <footer><Btn onClick={close}>取消</Btn><Btn kind="primary" id="crop-ok" onClick={save}>用这张</Btn></footer></Sheet>;
}
