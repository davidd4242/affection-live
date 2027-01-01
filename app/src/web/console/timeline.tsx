import {useEffect, useRef, useState, type PointerEvent as PE} from 'react';
import {Bell, CircleHelp, Copy, Flag, Hand, Heart, Lock, LockOpen, Map as MapIcon, Maximize, Minus, MousePointer2, Plus, Redo2, RotateCcw, Scissors, Trash2, TrendingDown, TrendingUp, Undo2, X as Cross} from 'lucide-react';
import type {Card, Option, Story, Wire} from '../../shared/types.ts';
import {fmtAff} from '../../shared/aff.ts';
import {LIMITS} from '../../shared/defaults.ts';
import {Btn, Dialog, I, Ico, Menu, Num, Range, Seg, Switch, Text, toast, type Item} from './kit';
import {Glass} from './glass';
import {atValue, back, bounds, clampV, curve, CW, ends as endsOf, fitTo, HEAD, high, mid, place, PX, RULE, signed, steps, useCanvas, valueAt, type P} from './canvas';
import {edit as send, get, useWorld} from './net';

/** 编排剧情的画布。操作照本机的无限画布：滚轮缩放、空格或中键平移、空白处框选、⊕ 拖线、双击新建、右键菜单、小地图。 */
type Kind = 'rise' | 'fall' | 'end';
type Drag = {k: 'pan'; p: P; from: P; moved: number; touch: boolean} | {k: 'move'; p: P; ids: string[]; id: string; d: P; moved: boolean}
  | {k: 'box'; a: P; b: P; base: string[]} | {k: 'wire'; from: string; o: 0 | 1; start: P; p: P; over: string};
/** 撤销记录按工程分开放，切到别的页面再回来还在 */
const history = new Map<string, {past: Story[]; next: Story[]; key: string}>();
let n = 0; const uid = (p: string) => p + Date.now().toString(36) + (++n).toString(36);
const typing = () => { const a = document.activeElement as HTMLInputElement | null; return !!a && /INPUT|TEXTAREA/.test(a.tagName) && a.type !== 'range'; };

