import {useCallback, useEffect, useLayoutEffect, useRef, useState, type PointerEvent as PE} from 'react';
import {CircleHelp, Copy, Flag, Hand, Heart, Map as MapIcon, Maximize, Minus, MousePointer2, Plus, Redo2, RotateCcw, Scissors, Trash2, TrendingDown, TrendingUp, Undo2, X as Cross} from 'lucide-react';
import {Btn, Dialog, I, Ico, Menu, Num, Range, Seg, Switch, Text, toast, type Item} from './kit';
import {Glass} from './glass';
import {useSim} from './sim';

/** 操作方式照本机的无限画布：滚轮缩放、空格或中键平移、空白处框选、⊕ 拖线、双击新建、右键菜单、小地图。
    多出来的一条规则：卡片的左右位置就是好感值，对着顶部的标尺。 */
type Kind = 'rise' | 'fall' | 'end';
type Card = {id: string; kind: Kind; x: number; y: number; title: string; opts: [string, number][]; again: boolean; len: 'all' | '60' | '120'};
type Wire = {id: string; from: string; o: number; to: string};
type Doc = {cards: Card[]; wires: Wire[]};
type View = {x: number; y: number; k: number};
type P = {x: number; y: number};
const PX = 13, CW = 212, HEAD = 42, ROW = 31, RULE = 34;
const high = (c: Card) => c.kind === 'end' ? 58 : HEAD + c.opts.length * ROW + 8;
const val = (x: number) => Math.max(0, Math.min(100, Math.round((x + CW / 2) / PX)));
const at = (v: number) => v * PX - CW / 2;
const card = (id: string, kind: Kind, x: number, y: number, title: string, opts: [string, number][] = [], again = false): Card => ({id, kind, x, y, title, opts, again, len: 'all'});
const seed: Doc = {
  cards: [card('a', 'rise', at(20), 90, '晚饭吃什么？', [['吃火锅', 5], ['随便', -3]]), card('b', 'rise', at(60), 60, '今晚想去哪里？', [['去看烟花', 5], ['在家看电影', -3]], true),
    card('c', 'fall', at(38), 290, '要不要道歉？', [['马上道歉', 8], ['先冷静', -5]]), card('x', 'end', at(84), 84, '好结局'), card('z', 'end', at(84), 312, '普通结局')],
  wires: [{id: '1', from: 'a', o: 0, to: 'b'}, {id: '2', from: 'a', o: 1, to: 'c'}, {id: '3', from: 'b', o: 0, to: 'x'}, {id: '4', from: 'c', o: 0, to: 'z'}],
};
const outAt = (c: Card, o: number): P => ({x: c.x + CW, y: c.y + HEAD + ROW * o + ROW / 2});
const inAt = (c: Card): P => ({x: c.x, y: c.y + HEAD / 2});
const bend = (a: P, b: P) => Math.max(46, Math.min(260, Math.abs(b.x - a.x) * .52 + Math.abs(b.y - a.y) * .04));
const curve = (a: P, b: P) => { const c = bend(a, b); return `M${a.x} ${a.y}C${a.x + c} ${a.y} ${b.x - c} ${b.y} ${b.x} ${b.y}`; };
const back = (a: P, b: P) => { const c = bend(a, b); return `M${b.x} ${b.y}C${b.x - c} ${b.y} ${a.x + c} ${a.y} ${a.x} ${a.y}`; };
const mid = (a: P, b: P): P => ({x: (a.x + b.x) / 2, y: (a.y + b.y) / 2});
const signed = (n: number) => (n > 0 ? '+' : n < 0 ? '−' : '') + Math.abs(n);
let uid = 10;
type Drag = {k: 'pan'; p: P; v: View; moved: number; touch: boolean} | {k: 'move'; p: P; ids: string[]; from: Map<string, P>; moved: boolean; id: string}
  | {k: 'box'; a: P; b: P; base: string[]} | {k: 'wire'; from: string; o: number; start: P; p: P; over: string};

