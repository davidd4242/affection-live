import {useEffect, useState, type ReactNode} from 'react';
import {createRoot} from 'react-dom/client';
import {ArrowUp, Check, FolderOpen, Gift as GiftIcon, Grid2x2, Heart, MessageSquare, Moon, Palette, Pause, Play, Plug, Plus, Radio, Settings as Cog, SlidersHorizontal, Square, Sun, Trash2, Undo2, Waypoints, type LucideIcon} from 'lucide-react';
import {Btn, I, Ico, Num, Range, Row, Seg, Switch, Toasts, toast} from './kit';
import {Stage} from './stage';
import {Timeline} from './timeline';
import {Gallery} from './gallery';
import {affect, chat, finish, get, gift, more, pause, setting, start, TITLES, QUESTION, useSim, cue, type Gift} from './sim';
import './skins.css'; import './kit.css'; import './app.css'; import './stage.css'; import './timeline.css';

type Page = 'live' | 'line' | 'set' | 'parts';
const NAV: [Page | '', LucideIcon, string][] = [['live', Radio, '直播'], ['line', Waypoints, '时间线'], ['', Palette, '外观'], ['', Plug, '连接'], ['', FolderOpen, '文件'], ['set', Cog, '设置']];
const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.ceil(s) % 60).padStart(2, '0')}`;

function Live() {
  const s = useSim(), [clear, setClear] = useState(false), open = s.phase !== 'idle', sum = Math.max(s.votes[0] + s.votes[1], s.set.floor, 1), voting = s.phase === 'vote';
  return <div className="live page">
    <div className="col">
      <div className="frame"><Stage clear={clear}/><span className="corner"><Ico icon={Grid2x2} label={clear ? '看示意背景' : '看透明背景'} side="down" on={clear} id="clear" onClick={() => setClear(!clear)}/></span></div>
      <section className="box" aria-label="投票控制" data-open={open}>
        <header><b>{QUESTION}</b><span className="st">{{idle: '还没开始', ask: '准备', vote: s.paused ? '暂停了' : '投票中', count: '统计中', result: '选好了'}[s.phase]}</span></header>
        {TITLES.map((t, i) => <button type="button" key={t} className={`vote v${i + 1}${s.phase === 'result' && s.winner === i + 1 ? ' won' : ''}`} disabled={!open || s.phase === 'result'} aria-label={`直接选 ${i + 1} 号：${t}`} onClick={() => finish((i + 1) as 1 | 2)}>
          <s style={{transform: `scaleX(${open ? s.votes[i] / sum : 0})`}}/><i>{i + 1}</i><span>{t}</span><u>直接选</u><b>{s.votes[i]}</b></button>)}
        <footer><Ico icon={s.paused ? Play : Pause} label={s.paused ? '继续' : '暂停'} disabled={!voting} on={s.paused && voting} onClick={pause}/><Btn kind="ghost" icon={Plus} disabled={!voting} onClick={more}>15 秒</Btn>
          <span className="clock"><b>{clock(s.left)}</b>{s.people} 人投票</span>
          <button type="button" className="round" id="go" aria-label={open ? '结束投票' : '开始投票'} data-tip={open ? '结束' : '开始'} onClick={() => open ? finish() : start()}>{open ? <Square size={12} fill="currentColor" strokeWidth={0}/> : <I of={ArrowUp} size={18}/>}</button></footer>
      </section>
    </div>
    <aside className="rail">
      <section><h3>好感度</h3><div className="big"><b>{s.aff}</b><small>/ 100</small></div>
        <div className="gauge"><i style={{transform: `scaleX(${s.aff / 100})`}}/>{[[20, 1], [38, 2], [60, 1]].map(([v, k]) => <u key={v} className={'k' + k} style={{left: v + '%'}}/>)}</div>
        <div className="nudge">{[-5, -1, 1, 5].map(n => <Btn key={n} sm onClick={() => affect(n)}>{(n > 0 ? '+' : '−') + Math.abs(n)}</Btn>)}</div></section>
      <section className="grow"><h3>弹幕和礼物<span className="try"><Ico icon={MessageSquare} label="试发弹幕 1" side="down" disabled={!voting} onClick={() => chat(1)}/><Ico icon={GiftIcon} label="试送礼物" side="down" disabled={!voting} onClick={gift}/></span></h3>
        <ul className="feed">{s.log.slice(0, 24).map(l => <li key={l.id} className={l.gift ? 'g' : ''}><span>{l.who}</span><b>{l.text}</b>{l.votes > 0 && <em className={'v' + l.side}>+{l.votes} 票</em>}{l.votes === 0 && !l.gift && <em>重复</em>}{l.aff !== 0 && <em className="a"><Heart size={11} fill="currentColor" strokeWidth={0}/>{l.aff > 0 ? '+' : '−'}{Math.abs(l.aff)}</em>}</li>)}
          {!s.log.length && <li className="none">开始投票后，这里会滚动显示</li>}</ul></section>
    </aside>
  </div>;
}

function Sets() {
  const {set} = useSim(), put = (id: string, p: Partial<Gift>) => setting({gifts: get().set.gifts.map(g => g.id === id ? {...g, ...p} : g)});
  useEffect(() => { if (get().phase === 'idle') cue('one'); }, []);
  return <div className="doc page"><h1>设置</h1>
    <h2>投票</h2><div className="grp">
      <Row label="弹幕投票"><Switch label="弹幕投票" on={set.danmaku} set={v => setting({danmaku: v})}/></Row>
      <Row label="每人只算一票" hint="连发弹幕只算最后一次"><Switch label="每人只算一票" on={set.onePerson} set={v => setting({onePerson: v})}/></Row>
      <Row label="时长"><Seg label="时长" value={set.length} set={v => setting({length: v})} options={[['60', '60 秒'], ['120', '2 分钟'], ['me', '自己填']]}/></Row>
      <Row label="时间到后多收" hint="等晚到的弹幕"><Num label="时间到后多收" unit="秒" max={30} value={set.grace} set={v => setting({grace: v})}/></Row>
      <Row label="起步票数" hint="票少时不会一下涨满"><Num label="起步票数" unit="票" min={1} value={set.floor} set={v => setting({floor: v})}/></Row></div>
    <h2>选项框</h2><div className="grp split"><div>
      <Row label="颜色往哪边涨"><Seg label="颜色往哪边涨" value={set.dir} set={v => setting({dir: v})} options={[['up', '往上'], ['right', '往右']]}/></Row>
      <Row label="底色浓度"><span className="rv"><Range label="底色浓度" min={60} max={70} value={set.base} set={v => setting({base: v})}/><b>{set.base}%</b></span></Row></div><div className="tiny"><Stage clear={false}/></div></div>
    <h2>礼物</h2><div className="grp">
      <Row label="礼物加票"><Switch label="礼物加票" on={set.giftVotes} set={v => setting({giftVotes: v})}/></Row>
      <Row label="礼物加好感"><Switch label="礼物加好感" on={set.giftAff} set={v => setting({giftAff: v})}/></Row>
      <div className="gh"><span>每送 1 个</span><span>票数</span><span>好感</span></div>
      {set.gifts.map(g => <div className="gr" key={g.id}><i style={{background: g.tint}}><I of={GiftIcon} size={14}/></i><span>{g.name}<small>{g.price} 电池</small></span><Num label={g.name + '票数'} value={g.votes} set={v => put(g.id, {votes: v})}/><Num label={g.name + '好感'} min={-100} max={100} value={g.aff} set={v => put(g.id, {aff: v})}/>
        <Ico icon={Trash2} label="删除" bad onClick={() => setting({gifts: set.gifts.filter(x => x.id !== g.id)})}/></div>)}
      <div className="row2"><Btn icon={Plus} kind="ghost" onClick={() => { setting({gifts: [...set.gifts, {id: String(Date.now()), name: '新礼物', price: 1, votes: 1, aff: 0, tint: '#7c8794'}]}); toast('已添加'); }}>添加礼物</Btn></div></div>
  </div>;
}

function App() {
  const {set} = useSim(), [page, setPage] = useState<Page>('live');
  useEffect(() => { start(); }, []);
  const skin = (v: 'kimi' | 'oc') => setting({style: v, mode: v === 'kimi' ? 'light' : 'dark'});
  return <div className="shell" data-skin={set.style} data-mode={set.mode}>
    <div className="strip"><b>风格预览</b><Seg label="风格" value={set.style} set={skin} options={[['kimi', 'Kimi'], ['oc', 'OpenCode']]}/>
      <Ico icon={set.mode === 'dark' ? Sun : Moon} id="mode" side="down" label={set.mode === 'dark' ? '浅色' : '深色'} onClick={() => setting({mode: set.mode === 'dark' ? 'light' : 'dark'})}/><span/>
      <Btn kind="ghost" icon={SlidersHorizontal} id="parts" onClick={() => setPage('parts')}>按键和动画</Btn><Btn kind="primary" icon={Play} id="again" onClick={() => { setPage('live'); start(); }}>看一次投票</Btn></div>
    <div className="app">
      <nav aria-label="页面"><div className="me"><i><Heart size={13} fill="currentColor" strokeWidth={0}/></i><b>好感度互动</b></div>
        {NAV.map(([p, icon, t], i) => <button type="button" key={t} id={p ? 'nav-' + p : undefined} className={p === 'set' ? 'last' : ''} aria-current={p && page === p ? 'page' : undefined} aria-disabled={!p} title={p ? undefined : '定了风格再做'} onClick={() => p && setPage(p)}><I of={icon}/><kbd>[{i + 1}]</kbd><span>{t}</span></button>)}
        <div className="links"><span><i className="dot ok"/>直播间</span><span><i className="dot ok"/>OBS</span></div></nav>
      <main key={page} data-page={page}>{page === 'live' ? <Live/> : page === 'line' ? <Timeline/> : page === 'set' ? <Sets/> : <Gallery/>}</main>
    </div><Toasts/>
  </div>;
}
createRoot(document.getElementById('root')!).render(<App/>);