export function Timeline() {
  const project = useWorld(w => w.project), run = useWorld(w => w.run), story = project.story;
  const [open, setOpen] = useState(false), locked = run.on && !open;
  const [sel, setSel] = useState<string[]>([]), [drag, setDrag] = useState<Drag | null>(null), [hand, setHand] = useState(false), [space, setSpace] = useState(false), [map, setMap] = useState(true), [help, setHelp] = useState(false);
  const [menu, setMenu] = useState<{at: P; items: Item[]; wire?: {from: string; o: 0 | 1; p: P}} | null>(null), [ask, setAsk] = useState<string[] | null>(null), [hot, setHot] = useState(''), [cut, setCut] = useState<{w: Wire; e: [P, P]}[]>([]);
  const root = useRef<HTMLDivElement>(null), leave = useRef(0), touch = useRef(new Map<number, P>()), pinch = useRef<{d: number; m: P} | null>(null);
  const live = useRef({sel, drag, locked}); live.current = {sel, drag, locked};
  const h = history.get(project.id) ?? (history.set(project.id, {past: [], next: [], key: ''}), history.get(project.id)!);
  const by = (id: string) => story.cards.find(c => c.id === id);

  const fitted = (s: {w: number; h: number}) => { const small = s.w < 700; return fitTo(bounds(get().project.story.cards, place), s, {l: small ? 60 : 84, r: small ? 20 : 60, t: RULE + 40, b: small ? 74 : 130, max: 1.1, min: small ? .6 : .25}); };
  const {view, size, put, go, world, local, zoomed} = useCanvas(root, fitted, () => !!live.current.drag);

  // ───── 改内容 ─────
  /** 连着改同一个地方（例如打字）只算一步，退回时不会一个字一个字退 */
  const edit = (f: (s: Story) => Story, key = '') => { const s = get().project.story; if (!key || key !== h.key) h.past = [...h.past.slice(-80), s]; h.key = key; h.next = []; send({story: f(s)}); };
  const undo = () => { const s = h.past.pop(); if (s) { h.next.push(get().project.story); h.key = ''; send({story: s}); setSel([]); } };
  const redo = () => { const s = h.next.pop(); if (s) { h.past.push(get().project.story); h.key = ''; send({story: s}); setSel([]); } };
  const fix = (id: string, p: Partial<Card>, key = '') => edit(s => ({...s, cards: s.cards.map(c => c.id === id ? {...c, ...p} : c)}), key && id + key);
  const link = (s: Story, from: string, option: 0 | 1, to: string): Wire[] => s.wires.some(w => w.from === from && w.option === option && w.to === to) ? s.wires : [...s.wires, {id: uid('w'), from, option, to}];
  const make = (kind: Kind, p: P, from?: {id: string; o: 0 | 1}) => {
    if (story.cards.length >= LIMITS.cards) return toast('卡片太多了，先删掉一些', true);
    const id = uid('c'), end = kind === 'end';
    const c: Card = {id, kind: end ? 'end' : 'ask', when: end ? 'now' : kind, value: valueAt(p.x), x: Math.round(p.x), y: Math.round(p.y), title: end ? '新结局' : '新问题', note: '', options: end ? [] : [{text: '选项一', delta: 5}, {text: '选项二', delta: -3}], again: false, seconds: 0};
    edit(s => ({...s, cards: [...s.cards, c], wires: from ? link(s, from.id, from.o, id) : s.wires})); setSel([id]);
  };
  const kinds = (p: P, from?: {id: string; o: 0 | 1}): Item[] => [{icon: TrendingUp, text: '涨到就弹', run: () => make('rise', p, from)}, {icon: TrendingDown, text: '跌到就弹', run: () => make('fall', p, from)}, {icon: Flag, text: '结局', run: () => make('end', p, from)}];
  const remove = (ids: string[]) => { edit(s => ({...s, cards: s.cards.filter(c => !ids.includes(c.id)), wires: s.wires.filter(w => !ids.includes(w.from) && !ids.includes(w.to))})); setSel([]); toast(ids.length > 1 ? `已删除 ${ids.length} 张` : '已删除'); };
  const twin = (ids: string[]) => { const made = get().project.story.cards.filter(c => ids.includes(c.id)).map(c => ({...c, id: uid('c'), x: c.x + PX * 3, value: clampV(c.value + 3), y: c.y + 40})); if (!made.length) return; edit(s => ({...s, cards: [...s.cards, ...made]})); setSel(made.map(c => c.id)); };
  const snip = (w: Wire) => { const e = endsOf(story, w, at); edit(s => ({...s, wires: s.wires.filter(x => x.id !== w.id)})); setHot(''); if (e) { setCut(l => [...l, {w, e}]); setTimeout(() => setCut(l => l.filter(x => x.w.id !== w.id)), 420); } };

  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (typing() || document.querySelector('.veil')) return;
      const m = e.metaKey || e.ctrlKey, k = e.key.toLowerCase(), {sel, locked} = live.current;
      if (e.code === 'Space' && !(document.activeElement instanceof HTMLButtonElement)) { e.preventDefault(); setSpace(true); }
      else if (k === 'escape') { setSel([]); setHelp(false); }
      else if (!m && k === 'f') go(fitted({w: root.current!.clientWidth, h: root.current!.clientHeight})); else if (!m && k === 'v') setHand(false); else if (!m && k === 'h') setHand(true);
      else if (locked) return;
      else if (m && k === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); }
      else if (e.ctrlKey && k === 'y') { e.preventDefault(); redo(); }
      else if (m && k === 'a') { e.preventDefault(); setSel(get().project.story.cards.map(c => c.id)); }
      else if (m && k === 'd') { e.preventDefault(); twin(sel); }
      else if ((k === 'delete' || k === 'backspace') && sel.length) { e.preventDefault(); remove(sel); }
    };
    const up = (e: KeyboardEvent) => { if (e.code === 'Space') setSpace(false); };
    addEventListener('keydown', down); addEventListener('keyup', up);
    return () => { removeEventListener('keydown', down); removeEventListener('keyup', up); };
  }, [project.id]);
  useEffect(() => { setSel([]); if (size.w) go(fitted(size)); }, [project.id]);
  useEffect(() => { if (locked) setSel([]); }, [locked]);
  useEffect(() => {
    const onGuide = (ev: Event) => {
      const d = (ev as CustomEvent<{sel?: string[]; fit?: boolean}>).detail ?? {};
      if (d.sel !== undefined) setSel(d.sel);
      if (d.fit && root.current) go(fitted({w: root.current.clientWidth, h: root.current.clientHeight}));
    };
    addEventListener('tl-guide', onGuide);
    return () => removeEventListener('tl-guide', onGuide);
  }, [project.id]);

  // ───── 鼠标和手指 ─────
  const down = (e: PE) => {
    const t = e.target as Element; if (t.closest('[data-ui]')) return;
    if (e.pointerType === 'touch') { touch.current.set(e.pointerId, local(e)); if (touch.current.size === 2) { const [a, b] = [...touch.current.values()]; pinch.current = {d: Math.hypot(a.x - b.x, a.y - b.y), m: mid(a, b)}; setDrag(null); return; } }
    if (e.button === 2) return;
    put(v => v); (document.activeElement as HTMLElement)?.blur?.();
    const p = local(e), port = t.closest<HTMLElement>('[data-out]'), id = t.closest<HTMLElement>('[data-card]')?.dataset.card, add = e.shiftKey || e.metaKey || e.ctrlKey;
    root.current!.setPointerCapture(e.pointerId);
    if (e.button === 1 || hand || space || locked || (e.pointerType === 'touch' && !id)) setDrag({k: 'pan', p, from: {x: view.x, y: view.y}, moved: 0, touch: true});
    else if (port && id) setDrag({k: 'wire', from: id, o: +port.dataset.out! as 0 | 1, start: p, p: world(p), over: ''});
    else if (id) {
      if (add) return setSel(s => s.includes(id) ? s.filter(x => x !== id) : [...s, id]);
      const ids = sel.includes(id) ? sel : [id]; setSel(ids); setDrag({k: 'move', p, ids, id, d: {x: 0, y: 0}, moved: false});
    } else { if (!add) setSel([]); setDrag({k: 'box', a: p, b: p, base: add ? sel : []}); }
  };
  const move = (e: PE) => {
    if (touch.current.has(e.pointerId)) {
      touch.current.set(e.pointerId, local(e));
      if (pinch.current && touch.current.size === 2) { const [a, b] = [...touch.current.values()], d = Math.hypot(a.x - b.x, a.y - b.y), m = mid(a, b), o = pinch.current; pinch.current = {d, m}; put(v => zoomed({...v, x: v.x + m.x - o.m.x, y: v.y + m.y - o.m.y}, v.k * d / o.d, m)); return; }
    }
    const g = live.current.drag; if (!g) return; const p = local(e);
    if (g.k === 'pan') { put(v => ({...v, x: g.from.x + p.x - g.p.x, y: g.from.y + p.y - g.p.y})); g.moved = Math.max(g.moved, Math.hypot(p.x - g.p.x, p.y - g.p.y)); }
    if (g.k === 'move' && (g.moved || Math.hypot(p.x - g.p.x, p.y - g.p.y) >= 4)) setDrag({...g, moved: true, d: {x: (p.x - g.p.x) / view.k, y: (p.y - g.p.y) / view.k}});
    if (g.k === 'box') {
      setDrag({...g, b: p}); const a = world({x: Math.min(g.a.x, p.x), y: Math.min(g.a.y, p.y)}), b = world({x: Math.max(g.a.x, p.x), y: Math.max(g.a.y, p.y)});
      setSel([...new Set([...g.base, ...story.cards.filter(c => { const q = place(c); return q.x < b.x && q.x + CW > a.x && q.y < b.y && q.y + high(c) > a.y; }).map(c => c.id)])]);
    }
    if (g.k === 'wire') { const hit = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>('[data-card]')?.dataset.card ?? ''; setDrag({...g, p: world(p), over: hit === g.from ? '' : hit}); }
  };
  const up = (e: PE) => {
    touch.current.delete(e.pointerId); if (touch.current.size < 2) pinch.current = null;
    const g = live.current.drag; if (!g) return; setDrag(null);
    if (g.k === 'pan' && g.moved < 4 && !locked) setSel([]);
    if (g.k === 'move' && g.moved) edit(s => ({...s, cards: s.cards.map(c => { if (!g.ids.includes(c.id)) return c; const q = place(c), x = q.x + g.d.x; return {...c, x: Math.round(x), y: Math.round(q.y + g.d.y), value: c.when === 'now' ? c.value : valueAt(x)}; })}));
    if (g.k === 'move' && !g.moved && g.ids.length > 1) setSel([g.id]);
    if (g.k === 'wire') {
      const p = local(e), port = {id: g.from, o: g.o}, from = by(g.from); if (!from) return;
      if (g.over) { const to = g.over; if (link(story, g.from, g.o, to) === story.wires) return toast('这条线已经有了'); edit(s => ({...s, wires: link(s, g.from, g.o, to)})); toast('已连上'); }
      else { const click = Math.hypot(p.x - g.start.x, p.y - g.start.y) < 6, w = click ? {x: place(from).x + CW + 90, y: from.y + g.o * 90} : {x: world(p).x, y: world(p).y - HEAD / 2}; setMenu({at: {x: e.clientX + 6, y: e.clientY + 6}, items: kinds(w, port), wire: click ? undefined : {from: g.from, o: g.o, p: world(p)}}); }
    }
  };
  const context = (e: React.MouseEvent) => {
    e.preventDefault(); const t = e.target as Element; if (t.closest('[data-ui]') || locked) return;
    const id = t.closest<HTMLElement>('[data-card]')?.dataset.card, p = world(local(e)), here = {x: e.clientX, y: e.clientY};
    if (!id) return setMenu({at: here, items: [...kinds({x: p.x - CW / 2, y: p.y}), '-', {icon: Maximize, text: '看全部', hint: 'F', run: () => go(fitted(size))}]});
    const ids = sel.includes(id) ? sel : [id]; setSel(ids);
    setMenu({at: here, items: [{icon: Copy, text: '复制', hint: '⌘D', run: () => twin(ids)}, '-', {icon: Trash2, text: '删除', bad: true, run: () => setAsk(ids)}]});
  };
  const twice = (e: React.MouseEvent) => { const t = e.target as Element; if (locked || t.closest('[data-ui],[data-card]')) return; const p = world(local(e)); make('rise', {x: p.x - CW / 2, y: p.y - 40}); };

  // ───── 画出来 ─────
  const lifted = drag?.k === 'move' && drag.moved ? drag : null;
  const at = (c: Card): P => { const q = place(c); return lifted?.ids.includes(c.id) ? {x: q.x + lifted.d.x, y: q.y + lifted.d.y} : q; };
  const num = (c: Card) => c.when === 'now' ? null : lifted?.ids.includes(c.id) ? valueAt(at(c).x) : c.value;
  const one = sel.length === 1 && !lifted && !locked ? by(sel[0]) : undefined;
  // 编辑面板打开时，如果盖住了选中的卡片，把画布往左让一让。
  useEffect(() => { if (!one || size.w < 900) return; const right = (place(one).x + CW) * view.k + view.x, room = size.w - 316; if (right > room) go({...view, x: view.x - (right - room)}); }, [one?.id]);
  const show = (w: Wire) => { clearTimeout(leave.current); setHot(w.id); }, hide = () => { leave.current = window.setTimeout(() => setHot(''), 250); };
  const b = bounds(story.cards, at), vw = size.w / view.k, vh = size.h / view.k, ms = Math.min(148 / Math.max(b.w + 140, vw * .72), 78 / Math.max(b.h + 140, vh * .72)), mx = 82 - (b.x + b.w / 2) * ms, my = 47 - (b.y + b.h / 2) * ms;
  const seek = (e: PE) => { const r = e.currentTarget.getBoundingClientRect(), x = ((e.clientX - r.left) - mx) / ms, y = ((e.clientY - r.top) - my) / ms; put(v => ({...v, x: size.w / 2 - x * v.k, y: size.h / 2 - y * v.k})); };
  const gap = 24 * view.k * (view.k < .5 ? 2 : 1), centre = {x: size.w / 2, y: size.h / 2}, sx = (v: number) => v * PX * view.k + view.x;
  const wireFrom = (id: string, o: 0 | 1, to: P) => { const c = by(id); if (!c) return ''; const p = at(c); return curve({x: p.x + CW, y: p.y + HEAD + 31 * o + 19.5}, to); };
  const entry = (id: string) => { const p = at(by(id)!); return {x: p.x, y: p.y + HEAD / 2}; };

  return <div ref={root} className={'cv' + (drag?.k === 'pan' ? ' panning' : hand || space || locked ? ' hand' : '') + (drag ? ' busy' : '') + (locked ? ' locked' : '')} tabIndex={-1} aria-label="时间线画布"
    onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onContextMenu={context} onDoubleClick={twice}
    style={{backgroundSize: `${gap}px ${gap}px`, backgroundPosition: `${view.x % gap}px ${view.y % gap}px`}}>
    <div className="now" aria-hidden style={{transform: `translateX(${sx(run.aff)}px)`}}><b>{fmtAff(run.aff)}</b></div>
    <div className="world" style={{transform: `translate(${view.x}px,${view.y}px) scale(${view.k})`}}>
      <svg className="wires" width="1" height="1" aria-hidden>
        {story.wires.map(w => { const e = endsOf(story, w, at); return e && <g key={w.id} data-wire={w.id} className={(hot === w.id ? 'hot ' : '') + (sel.includes(w.from) || sel.includes(w.to) ? 'near' : '')}>
          <path className="hit" d={curve(...e)} onPointerEnter={() => !drag && !locked && show(w)} onPointerLeave={hide}/><path className="ln" d={curve(...e)}/><circle cx={e[1].x} cy={e[1].y} r="3.5"/></g>; })}
        {cut.map(({w, e}) => <g key={'c' + w.id} className="cut"><path pathLength={1} d={curve(...e)}/><path pathLength={1} d={back(...e)}/></g>)}
        {drag?.k === 'wire' && by(drag.from) && <path className="ln new" d={wireFrom(drag.from, drag.o, drag.over && by(drag.over) ? entry(drag.over) : drag.p)}/>}
        {menu?.wire && by(menu.wire.from) && <path className="ln new" d={wireFrom(menu.wire.from, menu.wire.o, menu.wire.p)}/>}
      </svg>
      {story.cards.map(c => { const q = at(c); return <article key={c.id} data-card={c.id} tabIndex={0} aria-label={c.title} className={`card ${c.kind === 'end' ? 'end' : c.when}${sel.includes(c.id) ? ' on' : ''}${drag?.k === 'wire' && drag.over === c.id ? ' take' : ''}${lifted?.ids.includes(c.id) ? ' lift' : ''}`}
        onFocus={e => { if (!locked && e.currentTarget.matches(':focus-visible')) setSel([c.id]); }} style={{transform: `translate(${q.x}px,${q.y}px)`, width: CW, height: high(c)}}>
        <header><I of={c.kind === 'end' ? Heart : c.when === 'rise' ? TrendingUp : TrendingDown}/><b>{c.title || '没写名字'}</b><em>{c.note && <I of={Bell} size={12}/>}{c.again && <I of={RotateCcw} size={12}/>}{num(c)}</em></header>
        {c.options.map((o, i) => <div className="row" key={i}><i>{i + 1}</i><span>{o.text || '没写'}</span><em className={o.delta > 0 ? 'up' : o.delta < 0 ? 'dn' : ''}>{signed(o.delta)}</em>
          <span className={'port' + (story.wires.some(w => w.from === c.id && w.option === i) ? ' used' : '')} data-out={i} role="button" aria-label={`从选项 ${i + 1} 拉线`}><I of={Plus} size={12}/></span></div>)}
      </article>; })}
      {story.wires.filter(w => w.id === hot && !drag && !locked).map(w => { const e = endsOf(story, w, at); if (!e) return null; const m = mid(...e); return <div key={w.id} data-ui className="snip" style={{transform: `translate(${m.x}px,${m.y}px) scale(${1 / view.k})`}} onPointerEnter={() => show(w)} onPointerLeave={hide}><Glass bend={30}><button type="button" onClick={() => snip(w)}><I of={Scissors} size={14}/>剪断</button></Glass></div>; })}
    </div>

    <div className="rule" aria-hidden><span className="cap">好感</span>{steps(view.k).map(t => <span key={t} style={{transform: `translateX(${sx(t)}px)`}}>{t}</span>)}
      {story.cards.filter(c => c.when !== 'now').map(c => <u key={c.id} className={c.when + (sel.includes(c.id) ? ' on' : '')} style={{transform: `translateX(${sx((at(c).x + CW / 2) / PX)}px)`, height: sel.includes(c.id) ? Math.max(RULE, at(c).y * view.k + view.y) - RULE : 0}}>{sel.includes(c.id) && <b>{num(c)}</b>}</u>)}</div>
    {drag?.k === 'box' && <div className="lasso" style={{left: Math.min(drag.a.x, drag.b.x), top: Math.min(drag.a.y, drag.b.y), width: Math.abs(drag.a.x - drag.b.x), height: Math.abs(drag.a.y - drag.b.y)}}/>}
    {!story.cards.length && <p className="blank">双击空白处，新建一个问题</p>}

    {!locked && <div className="dockbar float" data-ui>
      <Ico icon={Plus} label="新建" side="right" id="tl-new" onClick={e => { const r = e.currentTarget.getBoundingClientRect(), p = world({x: size.w / 2 - 106, y: size.h / 2 - 50}); setMenu({at: {x: r.right + 8, y: r.top}, items: kinds(p)}); }}/><hr/>
      <Ico icon={MousePointer2} label="选择 V" side="right" on={!hand} onClick={() => setHand(false)}/><Ico icon={Hand} label="平移 H" side="right" on={hand} onClick={() => setHand(true)}/><hr/>
      <Ico icon={Undo2} label="退回" side="right" id="tl-undo" disabled={!h.past.length} onClick={undo}/><Ico icon={Redo2} label="重做" side="right" id="tl-redo" disabled={!h.next.length} onClick={redo}/>
    </div>}
    {run.on && <div className="lockbar float" data-ui><I of={locked ? Lock : LockOpen} size={14}/><span>{locked ? '开播中，卡片锁住了' : '开播中，正在改'}</span><Btn sm id="tl-lock" onClick={() => setOpen(!open)}>{locked ? '解锁' : '锁住'}</Btn></div>}
    <div className="navi" data-ui>
      {map && <svg className="mini float" viewBox="0 0 164 94" onPointerDown={e => { e.currentTarget.setPointerCapture(e.pointerId); seek(e); }} onPointerMove={e => { if (e.buttons) seek(e); }} aria-label="小地图，拖动可平移">
        {story.cards.map(c => <rect key={c.id} className={(c.kind === 'end' ? 'end' : c.when) + (sel.includes(c.id) ? ' on' : '')} x={mx + at(c).x * ms} y={my + at(c).y * ms} width={CW * ms} height={high(c) * ms} rx="1.5"/>)}<rect className="eye" x={mx - view.x / view.k * ms} y={my - view.y / view.k * ms} width={vw * ms} height={vh * ms} rx="2"/></svg>}
      <div className="belt float"><Ico icon={MapIcon} label="小地图" on={map} onClick={() => setMap(!map)}/><Ico icon={Maximize} label="看全部 F" id="tl-fit" onClick={() => go(fitted(size))}/>
        <Ico icon={Minus} label="缩小" onClick={() => go(zoomed(view, view.k / 1.25, centre))}/><Range label="缩放" min={25} max={250} value={Math.round(view.k * 100)} set={v => put(o => zoomed(o, v / 100, centre))}/><Ico icon={Plus} label="放大" onClick={() => go(zoomed(view, view.k * 1.25, centre))}/>
        <output>{Math.round(view.k * 100)}%</output><Ico icon={CircleHelp} label="怎么用" on={help} onClick={() => setHelp(!help)}/></div>
    </div>
    {help && <div className="help float" data-ui><Ico icon={Cross} label="关闭" side="down" onClick={() => setHelp(false)}/><dl>{[['滚轮', '放大缩小'], ['空格 + 拖', '移动画布'], ['空白处拖', '框选'], ['双击空白', '新建'], ['拖 ⊕', '连线'], ['指着线', '剪断'], ['右键', '更多']].map(([k, t]) => <div key={k}><dt>{k}</dt><dd>{t}</dd></div>)}</dl></div>}
    {sel.length > 1 && !drag && !locked && <div className="many float" data-ui><span>已选 {sel.length} 张</span><Ico icon={Copy} label="复制" onClick={() => twin(sel)}/><Ico icon={Trash2} label="删除" bad onClick={() => setAsk(sel)}/></div>}

    {one && <aside className="insp float" data-ui key={one.id}>
      <header><b>{one.kind === 'end' ? '结局' : '问题'}</b><Ico icon={Copy} label="复制" side="down" onClick={() => twin([one.id])}/><Ico icon={Trash2} label="删除" side="down" bad id="tl-del" onClick={() => setAsk([one.id])}/><Ico icon={Cross} label="关闭" side="down" onClick={() => setSel([])}/></header>
      <div className="ln2"><Seg label="什么时候弹" value={one.when} set={k => fix(one.id, {when: k, ...(one.when === 'now' ? {value: valueAt(one.x)} : k === 'now' ? {x: Math.round(atValue(one.value))} : {})})} options={one.kind === 'end' ? [['now', '直接到'], ['rise', '涨到'], ['fall', '跌到']] : [['rise', '涨到'], ['fall', '跌到']]}/>
        {one.when !== 'now' && <Num label="好感值" max={100} value={one.value} set={v => fix(one.id, {value: v}, 'v')}/>}</div>
      <label>{one.kind === 'end' ? '名字' : '问题'}<Text label="标题" id="tl-title" max={LIMITS.title} value={one.title} set={v => fix(one.id, {title: v}, 't')}/></label>
      {one.options.map((o, i) => { const put = (p: Partial<Option>, k: string) => fix(one.id, {options: one.options.map((x, j) => j === i ? {...x, ...p} : x)}, k + i); return <label key={i}>选项 {i + 1}<span className="ln2"><Text label={`选项 ${i + 1}`} max={LIMITS.option} value={o.text} set={v => put({text: v}, 'o')}/><Num label={`选项 ${i + 1} 加减好感`} min={-100} max={100} value={o.delta} set={v => put({delta: v}, 'd')}/></span></label>; })}
      {one.kind === 'ask' && <label>投票时长<span className="ln2"><Seg label="投票时长" value={one.seconds === 0 ? 'all' : 'me'} set={v => fix(one.id, {seconds: v === 'all' ? 0 : project.vote.seconds})} options={[['all', '跟总设置'], ['me', '自己填']]}/>{one.seconds > 0 && <Num label="投票秒数" min={5} max={3600} unit="秒" value={one.seconds} set={v => fix(one.id, {seconds: v}, 's')}/>}</span></label>}
      <label>提醒自己<Text label="提醒自己" id="tl-note" max={LIMITS.note} hint="例如：换第二套衣服" value={one.note} set={v => fix(one.id, {note: v}, 'n')}/></label>
      {one.kind === 'ask' && <div className="tog"><span>{one.when === 'fall' ? '涨上去再跌回来' : '掉下去再涨回来'}，再问一次</span><Switch label="再问一次" on={one.again} set={v => fix(one.id, {again: v})}/></div>}
    </aside>}
    {menu && <Menu at={menu.at} items={menu.items} close={() => setMenu(null)}/>}
    {ask && <Dialog bad title={ask.length > 1 ? `删除这 ${ask.length} 张卡片？` : '删除这张卡片？'} text="连着的线也会一起剪断。删错了可以点“退回”。" yes="删除" no="不删" run={() => remove(ask)} close={() => setAsk(null)}/>}
  </div>;
}