export function Timeline() {
  const [doc, setDoc] = useState<Doc>(seed), [view, setView] = useState<View>({x: 0, y: 0, k: 1}), [sel, setSel] = useState<string[]>([]);
  const [drag, setDrag] = useState<Drag | null>(null), [hand, setHand] = useState(false), [space, setSpace] = useState(false), [map, setMap] = useState(true), [help, setHelp] = useState(false);
  const [menu, setMenu] = useState<{at: P; items: Item[]; wire?: {from: string; o: number; p: P}} | null>(null), [ask, setAsk] = useState<string[] | null>(null), [hot, setHot] = useState(''), [cut, setCut] = useState<Wire[]>([]), [size, setSize] = useState({w: 1000, h: 600});
  const root = useRef<HTMLDivElement>(null), past = useRef<Doc[]>([]), next = useRef<Doc[]>([]), glide = useRef(0), leave = useRef(0), touch = useRef(new Map<number, P>()), pinch = useRef<{d: number; m: P} | null>(null);
  const live = useRef({doc, view, sel, drag, size}); live.current = {doc, view, sel, drag, size};
  const sim = useSim(), by = (id: string) => doc.cards.find(c => c.id === id);

  const keep = () => { past.current = [...past.current.slice(-60), live.current.doc]; next.current = []; };
  const edit = (f: (d: Doc) => Doc) => { keep(); setDoc(f); };
  const undo = () => { const d = past.current.pop(); if (d) { next.current.push(live.current.doc); setDoc(d); setSel([]); } };
  const redo = () => { const d = next.current.pop(); if (d) { past.current.push(live.current.doc); setDoc(d); setSel([]); } };
  const fix = (id: string, p: Partial<Card>) => edit(d => ({...d, cards: d.cards.map(c => c.id === id ? {...c, ...p} : c)}));

  // ---- 画面 ----
  const local = (e: {clientX: number; clientY: number}): P => { const r = root.current!.getBoundingClientRect(); return {x: e.clientX - r.left, y: e.clientY - r.top}; };
  const world = (p: P, v = live.current.view): P => ({x: (p.x - v.x) / v.k, y: (p.y - v.y) / v.k});
  const zoomed = (v: View, k: number, p: P): View => { k = Math.max(.25, Math.min(2.5, k)); const w = world(p, v); return {x: p.x - w.x * k, y: p.y - w.y * k, k}; };
  const go = useCallback((to: View) => {
    cancelAnimationFrame(glide.current);
    const from = live.current.view, t0 = performance.now(), ms = matchMedia('(prefers-reduced-motion:reduce)').matches ? 1 : 320;
    const step = (t: number) => { const q = Math.min(1, (t - t0) / ms), e = 1 - (1 - q) ** 4; setView({x: from.x + (to.x - from.x) * e, y: from.y + (to.y - from.y) * e, k: from.k + (to.k - from.k) * e}); if (q < 1) glide.current = requestAnimationFrame(step); };
    glide.current = requestAnimationFrame(step);
  }, []);
  const bounds = (cs = live.current.doc.cards) => { const x = Math.min(...cs.map(c => c.x)), y = Math.min(...cs.map(c => c.y)); return {x, y, w: Math.max(...cs.map(c => c.x + CW)) - x, h: Math.max(...cs.map(c => c.y + high(c))) - y}; };
  const fitted = (s = live.current.size): View => {
    if (!live.current.doc.cards.length) return {x: 80, y: 80, k: 1};
    const b = bounds(), small = s.w < 700, l = small ? 60 : 84, r = small ? 20 : 60, t = RULE + 40, d = small ? 74 : 130, k = Math.max(.25, Math.min(1.1, (s.w - l - r) / b.w, (s.h - t - d) / b.h));
    return {k, x: l + (s.w - l - r - b.w * k) / 2 - b.x * k, y: t + (s.h - t - d - b.h * k) / 2 - b.y * k};
  };
  useLayoutEffect(() => {
    const el = root.current!; let once = false;
    const ro = new ResizeObserver(() => { const s = {w: el.clientWidth, h: el.clientHeight}; setSize(s); if (!once && s.w) { once = true; const f = fitted(s), b = bounds(); setView(s.w < 700 ? {k: .72, x: 72 - b.x * .72, y: RULE + 70 - b.y * .72} : f); } });
    ro.observe(el); return () => { ro.disconnect(); cancelAnimationFrame(glide.current); };
  }, []);
  useEffect(() => {
    const el = root.current!;
    const wheel = (e: WheelEvent) => {
      if ((e.target as Element).closest('.insp')) return;
      e.preventDefault(); if (live.current.drag) return; cancelAnimationFrame(glide.current);
      const f = e.deltaMode === 1 ? 16 : 1, p = local(e); setView(v => zoomed(v, v.k * Math.exp(-Math.max(-180, Math.min(180, e.deltaY * f)) * .0027), p));
    };
    const typing = () => /INPUT|TEXTAREA/.test(document.activeElement?.tagName ?? '') && (document.activeElement as HTMLInputElement).type !== 'range';
    const down = (e: KeyboardEvent) => {
      if (typing()) return;
      const m = e.metaKey || e.ctrlKey, k = e.key.toLowerCase(), {sel, doc} = live.current;
      if (e.code === 'Space') { e.preventDefault(); setSpace(true); }
      else if (m && k === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); }
      else if (m && k === 'a') { e.preventDefault(); setSel(doc.cards.map(c => c.id)); }
      else if (m && k === 'd') { e.preventDefault(); twin(sel); }
      else if ((k === 'delete' || k === 'backspace') && sel.length) { e.preventDefault(); remove(sel); }
      else if (k === 'escape') { setSel([]); setHelp(false); }
      else if (!m && k === 'f') go(fitted()); else if (!m && k === 'v') setHand(false); else if (!m && k === 'h') setHand(true);
    };
    const up = (e: KeyboardEvent) => { if (e.code === 'Space') setSpace(false); };
    el.addEventListener('wheel', wheel, {passive: false}); addEventListener('keydown', down); addEventListener('keyup', up);
    return () => { el.removeEventListener('wheel', wheel); removeEventListener('keydown', down); removeEventListener('keyup', up); };
  }, []);

  // ---- 改内容 ----
  const make = (kind: Kind, p: P, from?: {id: string; o: number}) => {
    const id = 'n' + ++uid, c = card(id, kind, 0, p.y, kind === 'end' ? '新结局' : '新问题', kind === 'end' ? [] : [['选项一', 5], ['选项二', -3]]);
    c.x = kind === 'end' ? p.x : at(val(p.x));
    edit(d => ({cards: [...d.cards, c], wires: from ? [...d.wires.filter(w => !(w.from === from.id && w.o === from.o)), {id: 'w' + ++uid, from: from.id, o: from.o, to: id}] : d.wires}));
    setSel([id]);
  };
  const kinds = (p: P, from?: {id: string; o: number}): Item[] => [{icon: TrendingUp, text: '涨到就弹', run: () => make('rise', p, from)}, {icon: TrendingDown, text: '跌到就弹', run: () => make('fall', p, from)}, {icon: Flag, text: '结局', run: () => make('end', p, from)}];
  const remove = (ids: string[]) => { edit(d => ({cards: d.cards.filter(c => !ids.includes(c.id)), wires: d.wires.filter(w => !ids.includes(w.from) && !ids.includes(w.to))})); setSel([]); toast(ids.length > 1 ? `已删除 ${ids.length} 张` : '已删除'); };
  const twin = (ids: string[]) => { const made = live.current.doc.cards.filter(c => ids.includes(c.id)).map(c => ({...c, id: 'n' + ++uid, x: c.x + PX * 3, y: c.y + 40})); if (!made.length) return; edit(d => ({...d, cards: [...d.cards, ...made]})); setSel(made.map(c => c.id)); };
  const snip = (w: Wire) => { edit(d => ({...d, wires: d.wires.filter(x => x.id !== w.id)})); setHot(''); setCut(l => [...l, w]); setTimeout(() => setCut(l => l.filter(x => x.id !== w.id)), 420); };

  // ---- 鼠标和手指 ----
  const down = (e: PE) => {
    const t = e.target as Element; if (t.closest('[data-ui]')) return;
    if (e.pointerType === 'touch') { touch.current.set(e.pointerId, local(e)); if (touch.current.size === 2) { const [a, b] = [...touch.current.values()]; pinch.current = {d: Math.hypot(a.x - b.x, a.y - b.y), m: mid(a, b)}; setDrag(null); return; } }
    if (e.button === 2) return;
    cancelAnimationFrame(glide.current); (document.activeElement as HTMLElement)?.blur?.();
    const p = local(e), port = t.closest<HTMLElement>('[data-out]'), el = t.closest<HTMLElement>('[data-card]'), id = el?.dataset.card, add = e.shiftKey || e.metaKey || e.ctrlKey;
    root.current!.setPointerCapture(e.pointerId);
    if (e.button === 1 || hand || space || (e.pointerType === 'touch' && !el)) setDrag({k: 'pan', p, v: view, moved: 0, touch: e.pointerType === 'touch'});
    else if (port && id) setDrag({k: 'wire', from: id, o: +port.dataset.out!, start: p, p: world(p), over: ''});
    else if (id) {
      if (add) { setSel(s => s.includes(id) ? s.filter(x => x !== id) : [...s, id]); return; }
      const ids = sel.includes(id) ? sel : [id]; setSel(ids);
      setDrag({k: 'move', p, ids, id, moved: false, from: new Map(doc.cards.filter(c => ids.includes(c.id)).map(c => [c.id, {x: c.x, y: c.y}]))});
    } else { if (!add) setSel([]); setDrag({k: 'box', a: p, b: p, base: add ? sel : []}); }
  };
  const move = (e: PE) => {
    if (touch.current.has(e.pointerId)) {
      touch.current.set(e.pointerId, local(e));
      if (pinch.current && touch.current.size === 2) { const [a, b] = [...touch.current.values()], d = Math.hypot(a.x - b.x, a.y - b.y), m = mid(a, b), o = pinch.current; pinch.current = {d, m}; setView(v => zoomed({...v, x: v.x + m.x - o.m.x, y: v.y + m.y - o.m.y}, v.k * d / o.d, m)); return; }
    }
    const g = live.current.drag; if (!g) return; const p = local(e);
    if (g.k === 'pan') { const dx = p.x - g.p.x, dy = p.y - g.p.y; setView({...g.v, x: g.v.x + dx, y: g.v.y + dy}); g.moved = Math.max(g.moved, Math.hypot(dx, dy)); }
    if (g.k === 'move') {
      const dx = (p.x - g.p.x) / view.k, dy = (p.y - g.p.y) / view.k; if (!g.moved && Math.hypot(p.x - g.p.x, p.y - g.p.y) < 4) return;
      if (!g.moved) { keep(); setDrag({...g, moved: true}); }
      setDoc(d => ({...d, cards: d.cards.map(c => { const o = g.from.get(c.id); return o ? {...c, x: o.x + dx, y: o.y + dy} : c; })}));
    }
    if (g.k === 'box') {
      setDrag({...g, b: p}); const a = world({x: Math.min(g.a.x, p.x), y: Math.min(g.a.y, p.y)}), b = world({x: Math.max(g.a.x, p.x), y: Math.max(g.a.y, p.y)});
      setSel([...new Set([...g.base, ...doc.cards.filter(c => c.x < b.x && c.x + CW > a.x && c.y < b.y && c.y + high(c) > a.y).map(c => c.id)])]);
    }
    if (g.k === 'wire') { const hit = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>('[data-card]')?.dataset.card ?? ''; setDrag({...g, p: world(p), over: hit === g.from ? '' : hit}); }
  };
  const up = (e: PE) => {
    touch.current.delete(e.pointerId); if (touch.current.size < 2) pinch.current = null;
    const g = live.current.drag; if (!g) return; setDrag(null);
    if (g.k === 'pan' && g.touch && g.moved < 6) setSel([]);
    if (g.k === 'move' && g.moved) setDoc(d => ({...d, cards: d.cards.map(c => g.from.has(c.id) && c.kind !== 'end' ? {...c, x: at(val(c.x))} : c)}));
    if (g.k === 'move' && !g.moved && g.ids.length > 1) setSel([g.id]);
    if (g.k === 'wire') {
      const p = local(e), port = {id: g.from, o: g.o};
      if (g.over) { const to = g.over; edit(d => ({...d, wires: [...d.wires.filter(w => !(w.from === g.from && w.o === g.o)), {id: 'w' + ++uid, from: g.from, o: g.o, to}]})); toast('已连上'); }
      else { const click = Math.hypot(p.x - g.start.x, p.y - g.start.y) < 6, w = click ? {x: by(g.from)!.x + CW + 90, y: by(g.from)!.y + g.o * 90} : {x: world(p).x, y: world(p).y - HEAD / 2}; setMenu({at: {x: e.clientX + 6, y: e.clientY + 6}, items: kinds(w, port), wire: click ? undefined : {from: g.from, o: g.o, p: world(p)}}); }
    }
  };
  const context = (e: React.MouseEvent) => {
    e.preventDefault(); const t = e.target as Element; if (t.closest('[data-ui]')) return;
    const id = t.closest<HTMLElement>('[data-card]')?.dataset.card, p = world(local(e)), here = {x: e.clientX, y: e.clientY};
    if (!id) return setMenu({at: here, items: [...kinds({x: p.x - CW / 2, y: p.y}), '-', {icon: Maximize, text: '看全部', hint: 'F', run: () => go(fitted())}]});
    const ids = sel.includes(id) ? sel : [id]; setSel(ids);
    setMenu({at: here, items: [{icon: Copy, text: '复制', hint: '⌘D', run: () => twin(ids)}, '-', {icon: Trash2, text: '删除', bad: true, run: () => setAsk(ids)}]});
  };
  const twice = (e: React.MouseEvent) => { const t = e.target as Element; if (t.closest('[data-ui],[data-card]')) return; const p = world(local(e)); make('rise', {x: p.x - CW / 2, y: p.y - 40}); };

  // ---- 画出来 ----
  const one = sel.length === 1 && !(drag?.k === 'move' && drag.moved) ? by(sel[0]) : undefined;
  // 编辑面板打开时，如果盖住了选中的卡片，把画布往左让一让。
  useEffect(() => { if (!one || size.w < 900) return; const right = (one.x + CW) * view.k + view.x, room = size.w - 316; if (right > room) go({...view, x: view.x - (right - room)}); }, [one?.id]);
  const step = [5, 10, 20, 50].find(s => s * PX * view.k >= 46) ?? 50, ticks = Array.from({length: Math.floor(100 / step) + 1}, (_, i) => i * step);
  const show = (w: Wire) => { clearTimeout(leave.current); setHot(w.id); }, hide = () => { leave.current = window.setTimeout(() => setHot(''), 250); };
  const ends = (w: Wire): [P, P] | null => { const a = by(w.from), b = by(w.to); return a && b && w.o < a.opts.length ? [outAt(a, w.o), inAt(b)] : null; };
  const b = doc.cards.length ? bounds() : {x: 0, y: 0, w: 1, h: 1}, vw = size.w / view.k, vh = size.h / view.k, ms = Math.min(148 / Math.max(b.w + 140, vw * .72), 78 / Math.max(b.h + 140, vh * .72)), mx = 82 - (b.x + b.w / 2) * ms, my = 47 - (b.y + b.h / 2) * ms;
  const seek = (e: PE) => { const r = e.currentTarget.getBoundingClientRect(), x = ((e.clientX - r.left) - mx) / ms, y = ((e.clientY - r.top) - my) / ms; cancelAnimationFrame(glide.current); setView(v => ({...v, x: size.w / 2 - x * v.k, y: size.h / 2 - y * v.k})); };
  const gap = 24 * view.k * (view.k < .5 ? 2 : 1), centre = {x: size.w / 2, y: size.h / 2}, sx = (v: number) => v * PX * view.k + view.x;

  return <div ref={root} className={'cv' + (drag?.k === 'pan' ? ' panning' : hand || space ? ' hand' : '') + (drag ? ' busy' : '')} tabIndex={-1} aria-label="时间线画布"
    onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onContextMenu={context} onDoubleClick={twice}
    style={{backgroundSize: `${gap}px ${gap}px`, backgroundPosition: `${view.x % gap}px ${view.y % gap}px`}}>
    <div className="now" aria-hidden style={{transform: `translateX(${sx(sim.aff)}px)`}}><b>{sim.aff}</b></div>
    <div className="world" style={{transform: `translate(${view.x}px,${view.y}px) scale(${view.k})`}}>
      <svg className="wires" width="1" height="1" aria-hidden>
        {doc.wires.map(w => { const e = ends(w); return e && <g key={w.id} className={(hot === w.id ? 'hot ' : '') + (sel.includes(w.from) || sel.includes(w.to) ? 'near' : '')}>
          <path className="hit" d={curve(...e)} onPointerEnter={() => !drag && show(w)} onPointerLeave={hide}/><path className="ln" d={curve(...e)}/><circle cx={e[1].x} cy={e[1].y} r="3.5"/></g>; })}
        {cut.map(w => { const e = ends(w); return e && <g key={'c' + w.id} className="cut"><path pathLength={1} d={curve(...e)}/><path pathLength={1} d={back(...e)}/></g>; })}
        {drag?.k === 'wire' && by(drag.from) && <path className="ln new" d={curve(outAt(by(drag.from)!, drag.o), drag.over ? inAt(by(drag.over)!) : drag.p)}/>}
        {menu?.wire && by(menu.wire.from) && <path className="ln new" d={curve(outAt(by(menu.wire.from)!, menu.wire.o), menu.wire.p)}/>}
      </svg>
      {doc.cards.map(c => <article key={c.id} data-card={c.id} tabIndex={0} aria-label={c.title} className={`card ${c.kind}${sel.includes(c.id) ? ' on' : ''}${drag?.k === 'wire' && drag.over === c.id ? ' take' : ''}${drag?.k === 'move' && drag.moved && drag.from.has(c.id) ? ' lift' : ''}`}
        onFocus={e => { if (e.currentTarget.matches(':focus-visible')) setSel([c.id]); }} style={{transform: `translate(${c.x}px,${c.y}px)`, width: CW, height: high(c)}}>
        <header>{c.kind === 'end' ? <I of={Heart}/> : <I of={c.kind === 'rise' ? TrendingUp : TrendingDown}/>}<b>{c.title}</b>{c.kind !== 'end' && <em>{c.again && <I of={RotateCcw} size={12}/>}{val(c.x)}</em>}</header>
        {c.kind !== 'end' && c.opts.map(([t, n], i) => <div className="row" key={i}><i>{i + 1}</i><span>{t}</span><em className={n > 0 ? 'up' : n < 0 ? 'dn' : ''}>{signed(n)}</em>
          <span className={'port' + (doc.wires.some(w => w.from === c.id && w.o === i) ? ' used' : '')} data-out={i} role="button" aria-label={`从选项 ${i + 1} 拉线`}><I of={Plus} size={12}/></span></div>)}
      </article>)}
      {doc.wires.filter(w => w.id === hot && !drag).map(w => { const e = ends(w); if (!e) return null; const m = mid(...e); return <div key={w.id} data-ui className="snip" style={{transform: `translate(${m.x}px,${m.y}px) scale(${1 / view.k})`}} onPointerEnter={() => show(w)} onPointerLeave={hide}><Glass bend={30}><button type="button" onClick={() => snip(w)}><I of={Scissors} size={14}/>剪断</button></Glass></div>; })}
    </div>

    <div className="rule" aria-hidden><span className="cap">好感</span>{ticks.map(t => <span key={t} style={{transform: `translateX(${sx(t)}px)`}}>{t}</span>)}
      {doc.cards.filter(c => c.kind !== 'end').map(c => <u key={c.id} className={c.kind + (sel.includes(c.id) ? ' on' : '')} style={{transform: `translateX(${sx((c.x + CW / 2) / PX)}px)`, height: sel.includes(c.id) ? Math.max(RULE, c.y * view.k + view.y) - RULE : 0}}>{sel.includes(c.id) && <b>{val(c.x)}</b>}</u>)}</div>
    {drag?.k === 'box' && <div className="lasso" style={{left: Math.min(drag.a.x, drag.b.x), top: Math.min(drag.a.y, drag.b.y), width: Math.abs(drag.a.x - drag.b.x), height: Math.abs(drag.a.y - drag.b.y)}}/>}
    {!doc.cards.length && <p className="blank">双击空白处，新建一个问题</p>}

    <div className="dockbar float" data-ui>
      <Ico icon={Plus} label="新建" side="right" id="tl-new" onClick={e => { const r = e.currentTarget.getBoundingClientRect(), p = world({x: size.w / 2 - 106, y: size.h / 2 - 50}); setMenu({at: {x: r.right + 8, y: r.top}, items: kinds(p)}); }}/><hr/>
      <Ico icon={MousePointer2} label="选择 V" side="right" on={!hand} onClick={() => setHand(false)}/><Ico icon={Hand} label="平移 H" side="right" on={hand} onClick={() => setHand(true)}/><hr/>
      <Ico icon={Undo2} label="退回" side="right" id="tl-undo" disabled={!past.current.length} onClick={undo}/><Ico icon={Redo2} label="重做" side="right" disabled={!next.current.length} onClick={redo}/>
    </div>
    <div className="navi" data-ui>
      {map && <svg className="mini float" viewBox="0 0 164 94" onPointerDown={e => { e.currentTarget.setPointerCapture(e.pointerId); seek(e); }} onPointerMove={e => { if (e.buttons) seek(e); }} aria-label="小地图，拖动可平移">
        {doc.cards.map(c => <rect key={c.id} className={c.kind + (sel.includes(c.id) ? ' on' : '')} x={mx + c.x * ms} y={my + c.y * ms} width={CW * ms} height={high(c) * ms} rx="1.5"/>)}<rect className="eye" x={mx - view.x / view.k * ms} y={my - view.y / view.k * ms} width={vw * ms} height={vh * ms} rx="2"/></svg>}
      <div className="belt float"><Ico icon={MapIcon} label="小地图" on={map} onClick={() => setMap(!map)}/><Ico icon={Maximize} label="看全部 F" id="tl-fit" onClick={() => go(fitted())}/>
        <Ico icon={Minus} label="缩小" onClick={() => go(zoomed(view, view.k / 1.25, centre))}/><Range label="缩放" min={25} max={250} value={Math.round(view.k * 100)} set={v => { cancelAnimationFrame(glide.current); setView(o => zoomed(o, v / 100, centre)); }}/><Ico icon={Plus} label="放大" onClick={() => go(zoomed(view, view.k * 1.25, centre))}/>
        <output>{Math.round(view.k * 100)}%</output><Ico icon={CircleHelp} label="怎么用" on={help} onClick={() => setHelp(!help)}/></div>
    </div>
    {help && <div className="help float" data-ui><Ico icon={Cross} label="关闭" side="down" onClick={() => setHelp(false)}/><dl>{[['滚轮', '放大缩小'], ['空格 + 拖', '移动画布'], ['空白处拖', '框选'], ['双击空白', '新建'], ['拖 ⊕', '连线'], ['指着线', '剪断'], ['右键', '更多']].map(([k, t]) => <div key={k}><dt>{k}</dt><dd>{t}</dd></div>)}</dl></div>}
    {sel.length > 1 && !drag && <div className="many float" data-ui><span>已选 {sel.length} 张</span><Ico icon={Copy} label="复制" side="down" onClick={() => twin(sel)}/><Ico icon={Trash2} label="删除" side="down" bad onClick={() => setAsk(sel)}/></div>}

    {one && <aside className="insp float" data-ui key={one.id}>
      <header><b>{one.kind === 'end' ? '结局' : '问题'}</b><Ico icon={Copy} label="复制" side="down" onClick={() => twin([one.id])}/><Ico icon={Trash2} label="删除" side="down" bad id="tl-del" onClick={() => setAsk([one.id])}/><Ico icon={Cross} label="关闭" side="down" onClick={() => setSel([])}/></header>
      {one.kind !== 'end' && <div className="ln2"><Seg label="什么时候弹" value={one.kind as 'rise' | 'fall'} set={k => fix(one.id, {kind: k})} options={[['rise', '涨到'], ['fall', '跌到']]}/><Num label="好感值" max={100} value={val(one.x)} set={v => fix(one.id, {x: at(v)})}/></div>}
      <label>{one.kind === 'end' ? '名字' : '问题'}<Text label="标题" value={one.title} set={v => fix(one.id, {title: v})}/></label>
      {one.opts.map(([t, n], i) => { const put = (o: [string, number]) => fix(one.id, {opts: one.opts.map((x, j) => j === i ? o : x)}); return <label key={i}>选项 {i + 1}<span className="ln2"><Text label={`选项 ${i + 1}`} value={t} set={v => put([v, n])}/><Num label={`选项 ${i + 1} 加减好感`} min={-100} max={100} value={n} set={v => put([t, v])}/></span></label>; })}
      {one.kind !== 'end' && <><label>投票时长<Seg label="投票时长" value={one.len} set={v => fix(one.id, {len: v})} options={[['all', '跟总设置'], ['60', '60 秒'], ['120', '2 分钟']]}/></label>
        <div className="tog"><span>掉下去再涨回来，再问一次</span><Switch label="再问一次" on={one.again} set={v => fix(one.id, {again: v})}/></div></>}
    </aside>}
    {menu && <Menu at={menu.at} items={menu.items} close={() => setMenu(null)}/>}
    {ask && <Dialog title={ask.length > 1 ? `删除这 ${ask.length} 张卡片？` : '删除这张卡片？'} text="连着的线也会一起剪断。删错了可以点“退回”。" yes="删除" run={() => remove(ask)} close={() => setAsk(null)}/>}
  </div>;
}
