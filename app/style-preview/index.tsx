import {useEffect, useState} from 'react';
import {createRoot} from 'react-dom/client';
import {Play, Waypoints, Palette, Plug, FolderOpen, Settings as Cog, Pause, TimerReset, Square, Undo2, Gift as GiftIcon, Plus, Minus, MessageSquare, Image as Img, Grid2x2, Trash2, Sun, Moon, Eye, MousePointerClick} from 'lucide-react';
import {Theme} from '@astryxdesign/core/theme';
import {Button} from '@astryxdesign/core/Button';
import {IconButton} from '@astryxdesign/core/IconButton';
import {Switch} from '@astryxdesign/core/Switch';
import {Slider} from '@astryxdesign/core/Slider';
import {NumberInput} from '@astryxdesign/core/NumberInput';
import {StatusDot} from '@astryxdesign/core/StatusDot';
import {SegmentedControl, SegmentedControlItem} from '@astryxdesign/core/SegmentedControl';
import {round, sharp} from './themes';
import {Glass} from './glass';
import {Stage} from './stage';
import {Timeline} from './timeline';
import {Gallery} from './gallery';
import {useSim, get, setting, start, pause, more, finish, affect, cue, TITLES, QUESTION, type Gift} from './sim';

const NAV = [['live', '直播', Play], ['line', '时间线', Waypoints], ['look', '外观', Palette], ['link', '连接', Plug], ['file', '文件', FolderOpen], ['set', '设置', Cog]] as const;
const READY = ['live', 'line', 'set'];

function Live() {
  const s = useSim(), [clear, setClear] = useState(false), busy = s.phase !== 'idle', sum = Math.max(s.votes[0] + s.votes[1], 1);
  const say = {idle: '等好感到 60', ask: '马上开始', vote: s.paused ? '已暂停' : '投票中', count: '统计中', result: `选中 ${s.winner} 号`}[s.phase];
  return <div className="live">
    <div className="col">
      <section className="screen">
        <Stage clear={clear}/>
        <div className="corner"><Glass bend={30}><button id="clear" onClick={() => setClear(!clear)}>{clear ? <Img size={15}/> : <Grid2x2 size={15}/>}{clear ? '看示意画面' : '看透明背景'}</button></Glass></div>
      </section>
      <section className="panel mood">
        <div><h2>好感度</h2><div className="big">{s.aff}</div></div>
        <div className="steps">{[-10, -5, -1, 1, 5, 10].map(d => <Button key={d} variant="secondary" label={(d > 0 ? '+' : '−') + Math.abs(d)} onClick={() => affect(d)}/>)}</div>
      </section>
    </div>
    <div className="col">
      <section className="panel now">
        <header><h2>{busy ? QUESTION : '当前投票'}</h2><span className="tag">{say}</span></header>
        {[0, 1].map(i => <div className={`row o${i + 1}`} key={i}><b>{i + 1}</b><span>{TITLES[i]}</span><em>{busy ? s.votes[i] : 0}</em><i style={{transform: `scaleX(${busy ? s.votes[i] / sum : 0})`}}/></div>)}
        <div className="clock"><b>{busy ? Math.ceil(s.left) : '—'}</b><span>秒 · {busy ? s.people : 0} 人投票</span></div>
        <div className="acts">
          <IconButton label={s.paused ? '继续' : '暂停'} tooltip={s.paused ? '继续' : '暂停'} icon={s.paused ? <Play size={16}/> : <Pause size={16}/>} isDisabled={s.phase !== 'vote'} onClick={pause}/>
          <IconButton label="加 15 秒" tooltip="加 15 秒" icon={<TimerReset size={16}/>} isDisabled={s.phase !== 'vote'} onClick={more}/>
          <IconButton label="结束" tooltip="结束" icon={<Square size={14}/>} isDisabled={s.phase !== 'vote'} onClick={() => finish()}/>
          <Button label="选 1" isDisabled={s.phase !== 'vote'} onClick={() => finish(1)}/><Button label="选 2" isDisabled={s.phase !== 'vote'} onClick={() => finish(2)}/>
        </div>
      </section>
      <section className="panel feed">
        <header><h2>弹幕和礼物</h2><span className="tag">模拟</span></header>
        <ul>{s.log.length ? s.log.map(l => <li key={l.id} className={l.gift ? 'g' : ''}>{l.gift ? <GiftIcon size={14}/> : <MessageSquare size={14}/>}<span>{l.who}</span><p>{l.text}</p>
          {l.side > 0 && <em className={`o${l.side}`}>{l.votes ? `${l.side} 号 +${l.votes}` : '已投过'}</em>}{l.aff > 0 && <em className="h">好感 +{l.aff}</em>}</li>) : <li className="none">投票开始后，这里会一条条显示</li>}</ul>
      </section>
    </div>
  </div>;
}

