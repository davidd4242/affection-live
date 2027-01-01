import {useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject} from 'react';
import type {Card, Story, Wire} from '../../shared/types.ts';
import {signedAff} from '../../shared/aff.ts';

/** 两个时间线（编排用、直播用）共用的画布：尺寸、坐标、缩放平移。
    规则：卡片的左右位置就是好感值，对着顶上的标尺。 */
export type P = {x: number; y: number};
export type View = {x: number; y: number; k: number};
export const PX = 13, CW = 212, HEAD = 42, ROW = 31, RULE = 34;
export const high = (c: Card) => c.kind === 'end' ? 58 : HEAD + c.options.length * ROW + 8;
export const clampV = (v: number) => Math.max(0, Math.min(100, Math.round(v)));
export const atValue = (v: number) => v * PX - CW / 2;
export const valueAt = (x: number) => clampV((x + CW / 2) / PX);
export const left = (c: Card) => c.when === 'now' ? c.x : atValue(c.value);
export const mid = (a: P, b: P): P => ({x: (a.x + b.x) / 2, y: (a.y + b.y) / 2});
export const signed = (n: number) => signedAff(n);
const bend = (a: P, b: P) => Math.max(46, Math.min(260, Math.abs(b.x - a.x) * .52 + Math.abs(b.y - a.y) * .04));
export const curve = (a: P, b: P) => { const c = bend(a, b); return `M${a.x} ${a.y}C${a.x + c} ${a.y} ${b.x - c} ${b.y} ${b.x} ${b.y}`; };
export const back = (a: P, b: P) => { const c = bend(a, b); return `M${b.x} ${b.y}C${b.x - c} ${b.y} ${a.x + c} ${a.y} ${a.x} ${a.y}`; };
export type Box = {x: number; y: number; w: number; h: number};
export const bounds = (cs: Card[], at: (c: Card) => P): Box => { if (!cs.length) return {x: 0, y: 0, w: 600, h: 300}; const p = cs.map(at), x = Math.min(...p.map(q => q.x)), y = Math.min(...p.map(q => q.y)); return {x, y, w: Math.max(...p.map(q => q.x + CW)) - x, h: Math.max(...p.map((q, i) => q.y + high(cs[i]))) - y}; };
export const place = (c: Card): P => ({x: left(c), y: c.y});
export const ends = (s: Story, w: Wire, at: (c: Card) => P): [P, P] | null => {
  const a = s.cards.find(c => c.id === w.from), b = s.cards.find(c => c.id === w.to); if (!a || !b || w.option >= a.options.length) return null;
  const p = at(a), q = at(b); return [{x: p.x + CW, y: p.y + HEAD + ROW * w.option + ROW / 2 + 4}, {x: q.x, y: q.y + HEAD / 2}];
};
export type Pad = {l: number; r: number; t: number; b: number; max: number; min: number};
export const fitTo = (b: Box, s: {w: number; h: number}, p: Pad): View => {
  const k = Math.max(p.min, Math.min(p.max, (s.w - p.l - p.r) / b.w, (s.h - p.t - p.b) / b.h));
  return {k, x: p.l + (s.w - p.l - p.r - b.w * k) / 2 - b.x * k, y: p.t + (s.h - p.t - p.b - b.h * k) / 2 - b.y * k};
};
export const steps = (k: number) => { const s = [1, 2, 5, 10, 20, 50].find(s => s * PX * k >= 44) ?? 50; return Array.from({length: Math.floor(100 / s) + 1}, (_, i) => i * s); };

export function useCanvas(root: RefObject<HTMLDivElement | null>, first: (s: {w: number; h: number}) => View, busy: () => boolean, touched?: () => void) {
  const [view, set] = useState<View>({x: 0, y: 0, k: 1}), [size, setSize] = useState({w: 0, h: 0});
  const now = useRef({view, size}), glide = useRef(0); now.current = {view, size};
  const put = useCallback((v: View | ((o: View) => View)) => { cancelAnimationFrame(glide.current); set(v); }, []);
  const world = (p: P, v = now.current.view): P => ({x: (p.x - v.x) / v.k, y: (p.y - v.y) / v.k});
  const local = (e: {clientX: number; clientY: number}): P => { const r = root.current!.getBoundingClientRect(); return {x: e.clientX - r.left, y: e.clientY - r.top}; };
  const zoomed = (v: View, k: number, p: P): View => { k = Math.max(.25, Math.min(2.5, k)); const w = world(p, v); return {x: p.x - w.x * k, y: p.y - w.y * k, k}; };
  const go = useCallback((to: View, ms = 320) => {
    cancelAnimationFrame(glide.current);
    const from = now.current.view, t0 = performance.now(); if (matchMedia('(prefers-reduced-motion:reduce)').matches) ms = 1;
    const step = (t: number) => { const q = Math.min(1, (t - t0) / ms), e = 1 - (1 - q) ** 4; set({x: from.x + (to.x - from.x) * e, y: from.y + (to.y - from.y) * e, k: from.k + (to.k - from.k) * e}); if (q < 1) glide.current = requestAnimationFrame(step); };
    glide.current = requestAnimationFrame(step);
  }, []);
  useLayoutEffect(() => {
    const el = root.current!; let once = false;
    const ro = new ResizeObserver(() => { const s = {w: el.clientWidth, h: el.clientHeight}; setSize(s); if (!once && s.w) { once = true; set(first(s)); } });
    ro.observe(el); return () => { ro.disconnect(); cancelAnimationFrame(glide.current); };
  }, []);
  useEffect(() => {
    const el = root.current!, wheel = (e: WheelEvent) => {
      if ((e.target as Element).closest('.insp')) return;
      e.preventDefault(); if (busy()) return; touched?.();
      const f = e.deltaMode === 1 ? 16 : 1, p = local(e); put(v => zoomed(v, v.k * Math.exp(-Math.max(-180, Math.min(180, e.deltaY * f)) * .0027), p));
    };
    el.addEventListener('wheel', wheel, {passive: false}); return () => el.removeEventListener('wheel', wheel);
  }, []);
  return {view, size, put, go, world, local, zoomed};
}
