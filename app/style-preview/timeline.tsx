import {useEffect, useRef, useState} from 'react';
import {Scissors, Undo2, RotateCcw, Heart} from 'lucide-react';
import {Button} from '@astryxdesign/core/Button';
import {NumberInput} from '@astryxdesign/core/NumberInput';
import {TextInput} from '@astryxdesign/core/TextInput';
import {Switch} from '@astryxdesign/core/Switch';
import {SegmentedControl, SegmentedControlItem} from '@astryxdesign/core/SegmentedControl';
import {Glass} from './glass';

type Card = {id: string; kind: 'rise' | 'fall' | 'end'; at: number; y: number; title: string; opts: [string, number][]; again?: boolean; len: string};
const H = 430, CW = 176, AXIS = 216;
const first: Card[] = [
  {id: 'a', kind: 'rise', at: 20, y: 34, title: '晚饭吃什么？', opts: [['吃火锅', 5], ['随便', -3]], len: 'all'},
  {id: 'b', kind: 'rise', at: 60, y: 34, title: '今晚想去哪里？', opts: [['去看烟花', 5], ['在家看电影', -3]], again: true, len: 'all'},
  {id: 'c', kind: 'fall', at: 34, y: 284, title: '要不要道歉？', opts: [['马上道歉', 8], ['先冷静', -5]], len: 'all'},
  {id: 'x', kind: 'end', at: 100, y: 34, title: '好结局', opts: [], len: 'all'},
  {id: 'z', kind: 'end', at: 100, y: 284, title: '普通结局', opts: [], len: 'all'},
];
type Wire = {id: string; from: string; o: number; to: string};
const wires0: Wire[] = [{id: '1', from: 'a', o: 0, to: 'b'}, {id: '2', from: 'a', o: 1, to: 'c'}, {id: '3', from: 'b', o: 0, to: 'x'}, {id: '4', from: 'c', o: 0, to: 'z'}];

