import {useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode} from 'react';
import {createPortal} from 'react-dom';
import {Check, Minus, Plus, type LucideIcon} from 'lucide-react';

export const I = ({of: Of, size = 16}: {of: LucideIcon; size?: number}) => <Of size={size} strokeWidth={1.5} aria-hidden/>;
type B = {children?: ReactNode; icon?: LucideIcon; kind?: '' | 'primary' | 'line' | 'ghost' | 'bad'; sm?: boolean; id?: string; disabled?: boolean; onClick?: (e: React.MouseEvent<HTMLButtonElement>) => void};
export const Btn = ({children, icon, kind = '', sm, ...p}: B) => <button type="button" className={`btn ${kind}${sm ? ' sm' : ''}`} {...p}>{icon && <I of={icon} size={sm ? 14 : 16}/>}{children}</button>;
export const Ico = ({icon, label, on, side, bad, ...p}: {icon: LucideIcon; label: string; on?: boolean; side?: 'down' | 'right'; bad?: boolean; id?: string; disabled?: boolean; onClick?: (e: React.MouseEvent<HTMLButtonElement>) => void}) =>
  <button type="button" className={`ico${on ? ' on' : ''}${bad ? ' bad' : ''}`} aria-label={label} aria-pressed={on} data-tip={label} data-side={side} {...p}><I of={icon}/></button>;
export const Switch = ({on, set, label, id}: {on: boolean; set: (v: boolean) => void; label: string; id?: string}) =>
  <button type="button" id={id} className="sw" role="switch" aria-checked={on} aria-label={label} onClick={() => set(!on)}><i/></button>;

export function Seg<T extends string>({value, set, options, label}: {value: T; set: (v: T) => void; options: [T, ReactNode][]; label: string}) {
  const box = useRef<HTMLDivElement>(null), [at, setAt] = useState({x: 0, w: 0});
  useLayoutEffect(() => {
    const el = box.current!, go = () => { const b = el.querySelector<HTMLElement>('[aria-checked=true]'); if (b) setAt({x: b.offsetLeft, w: b.offsetWidth}); };
    go(); const ro = new ResizeObserver(go); ro.observe(el); return () => ro.disconnect();
  }, [value]);
  return <div className="seg" role="radiogroup" aria-label={label} ref={box}><i style={{width: at.w, transform: `translateX(${at.x}px)`}}/>
    {options.map(([v, t]) => <button type="button" key={v} role="radio" aria-checked={v === value} onClick={() => set(v)}>{t}</button>)}</div>;
}
export function Num({value, set, label, min = 0, max = 99999, unit}: {value: number; set: (v: number) => void; label: string; min?: number; max?: number; unit?: string}) {
  const put = (v: number) => set(Math.max(min, Math.min(max, Number.isFinite(v) ? Math.round(v) : 0)));
  return <span className="fld num"><button type="button" aria-label={label + '减 1'} onClick={() => put(value - 1)}><I of={Minus} size={14}/></button>
    <input aria-label={label} inputMode="numeric" value={value} onChange={e => put(parseInt(e.target.value.replace(/[^\d-]/g, '')) || 0)}/>{unit && <small>{unit}</small>}
    <button type="button" aria-label={label + '加 1'} onClick={() => put(value + 1)}><I of={Plus} size={14}/></button></span>;
}
export const Text = ({value, set, label}: {value: string; set: (v: string) => void; label: string}) => <span className="fld"><input aria-label={label} value={value} onChange={e => set(e.target.value)}/></span>;
export const Range = ({value, set, min, max, label}: {value: number; set: (v: number) => void; min: number; max: number; label: string}) =>
  <input type="range" className="rng" aria-label={label} min={min} max={max} value={value} style={{'--p': (value - min) / (max - min) * 100 + '%'} as React.CSSProperties} onChange={e => set(+e.target.value)}/>;

export const Row = ({label, hint, children}: {label: string; hint?: string; children: ReactNode}) => <div className="row2"><span>{label}{hint && <small>{hint}</small>}</span>{children}</div>;

/** 弹出来的东西要挂在皮肤容器里，颜色才跟得上。 */
const Out = ({children}: {children: ReactNode}) => createPortal(children, document.querySelector('.shell') ?? document.body);
export type Item = {icon: LucideIcon; text: string; hint?: string; bad?: boolean; run: () => void} | '-';
export function Menu({at, items, close}: {at: {x: number; y: number}; items: Item[]; close: () => void}) {
  const box = useRef<HTMLDivElement>(null), [pos, setPos] = useState(at);
  useLayoutEffect(() => { const r = box.current!; setPos({x: Math.max(8, Math.min(at.x, innerWidth - r.offsetWidth - 8)), y: Math.max(8, Math.min(at.y, innerHeight - r.offsetHeight - 8))}); }, [at]);
  useEffect(() => {
    const down = (e: Event) => { if (!box.current?.contains(e.target as Node)) close(); }, key = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
    addEventListener('pointerdown', down, true); addEventListener('keydown', key); addEventListener('wheel', close, {passive: true});
    return () => { removeEventListener('pointerdown', down, true); removeEventListener('keydown', key); removeEventListener('wheel', close); };
  }, []);
  return <Out><div className="pop-menu" role="menu" ref={box} style={{left: pos.x, top: pos.y}}>{items.map((m, i) => m === '-' ? <hr key={i}/> :
    <button type="button" role="menuitem" key={i} className={m.bad ? 'bad' : ''} onClick={() => { close(); m.run(); }}><I of={m.icon}/>{m.text}{m.hint && <small>{m.hint}</small>}</button>)}</div></Out>;
}
export function Dialog({title, text, yes, run, close}: {title: string; text: string; yes: string; run: () => void; close: () => void}) {
  useEffect(() => { const k = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); }; addEventListener('keydown', k); return () => removeEventListener('keydown', k); }, []);
  return <Out><div className="veil" onPointerDown={e => { if (e.target === e.currentTarget) close(); }}><div className="dlg" role="alertdialog" aria-modal="true" aria-label={title}>
    <h2>{title}</h2><p>{text}</p><footer><Btn onClick={close} id="dlg-no">不删</Btn><Btn kind="bad" onClick={() => { close(); run(); }}>{yes}</Btn></footer></div></div></Out>;
}
let list: {id: number; text: string}[] = [], tid = 0; const subs = new Set<() => void>();
const put = (l: typeof list) => { list = l; subs.forEach(f => f()); };
export const toast = (text: string) => { const id = ++tid; put([...list.slice(-2), {id, text}]); setTimeout(() => put(list.filter(x => x.id !== id)), 2600); };
export const Toasts = () => { const l = useSyncExternalStore(f => { subs.add(f); return () => { subs.delete(f); }; }, () => list); return <div className="toasts" role="status">{l.map(t => <div className="toast" key={t.id}><I of={Check}/>{t.text}</div>)}</div>; };
