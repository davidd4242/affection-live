import {memo, useEffect, useLayoutEffect, useRef, useState, type PointerEvent as PE} from 'react';
import {ArrowRight, Bell, Check, CornerDownRight, EyeOff, Flag, Grid2x2, Heart, LocateFixed, Maximize, Minus, PanelRight, Pause, Play, Plus, RotateCcw, Square, TrendingDown, TrendingUp, Undo2} from 'lucide-react';
import type {Card, Next, Project, Run, VoteRun} from '../../shared/types.ts';
import {clampAff, fmtAff, roundAff} from '../../shared/aff.ts';
import {Btn, Dialog, I, Ico, Menu, sanitizeDecimalInput, type Item} from './kit';
import {Stage} from './stage';
import {bounds, curve, CW, ends, fitTo, high, place, PX, RULE, signed, steps, useCanvas, type P} from './canvas';
import {act, get, useWorld} from './net';

const clock = (ms: number) => { const s = Math.ceil(ms / 1000); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
/** 剩余时间在这边自己算，后台不用每秒推一次 */
function useLeft(v: VoteRun | null) {
  const [, tick] = useState(0);
  useEffect(() => { if (!v?.running) return; const t = setInterval(() => tick(x => x + 1), 200); return () => clearInterval(t); }, [v?.running]);
  return !v ? 0 : v.running ? Math.max(0, v.left - (Date.now() - v.at)) : v.left;
}
const icon = (c: Card) => c.kind === 'end' ? Heart : c.when === 'rise' ? TrendingUp : TrendingDown;
const when = (c: Card) => c.when === 'now' ? '走到就直接到' : `${c.when === 'rise' ? '涨到' : '跌到'} ${c.value}`;
const need = (n: Next) => n.due ? '马上就弹' : n.need > 0 ? `还差 ${fmtAff(n.need)}` : '到了';
/** 条件已经达到、但被收起过所以不会自己弹：条要满着，提醒主播自己点 */
const full = (n: Next) => n.need > 0 ? n.progress : 1;
/** 选了这个选项之后会接到哪里 */
const leads = (p: Project, card: string, option: number) => p.story.wires.filter(w => w.from === card && w.option === option).map(w => p.story.cards.find(c => c.id === w.to)?.title).filter(Boolean).join('、');

export function Live({goLink, goLog}: {goLink?: () => void; goLog?: () => void} = {}) {
  const run = useWorld(w => w.run), project = useWorld(w => w.project), sim = useWorld(w => w.links.sim), room = useWorld(w => w.links.room), guiding = useWorld(w => !!w.app.guiding), [clear, setClear] = useState(false), [again, setAgain] = useState(false), [halt, setHalt] = useState(false);
  const warnLogin = !guiding && !room.login && (room.state === 'on' || room.state === 'retry');
  return <div className={'live page' + (warnLogin ? ' warned' : '')}>
    {warnLogin && <div className="ribbon warn live-warn" id="lv-login-warn" role="status"><span>没登录，收不到礼物，弹幕也会漏</span><button type="button" id="lv-go-login" onClick={goLink}>去登录</button></div>}
    <header className="lbar"><b>{project.title}</b><span className={'chip' + (run.on ? ' on' : '')}><i className={'dot' + (run.on ? ' run' : '')}/>{run.on ? '开播中' : '还没开始'}</span>{sim && <span className="chip sim">模拟中</span>}<span className="gap"/>
      <Btn kind="ghost" icon={Undo2} id="lv-undo" disabled={!run.canUndo} onClick={() => act('run.undo', {})}>退回一步</Btn>
      <Btn kind="ghost" icon={RotateCcw} id="lv-again" onClick={() => setAgain(true)}>重来</Btn>
      {run.on ? <Btn icon={Square} id="lv-stop" onClick={() => run.vote ? setHalt(true) : act('run.stop', {})}>停止</Btn> : <Btn kind="primary" icon={Play} id="lv-start" onClick={() => act('run.start', {})}>开始</Btn>}</header>
    <div className="top">
      <div className="frame"><Stage clear={clear}/><span className="corner"><Ico icon={Grid2x2} label={clear ? '看示意背景' : '看透明背景'} side="down" on={clear} id="clear" onClick={() => setClear(!clear)}/></span></div>
      {run.vote ? <VoteBox v={run.vote} project={project}/> : <NextBox run={run} project={project}/>}
    </div>
    <Path run={run} project={project}/>
    <aside className="rail"><Affection aff={run.aff} project={project}/><Feed goLog={goLog}/></aside>
    {halt && <Dialog title="正在投票，要停止吗？" text="这次的票不算，选项会从画面上收起。好感和走过的路都留着。" yes="停止" run={() => act('run.stop', {})} close={() => setHalt(false)}/>}
    {again && <Dialog title="从头再来？" text={`好感会回到 ${project.story.start}，走过的路会清空。点错了可以“退回一步”。`} yes="重来" run={() => act('run.restart', {})} close={() => setAgain(false)}/>}
  </div>;
}

/** 没在投票时：接下来会弹什么、还差多少、马上弹出 */
function NextBox({run, project}: {run: Run; project: Project}) {
  const card = (id: string) => project.story.cards.find(c => c.id === id), list = run.next.map(n => ({n, c: card(n.card)!})).filter(x => x.c), over = card(run.over);
  return <section className="box" aria-label="下一步">
    <header><b>{over ? '走到结局了' : '下一步'}</b><span className="st">{over ? '' : !run.on ? '点“开始”后会自动弹' : list.length > 3 ? `还有 ${list.length - 3} 张在等` : ''}</span></header>
    {over ? <div className="none"><i><I of={Heart} size={20}/></i><b>{over.title}</b>{over.note && <span className="note"><I of={Bell} size={13}/>{over.note}</span>}</div>
      : !list.length ? <div className="none"><span>后面没有卡片了。点下面任何一张卡片，可以让它弹出来。</span></div>
      : <ul className="nexts">{list.slice(0, 3).map(({n, c}, i) => <li key={c.id} className={(c.kind === 'end' ? 'end' : c.when) + (i ? '' : ' first')} data-next={c.id}>
        <span className="ic"><I of={icon(c)}/></span><div><b>{c.title}</b><small>{when(c)}{c.when !== 'now' && <em>{need(n)}{!n.due && !n.need && '，等你点弹出'}</em>}</small></div>
        <Btn sm id={i ? undefined : 'lv-pop'} icon={c.kind === 'end' ? Flag : Play} onClick={() => act('run.pop', {card: c.id})}>{c.kind === 'end' ? '到这里' : '弹出'}</Btn>
        <s><i style={{transform: `scaleX(${full(n)})`}}/></s>
        {c.note && <span className="note"><I of={Bell} size={13}/>{c.note}</span>}</li>)}</ul>}
  </section>;
}

/** 正在投票时：票数、倒计时、直接选 */
function VoteBox({v, project}: {v: VoteRun; project: Project}) {
  const left = useLeft(v), c = project.story.cards.find(x => x.id === v.card), sum = Math.max(v.votes[0] + v.votes[1], project.vote.floor, 1), voting = v.phase === 'vote', done = v.phase === 'result';
  if (!c) return <section className="box"/>;
  const say = {ask: '准备', vote: v.paused === 'offline' ? '弹幕断开，先停住' : v.paused ? '暂停了' : '投票中', count: '统计中', choose: v.why === 'tie' ? '平票，请你选一边' : '没人投，请你选一边', result: '选好了'}[v.phase];
  const meta = v.phase === 'choose' && v.why === 'none' ? '' : `${v.people} 人`;
  const smallText = v.small ? '回到中间' : '缩到旁边';
  return <section className={'box voting' + (v.phase === 'choose' ? ' call' : '')} aria-label="正在投票">
    <header><b>{c.title}</b><span className="st"><i className={'dot ' + (v.paused || v.phase === 'choose' ? 'warn' : done ? 'ok' : 'run')}/>{meta ? `${say} · ${meta}` : say}</span></header>
    {c.options.map((o, i) => { const to = leads(project, c.id, i); return <button type="button" key={i} id={'pick-' + (i + 1)} className={`vote v${i + 1}${done && v.winner === i + 1 ? ' won' : ''}${done && v.winner !== i + 1 ? ' lost' : ''}`} disabled={done} aria-label={`直接选 ${i + 1} 号：${o.text}`} onClick={() => act('run.pick', {side: (i + 1) as 1 | 2})}>
      <s style={{transform: `scaleX(${v.votes[i] / sum})`}}/><i>{i + 1}</i><span>{o.text}<small>{signed(o.delta)}{to && <><I of={ArrowRight} size={12}/>{to}</>}</small></span><u>直接选</u><b>{v.votes[i]}</b></button>; })}
    {c.note && <span className="note"><I of={Bell} size={13}/>{c.note}</span>}
    {v.later !== 0 && <span className="note later" id="v-later"><I of={Heart} size={13}/>投票后再加好感 {signed(v.later)}</span>}
    <footer><Ico icon={v.paused ? Play : Pause} label={v.paused ? '继续' : '暂停'} id="v-pause" disabled={!voting} on={!!v.paused && voting} onClick={() => act('run.pause', {on: !v.paused})}/><Btn kind="ghost" icon={Plus} id="v-more" aria-label="加时 15 秒" data-tip="加时 15 秒" disabled={!voting && v.phase !== 'count'} onClick={() => act('run.extend', {seconds: 15})}><span>15 秒</span></Btn><Ico icon={EyeOff} label="收起，不算这次" id="v-hide" disabled={done} onClick={() => act('run.hide', {})}/>
      <Btn kind="ghost" icon={PanelRight} id="v-small" aria-label={smallText} data-tip={smallText} aria-pressed={v.small} disabled={!voting && v.phase !== 'ask'} onClick={() => act('run.small', {on: !v.small})}><span>{smallText}</span></Btn>
      <span className="clock"><b>{voting || v.phase === 'ask' ? clock(left) : ''}</b></span>
      <button type="button" className="round" id="go" aria-label="现在就结束投票" data-tip="现在结束" disabled={!voting && v.phase !== 'count'} onClick={() => act('run.finish', {})}><Square size={12} fill="currentColor" strokeWidth={0}/></button></footer>
  </section>;
}

/** 实时时间线：只看不改。走过的路、现在的位置、下一步，都在这里；点卡片可以操控。 */
function Path({run, project}: {run: Run; project: Project}) {
  const {story} = project, root = useRef<HTMLDivElement>(null), v = run.vote, left = useLeft(v), [follow, setFollow] = useState(true), [menu, setMenu] = useState<{at: P; items: Item[]} | null>(null), [drag, setDrag] = useState<{p: P; from: P; far: boolean} | null>(null);
  const card = (id: string) => story.cards.find(c => c.id === id), nexts = new Map(run.next.map(n => [n.card, n])), picked = new Map(run.path.map(p => [p.card, p.option])), head = v?.card || run.over || run.next[0]?.card || run.path.at(-1)?.card || '';
  const all = (s: {w: number; h: number}) => fitTo(bounds(get().project.story.cards, place), s, {l: 40, r: 40, t: RULE + 34, b: 40, max: 1, min: .1});
  /** 放得下就看全部；剧情太长时跟着“现在”走 */
  const aim = (s: {w: number; h: number}) => {
    const f = all(s); if (f.k >= .58 || !s.w) return f;
    const c = card(head), k = .74, x = c ? (place(c).x + CW / 2 + run.aff * PX) / 2 : run.aff * PX, y = c ? c.y + high(c) / 2 : bounds(story.cards, place).y;
    return {k, x: s.w / 2 - x * k, y: (s.h + RULE) / 2 - y * k};
  };
  const {view, size, put, go, local, zoomed} = useCanvas(root, aim, () => false, () => setFollow(false));
  useEffect(() => { if (!follow || !size.w) return; const to = aim(size); if (Math.abs(to.x - view.x) + Math.abs(to.y - view.y) + Math.abs(to.k - view.k) * 400 > 3) go(to, 520); }, [follow, head, Math.round(run.aff / 2), size.w, size.h, story]);

  const down = (e: PE) => { if ((e.target as Element).closest('[data-ui]') || e.button === 2) return; put(o => o); root.current!.setPointerCapture(e.pointerId); setDrag({p: local(e), from: {x: view.x, y: view.y}, far: false}); };
  const move = (e: PE) => { if (!drag) return; const p = local(e), far = drag.far || Math.hypot(p.x - drag.p.x, p.y - drag.p.y) >= 4; if (!far) return; if (!drag.far) { setDrag({...drag, far}); setFollow(false); } put(o => ({...o, x: drag.from.x + p.x - drag.p.x, y: drag.from.y + p.y - drag.p.y})); };
  const up = (e: PE) => { const d = drag; setDrag(null); if (!d || d.far) return; const id = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>('[data-card]')?.dataset.card; if (id) control(id, {x: e.clientX, y: e.clientY}); };
  const control = (id: string, at: P) => {
    const c = card(id); if (!c) return;
    if (v?.card === id) return setMenu({at, items: [{icon: EyeOff, text: '收起，不算这次', run: () => act('run.hide', {})}]});
    setMenu({at, items: [{icon: c.kind === 'end' ? Flag : Play, text: c.kind === 'end' ? '走到这个结局' : '马上弹出', run: () => act('run.pop', {card: id})}, ...(run.next[0]?.card === id || (c.kind === 'end' && c.when === 'now') ? [] : [{icon: CornerDownRight, text: '设为下一步', run: () => act('run.goto', {card: id}, '已设为下一步')}])]});
  };
  const sx = (n: number) => n * PX * view.k + view.x, sum = v ? Math.max(v.votes[0] + v.votes[1], project.vote.floor, 1) : 1;
  const wire = (from: string, option: number, to: string) => {
    if (picked.get(from) !== option) return '';
    if (v?.card === to || run.over === to || (picked.has(to) && run.path.findLastIndex(p => p.card === to) > run.path.findIndex(p => p.card === from))) return 'gone';
    return nexts.has(to) && run.path.at(-1)?.card === from ? 'ahead' : '';
  };
  return <section className="path" aria-label="实时时间线"><div ref={root} className={'cv live-cv' + (drag?.far ? ' panning' : '')} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={() => setDrag(null)} onContextMenu={e => { e.preventDefault(); const id = (e.target as Element).closest<HTMLElement>('[data-card]')?.dataset.card; if (id) control(id, {x: e.clientX, y: e.clientY}); }}
    style={{backgroundSize: `${24 * view.k}px ${24 * view.k}px`, backgroundPosition: `${view.x % (24 * view.k)}px ${view.y % (24 * view.k)}px`}}>
    <div className="now" aria-hidden style={{transform: `translateX(${sx(run.aff)}px)`}}><b>{fmtAff(run.aff)}</b></div>
    <div className="world" style={{transform: `translate(${view.x}px,${view.y}px) scale(${view.k})`}}>
      <svg className="wires" width="1" height="1" aria-hidden>{story.wires.map(w => { const e = ends(story, w, place), k = wire(w.from, w.option, w.to); return e && <g key={w.id} className={k}><path className="ln" d={curve(...e)}/>{k && <path className="lit" pathLength={k === 'gone' ? 1 : undefined} d={curve(...e)}/>}<circle cx={e[1].x} cy={e[1].y} r="3.5"/></g>; })}</svg>
      {story.cards.map(c => {
        const q = place(c), cur = v?.card === c.id, n = nexts.get(c.id), took = picked.get(c.id), fin = run.over === c.id;
        return <article key={c.id} data-card={c.id} tabIndex={0} role="button" aria-label={`${c.title}，${cur ? '正在投票' : n ? '下一步，' + need(n) : took !== undefined ? '走过了' : '还没到'}`} onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); const r = e.currentTarget.getBoundingClientRect(); control(c.id, {x: r.left + 20, y: r.bottom + 4}); } }}
          className={`card ${c.kind === 'end' ? 'end' : c.when}${cur || fin ? ' cur' : n ? ' nxt' : took !== undefined ? ' did' : ' dim'}`} style={{transform: `translate(${q.x}px,${q.y}px)`, width: CW, height: high(c)}}>
          <header><I of={icon(c)}/><b>{c.title}</b><em>{cur && v ? v.phase === 'vote' ? clock(left) : '' : c.when === 'now' ? '' : c.value}</em></header>
          {c.options.map((o, i) => <div className={'row' + (took === i && !cur ? ' took' : '') + (cur && v!.phase === 'result' ? v!.winner === i + 1 ? ' took' : ' miss' : '')} key={i}>{cur && <s className={'v' + (i + 1)} style={{transform: `scaleX(${v!.votes[i] / sum})`}}/>}<i>{took === i && !cur ? <I of={Check} size={12}/> : i + 1}</i><span>{o.text}</span><em className={o.delta > 0 ? 'up' : o.delta < 0 ? 'dn' : ''}>{cur ? v!.votes[i] + ' 票' : signed(o.delta)}</em></div>)}
          {n && !cur && c.when !== 'now' && <div className="need"><s><i style={{transform: `scaleX(${full(n)})`}}/></s><b>{need(n)}</b></div>}
          {n && !cur && c.when === 'now' && <div className="need"><b>下一步</b></div>}
        </article>; })}
    </div>
    <div className="rule" aria-hidden><i className="fill" style={{transform: `translateX(${sx(0)}px) scaleX(${Math.max(0, sx(run.aff) - sx(0))})`}}/><span className="cap">好感</span>{steps(view.k).map(t => <span key={t} style={{transform: `translateX(${sx(t)}px)`}}>{t}</span>)}
      {story.cards.filter(c => c.when !== 'now').map(c => <u key={c.id} className={c.when + (nexts.has(c.id) || v?.card === c.id ? '' : ' weak')} style={{transform: `translateX(${sx(c.value)}px)`}}/>)}</div>
    {!story.cards.length && <p className="blank">还没有卡片，先去“时间线”新建一个问题</p>}
    <div className="belt float" data-ui>{!follow && <Btn sm kind="ghost" icon={LocateFixed} id="pt-follow" onClick={() => setFollow(true)}>跟着走</Btn>}<Ico icon={Maximize} label="看全部" onClick={() => { setFollow(false); go(all(size)); }}/><Ico icon={Minus} label="缩小" onClick={() => { setFollow(false); go(zoomed(view, view.k / 1.25, {x: size.w / 2, y: size.h / 2})); }}/><Ico icon={Plus} label="放大" onClick={() => { setFollow(false); go(zoomed(view, view.k * 1.25, {x: size.w / 2, y: size.h / 2})); }}/></div>
  </div>{menu && <Menu at={menu.at} items={menu.items} close={() => setMenu(null)}/>}</section>;
}