function Sets() {
  useEffect(() => { cue('hide'); cue('one'); return () => cue('hide'); }, []);
  const {set} = useSim(), gift = (id: string, p: Partial<Gift>) => setting({gifts: set.gifts.map(g => g.id === id ? {...g, ...p} : g)});
  const seg = (label: string, value: string, items: [string, string][], on: (v: string) => void) => <div className="line"><span>{label}</span><SegmentedControl label={label} size="sm" value={value} onChange={on}>{items.map(([v, l]) => <SegmentedControlItem key={v} value={v} label={l}/>)}</SegmentedControl></div>;
  const sw = (label: string, k: 'danmaku' | 'onePerson' | 'giftVotes' | 'giftAff') => <div className="line"><span>{label}</span><Switch label={label} isLabelHidden value={set[k]} onChange={v => setting({[k]: v})}/></div>;
  return <div className="sets">
    <section className="panel">
      <header><h2>投票</h2></header>
      {sw('弹幕投票', 'danmaku')}{sw('每人只算一票', 'onePerson')}
      {seg('时长', set.length, [['60', '60 秒'], ['120', '2 分钟'], ['own', '自己填']], v => setting({length: v}))}
      <div className="line"><span>时间到后多收</span><NumberInput label="时间到后多收" isLabelHidden size="sm" value={set.grace} min={0} max={15} units="秒" width={104} onChange={v => setting({grace: v})}/></div>
      <div className="line"><span>起步票数</span><NumberInput label="起步票数" isLabelHidden size="sm" value={set.floor} min={1} max={500} units="票" width={104} onChange={v => setting({floor: v})}/></div>
    </section>
    <section className="panel">
      <header><h2>选项框</h2></header>
      {seg('颜色往哪边涨', set.dir, [['up', '从下往上'], ['right', '从左往右']], v => setting({dir: v as 'up'}))}
      <div className="line"><span>底色浓度</span><Slider label="底色浓度" isLabelHidden value={set.base} min={30} max={90} valueDisplay="text" formatValue={v => v + '%'} width={210} onChange={(v: number) => setting({base: v})}/></div>
      <div className="mini"><div className="stagewrap"><Stage clear={false}/></div></div>
    </section>
    <section className="panel wide">
      <header><h2>礼物</h2></header>
      <div className="pair">{sw('礼物加票', 'giftVotes')}{sw('礼物加好感', 'giftAff')}</div>
      <div className="gifts"><div className="gh"><span>礼物</span><span>票数</span><span>好感</span><span/></div>
        {set.gifts.map(g => <div className="gr" key={g.id}><span className="gn"><i style={{background: g.tint}}><GiftIcon size={16}/></i><b>{g.name}</b><small>{g.price} 电池</small></span>
          <NumberInput label={g.name + ' 票数'} isLabelHidden size="sm" value={g.votes} min={0} max={99999} width="100%" isDisabled={!set.giftVotes} onChange={v => gift(g.id, {votes: v})}/>
          <NumberInput label={g.name + ' 好感'} isLabelHidden size="sm" value={g.aff} min={-100} max={100} width="100%" isDisabled={!set.giftAff} onChange={v => gift(g.id, {aff: v})}/>
          <IconButton size="sm" variant="ghost" label={'删除 ' + g.name} icon={<Trash2 size={15}/>} isDisabled={set.gifts.length < 2} onClick={() => setting({gifts: set.gifts.filter(x => x.id !== g.id)})}/></div>)}
        <div><Button size="sm" variant="secondary" label="添加礼物" icon={<Plus size={15}/>} isDisabled={set.gifts.length > 5}
          onClick={() => setting({gifts: [...set.gifts, {id: 'n' + Date.now(), name: '礼物 ' + String.fromCharCode(65 + set.gifts.length), price: 10, votes: 5, aff: 0, tint: '#58A987'}]})}/></div></div>
    </section>
  </div>;
}

