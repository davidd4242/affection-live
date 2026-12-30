import {useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode} from 'react';
import {createPortal} from 'react-dom';
import {Check, CircleAlert, Minus, Plus, type LucideIcon} from 'lucide-react';

export const I = ({of: Of, size = 16}: {of: LucideIcon; size?: number}) => <Of size={size} strokeWidth={1.5} aria-hidden/>;
type B = {children?: ReactNode; icon?: LucideIcon; kind?: '' | 'primary' | 'line' | 'ghost' | 'bad'; sm?: boolean; id?: string; disabled?: boolean; 'data-first'?: boolean; 'aria-label'?: string; 'aria-pressed'?: boolean; 'data-tip'?: string; onClick?: (e: React.MouseEvent<HTMLButtonElement>) => void};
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
export function Num({value, set, label, min = 0, max = 99999, unit, id}: {value: number; set: (v: number) => void; label: string; min?: number; max?: number; unit?: string; id?: string}) {
  // 正在打字时先留着原样（例如刚打了一个负号），离开后才整理成合法数字
  const [raw, setRaw] = useState<string | null>(null), put = (v: number) => set(Math.max(min, Math.min(max, Math.round(v))));
  const type = (t: string) => { const c = t.replace(/[−－]/g, '-').replace(/[^\d-]/g, ''); setRaw(c); const n = parseInt(c); if (Number.isFinite(n) && n >= min && n <= max) put(n); };
  const leave = () => { if (raw !== null) { const n = parseInt(raw); put(Number.isFinite(n) ? n : value); setRaw(null); } };
  return <span className="fld num"><button type="button" aria-label={label + '减 1'} disabled={value <= min} onClick={() => put(value - 1)}><I of={Minus} size={14}/></button>
    <input id={id} aria-label={label} inputMode="numeric" value={raw ?? String(value).replace('-', '−')} onFocus={e => e.currentTarget.select()} onChange={e => type(e.target.value)} onBlur={leave} onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'ArrowUp') { e.preventDefault(); setRaw(null); put(value + 1); } if (e.key === 'ArrowDown') { e.preventDefault(); setRaw(null); put(value - 1); } }}/>{unit && <small>{unit}</small>}
    <button type="button" aria-label={label + '加 1'} disabled={value >= max} onClick={() => put(value + 1)}><I of={Plus} size={14}/></button></span>;
}
export const Text = ({value, set, label, max, hint, id, onEnter, auto}: {value: string; set: (v: string) => void; label: string; max?: number; hint?: string; id?: string; onEnter?: () => void; auto?: boolean}) =>
  <span className="fld"><input id={id} aria-label={label} value={value} maxLength={max} placeholder={hint} autoFocus={auto} onChange={e => set(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) onEnter?.(); }}/></span>;
export const Range = ({value, set, min, max, label}: {value: number; set: (v: number) => void; min: number; max: number; label: string}) =>
  <input type="range" className="rng" aria-label={label} min={min} max={max} value={value} style={{'--p': (value - min) / (max - min) * 100 + '%'} as React.CSSProperties} onChange={e => set(+e.target.value)}/>;

export const Row = ({label, hint, id, children}: {label: string; hint?: string; id?: string; children: ReactNode}) => <div className="row2" id={id}><span>{label}{hint && <small>{hint}</small>}</span>{children}</div>;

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
  return <Out><div className="pop-menu" data-ui role="menu" ref={box} style={{left: pos.x, top: pos.y}}>{items.map((m, i) => m === '-' ? <hr key={i}/> :
    <button type="button" role="menuitem" key={i} className={m.bad ? 'bad' : ''} onClick={() => { close(); m.run(); }}><I of={m.icon}/>{m.text}{m.hint && <small>{m.hint}</small>}</button>)}</div></Out>;
}
/** 弹窗。wide 用来放列表；按 Esc 或点外面关闭 */
export function Sheet({title, close, children, wide}: {title: string; close: () => void; children: ReactNode; wide?: boolean}) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => { const back = document.activeElement as HTMLElement | null, k = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } }; addEventListener('keydown', k, true); if (!box.current!.contains(document.activeElement)) box.current!.querySelector<HTMLElement>('[data-first],input,button')?.focus({preventScroll: true}); return () => { removeEventListener('keydown', k, true); back?.focus?.({preventScroll: true}); }; }, []);
  return <Out><div className="veil" data-ui onPointerDown={e => { if (e.target === e.currentTarget) close(); }}><div className={'dlg' + (wide ? ' wide' : '')} role="dialog" aria-modal="true" aria-label={title} ref={box}><h2>{title}</h2>{children}</div></div></Out>;
}
export function Dialog({title, text, yes, no = '取消', run, close, bad}: {title: string; text: string; yes: string; no?: string; run: () => void; close: () => void; bad?: boolean}) {
  return <Sheet title={title} close={close}><p>{text}</p><footer><Btn onClick={close} id="dlg-no">{no}</Btn><Btn kind={bad ? 'bad' : 'primary'} id="dlg-yes" onClick={() => { close(); run(); }}>{yes}</Btn></footer></Sheet>;
}
let list: {id: number; text: string; bad: boolean}[] = [], tid = 0; const subs = new Set<() => void>();
const put = (l: typeof list) => { list = l; subs.forEach(f => f()); };
export const toast = (text: string, bad = false) => { const id = ++tid; put([...list.filter(x => x.text !== text).slice(-2), {id, text, bad}]); setTimeout(() => put(list.filter(x => x.id !== id)), bad ? 5200 : 2600); };
export const Toasts = () => { const l = useSyncExternalStore(f => { subs.add(f); return () => { subs.delete(f); }; }, () => list); return <div className="toasts" role="status">{l.map(t => <div className={'toast' + (t.bad ? ' bad' : '')} key={t.id}><I of={t.bad ? CircleAlert : Check}/>{t.text}</div>)}</div>; };