function Affection({aff, project}: {aff: number; project: Project}) {
  const [raw, setRaw] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const caretRef = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (caretRef.current !== null && inputRef.current && document.activeElement === inputRef.current) {
      const pos = Math.min(caretRef.current, inputRef.current.value.length);
      inputRef.current.setSelectionRange(pos, pos);
    }
    caretRef.current = null;
  }, [raw]);
  const onChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const t = e.target.value;
    const pos = e.target.selectionStart;
    const c = sanitizeDecimalInput(t, 3, false);
    if (c !== t && pos !== null) {
      caretRef.current = sanitizeDecimalInput(t.slice(0, pos), 3, false).length;
    }
    setRaw(c);
  };
  const leave = () => {
    if (raw !== null) {
      const n = Number(raw);
      if (raw !== '' && raw !== '.' && Number.isFinite(n)) {
        const next = clampAff(n);
        if (next !== roundAff(aff)) void act('run.aff', {set: next});
      }
      setRaw(null);
    }
  };
  return <section><h3>好感度</h3><div className="big"><input ref={inputRef} id="aff" aria-label="好感度，可以直接填" inputMode="decimal" value={raw ?? fmtAff(aff)} onFocus={e => e.currentTarget.select()} onChange={onChange} onBlur={leave} onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') { setRaw(null); e.currentTarget.blur(); } }}/><small>/ 100</small></div>
    <div className="gauge"><i style={{transform: `scaleX(${aff / 100})`}}/>{project.story.cards.filter(c => c.when !== 'now').map(c => <u key={c.id} className={c.when === 'fall' ? 'k2' : 'k1'} style={{left: c.value + '%'}}/>)}</div>
    <div className="nudge">{[-5, -1, 1, 5].map(n => <Btn key={n} sm id={`aff${n}`} onClick={() => act('run.aff', {add: n})}>{signed(n)}</Btn>)}</div></section>;
}
const TAG = {repeat: '重复', off: '', unset: '没设置', '': ''};
const Feed = memo(function Feed({goLog}: {goLog?: () => void}) {
  const log = useWorld(w => w.log), room = useWorld(w => w.links.room);
  return <section className="grow"><h3 className="fh"><span>弹幕和礼物</span><Btn sm kind="ghost" id="lv-log" onClick={goLog}>日志</Btn></h3>{(room.state === 'retry' || room.state === 'error') && <p className="warnbar">{room.message}</p>}
    <ul className="feed">{log.slice(0, 40).map(l => <li key={l.id} className={l.kind === 'gift' ? 'g' : l.kind === 'sys' ? 'sys' : ''}><span>{l.who}</span><b>{l.text}</b>{l.votes > 0 && <em className={'v' + l.side}>+{l.votes} 票</em>}{l.later !== undefined && <em>投票后<Heart size={11} fill="currentColor" strokeWidth={0}/>{signed(l.later)}</em>}{TAG[l.tag] && <em>{TAG[l.tag]}</em>}{l.aff !== 0 && <em className="a"><Heart size={11} fill="currentColor" strokeWidth={0}/>{signed(l.aff)}</em>}</li>)}
      {!log.length && <li className="none">有人投票或送礼时，会显示在这里</li>}</ul></section>;
});