function App() {
  const {set} = useSim(), [page, setPage] = useState('live'), [bar, setBar] = useState(true);
  useEffect(() => { document.documentElement.style.colorScheme = set.mode; document.documentElement.dataset.look = set.style; }, [set.mode, set.style]);
  useEffect(() => { if (page !== 'live') return; const t = setTimeout(() => get().phase === 'idle' && start(), 500); return () => clearTimeout(t); }, []); // 只在第一次打开时自动播放
  return <Theme theme={set.style === 'round' ? round : sharp} mode={set.mode}>
    <div className="app" data-look={set.style}>
      <nav>{NAV.map(([id, l, I], i) => <button key={id} id={'nav-' + id} aria-current={page === id ? 'page' : undefined} disabled={!READY.includes(id)} title={READY.includes(id) ? l : '确认风格后再做'} onClick={() => setPage(id)}>
        <I size={19} strokeWidth={1.7}/><kbd>[{i + 1}]</kbd><span>{l}</span></button>)}</nav>
      <main>
        <div className="topbar"><Glass className="pill"><b>跨年互动</b><span><StatusDot variant="success" label="直播间已连接"/>直播间</span><span><StatusDot variant="success" label="OBS 已连接"/>OBS</span><button id="undo" onClick={() => affect(-1)}><Undo2 size={15}/>退回</button></Glass></div>
        <div className="page" key={page}>{page === 'live' ? <Live/> : page === 'line' ? <Timeline/> : page === 'parts' ? <Gallery/> : <Sets/>}</div>
      </main>
      {bar ? <Glass className="dock" bend={52}>
        <div className="grp" role="group" aria-label="风格"><button aria-pressed={set.style === 'round'} onClick={() => setting({style: 'round'})}>圆润</button><button aria-pressed={set.style === 'sharp'} onClick={() => setting({style: 'sharp'})}>硬朗</button></div>
        <button id="mode" aria-label={set.mode === 'dark' ? '换浅色' : '换深色'} title={set.mode === 'dark' ? '换浅色' : '换深色'} onClick={() => setting({mode: set.mode === 'dark' ? 'light' : 'dark'})}>{set.mode === 'dark' ? <Sun size={17}/> : <Moon size={17}/>}</button>
        <button id="parts" aria-pressed={page === 'parts'} onClick={() => setPage(page === 'parts' ? 'live' : 'parts')}><MousePointerClick size={16}/><span><i>按键和</i>动画</span></button>
        <button id="again" className="go" onClick={() => { setPage('live'); start(); }}><Play size={15}/><span><i>看一次</i>投票</span></button>
        <button id="fold" aria-label="收起" title="收起" onClick={() => setBar(false)}><Minus size={17}/></button>
      </Glass> : <Glass className="dock small"><button id="open" aria-label="展开" title="展开" onClick={() => setBar(true)}><Eye size={17}/></button></Glass>}
    </div>
  </Theme>;
}
createRoot(document.getElementById('root')!).render(<App/>);