export function Timeline() {
  const [cards, setCards] = useState(first), [wires, setWires] = useState(wires0), [sel, setSel] = useState('b');
  const [cutting, setCutting] = useState(''), [hot, setHot] = useState<{id: string; x: number; y: number} | null>(null), [gone, setGone] = useState<Wire[]>([]);
  const [W, setW] = useState(900), wrap = useRef<HTMLDivElement>(null), X = (at: number) => at / 100 * (W - CW);
  useEffect(() => { const el = wrap.current!, ro = new ResizeObserver(() => { const p = getComputedStyle(el); setW(Math.max(860, el.clientWidth - parseFloat(p.paddingLeft) - parseFloat(p.paddingRight))); }); ro.observe(el); return () => ro.disconnect(); }, []);
  const drag = useRef<{id: string; x: number; at: number} | null>(null), hide = useRef(0);
  const c = cards.find(k => k.id === sel)!, edit = (p: Partial<Card>) => setCards(cs => cs.map(k => k.id === sel ? {...k, ...p} : k));
  const path = (w: Wire) => {
    const f = cards.find(k => k.id === w.from)!, t = cards.find(k => k.id === w.to)!;
    const x1 = X(f.at) + CW, y1 = f.y + 62 + w.o * 28, x2 = X(t.at), y2 = t.y + 24, d = Math.max(46, Math.abs(x2 - x1) * .45);
    return {d: `M${x1} ${y1}C${x1 + d} ${y1} ${x2 - d} ${y2} ${x2} ${y2}`, mx: (x1 + x2) / 2, my: (y1 + y2) / 2};
  };
  const cut = (w: Wire) => { setHot(null); setCutting(w.id); window.setTimeout(() => { setWires(x => x.filter(k => k.id !== w.id)); setGone(g => [...g, w]); setCutting(''); }, 380); };
  return <div className="tl">
    <section className="panel board">
      <header><h2>时间线</h2><span className="hint"><i className="dot r"/>涨到就弹<i className="dot f"/>跌到就弹</span>
        <Button size="sm" variant="ghost" label="退回" icon={<Undo2 size={15}/>} isDisabled={!gone.length} onClick={() => { setWires(w => [...w, gone[gone.length - 1]]); setGone(g => g.slice(0, -1)); }}/></header>
      <div className="scroll" ref={wrap}><div className="plane" style={{width: W, height: H}}
        onPointerMove={e => { const d = drag.current; if (d) setCards(cs => cs.map(k => k.id === d.id ? {...k, at: Math.round(Math.max(0, Math.min(100, d.at + (e.clientX - d.x) / (W - CW) * 100)))} : k)); }}
        onPointerUp={() => { drag.current = null; }} onPointerLeave={() => { drag.current = null; }}>
        <div className="axis" style={{top: AXIS}}>{[0, 20, 40, 60, 80, 100].map(t => <span key={t} style={{left: X(t) + CW / 2}}>{t}</span>)}</div>
        <svg width={W} height={H}>{wires.map(w => { const p = path(w); return <g key={w.id} className={'wire' + (cutting === w.id ? ' cut' : '') + (hot?.id === w.id ? ' hot' : '')}
          onPointerEnter={() => { clearTimeout(hide.current); setHot({id: w.id, x: p.mx, y: p.my}); }} onPointerLeave={() => { hide.current = window.setTimeout(() => setHot(null), 260); }}>
          <path className="hit" d={p.d}/><path className="ln" d={p.d} pathLength={100}/></g>; })}</svg>
        {cards.filter(k => k.kind !== 'end').map(k => <i key={k.id} className={'stem ' + k.kind} style={{left: X(k.at) + CW / 2, top: k.kind === 'rise' ? k.y + 90 : AXIS, height: k.kind === 'rise' ? AXIS - k.y - 90 : k.y - AXIS}}/>)}
        {cards.map(k => <div key={k.id} className={`card ${k.kind}${sel === k.id ? ' on' : ''}`} style={{left: X(k.at), top: k.y, width: CW}} tabIndex={0} role="button" aria-label={`${k.title}，好感 ${k.at}`}
          onKeyDown={e => e.key === 'Enter' && setSel(k.id)}
          onPointerDown={e => { if (k.kind === 'end') return; setSel(k.id); drag.current = {id: k.id, x: e.clientX, at: k.at}; }}>
          <div className="hd"><b>{k.title}</b><em>{k.again && <RotateCcw size={12}/>}{k.kind !== 'end' && k.at}</em></div>
          {k.opts.map(([t, v], i) => <div className="op" key={i}><span>{i + 1}</span>{t}<em className={v > 0 ? 'up' : 'dn'}>{v > 0 ? '+' + v : '−' + -v}</em></div>)}
          {k.kind === 'end' && <div className="op end"><Heart size={13}/>到这里提醒主播</div>}
        </div>)}
        {hot && <div className="snip" style={{left: hot.x, top: hot.y}} onPointerEnter={() => clearTimeout(hide.current)} onPointerLeave={() => { hide.current = window.setTimeout(() => setHot(null), 200); }}>
          <Glass bend={34}><button id="snip" onClick={() => cut(wires.find(w => w.id === hot.id)!)}><Scissors size={15}/>剪断</button></Glass></div>}
      </div></div>
    </section>
    <section className="panel edit">
      <header><h2>编辑卡片</h2></header>
      <NumberInput label={c.kind === 'rise' ? '好感涨到' : '好感跌到'} value={c.at} min={0} max={100} onChange={v => edit({at: v})} width="100%"/>
      <TextInput label="问题" value={c.title} onChange={v => edit({title: v})} width="100%"/>
      {c.opts.map(([t, v], i) => <div className="two" key={c.id + i}><TextInput label={`选项 ${i + 1}`} value={t} onChange={x => edit({opts: c.opts.map((o, j) => j === i ? [x, o[1]] : o) as Card['opts']})} width="100%"/>
        <NumberInput label="加减" value={v} onChange={x => edit({opts: c.opts.map((o, j) => j === i ? [o[0], x] : o) as Card['opts']})} width="100%"/></div>)}
      <div><div className="lab">投票时长</div><SegmentedControl label="投票时长" size="sm" value={c.len} onChange={v => edit({len: v})}>
        <SegmentedControlItem value="all" label="跟总设置"/><SegmentedControlItem value="60" label="60 秒"/><SegmentedControlItem value="120" label="2 分钟"/></SegmentedControl></div>
      {c.kind === 'rise' && <Switch label="掉下去再涨回来，再问一次" value={!!c.again} onChange={v => edit({again: v})}/>}
    </section>
  </div>;
}
