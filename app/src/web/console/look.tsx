import {useEffect, useMemo, useRef, useState} from 'react';
import {Grid2x2, ImagePlus, Play, X} from 'lucide-react';
import type {GiftSet, Look as L, OverlayGift, OverlayState} from '../../shared/types.ts';
import {LIMITS, TIMING} from '../../shared/defaults.ts';
import type {Overlay} from '../overlay/render.ts';
import {Btn, Ico, Range, Row, Seg, Switch, Text, toast} from './kit';
import {Crop} from './crop';
import {Stage} from './stage';
import {edit, get, useWorld} from './net';

const PAIRS: [string, string, string][] = [['红蓝', '#e5404b', '#1b78f2'], ['粉紫', '#e0558f', '#7a5cf0'], ['橙青', '#e8772e', '#12949c'], ['金墨', '#c98a12', '#3b4a63'], ['绿紫', '#2f9e5b', '#8a4fd0']];

/** 横条颜色：第一个最接近常见的二次元手游顶栏 */
const BARS: [string, string][] = [['粉棕', '#d4aba6'], ['樱粉', '#e3a3b5'], ['雾蓝', '#8fa9cc'], ['香芋', '#a99bcb'], ['墨灰', '#4a4d57']];

const load = (file: File) => new Promise<HTMLImageElement>((ok, no) => { const im = new Image(); im.onload = () => ok(im); im.onerror = () => { URL.revokeObjectURL(im.src); no(new Error('这张图片打不开，请换一张')); }; im.src = URL.createObjectURL(file); });

/** 和引擎里同一个规则：选了、还在表里、算票才显示 */
const sent = (g: GiftSet) => g.pick.map(id => { const r = g.votes && g.table.find(x => x.id === id && x.votes > 0); return r ? {name: r.name, icon: r.icon} : null; }) as [OverlayGift | null, OverlayGift | null];

export function LookPage() {
  const project = useWorld(w => w.project), look = project.look, set = (p: Partial<L>) => edit({look: {...get().project.look, ...p}});
  const [vote, setVote] = useState<OverlayState['vote']>(null), [ending, setEnding] = useState(''), [aff, setAff] = useState(56), [clear, setClear] = useState(false), [crop, setCrop] = useState<HTMLImageElement | null>(null), view = useRef<Overlay | null>(null), timers = useRef<number[]>([]), pick = useRef<HTMLInputElement>(null);
  const first = project.story.cards.find(c => c.kind === 'ask'), q = {question: first?.title || '今晚想去哪里？', options: [first?.options[0].text || '去看烟花', first?.options[1].text || '在家看电影'] as [string, string], chat: project.vote.danmaku, gifts: sent(project.gift)};
  const still = () => ({...q, phase: 'vote' as const, votes: [18, 11] as [number, number], left: 42_000, total: 60_000, running: false, at: 0, paused: '' as const, winner: 0 as const, small: false});
  useEffect(() => { setVote(still()); return () => timers.current.forEach(clearTimeout); }, [project.id]);
  const demo = useMemo<OverlayState>(() => ({look, aff, floor: project.vote.floor, vote: vote && {...vote, ...q}, ending}), [look, aff, vote, ending, project.vote, project.gift, q.question, ...q.options]);
  /** 在这一页里从头演一遍，不影响真正的剧情 */
  const play = () => {
    timers.current.forEach(clearTimeout); const at = (ms: number, f: () => void) => { timers.current.push(window.setTimeout(f, ms)); }, base = still(), T = 9000, {mini, miniAfter} = project.vote;
    setVote(null); setEnding(''); setAff(56);
    at(500, () => setVote({...base, phase: 'ask', votes: [0, 0], left: T, total: T, small: mini === 'start'}));
    at(500 + TIMING.ask, () => setVote(v => ({...base, small: !!v?.small, votes: [0, 0], left: T, total: T, running: true, at: Date.now()})));
    if (mini === 'after') at(500 + Math.min(miniAfter, 5) * 1000, () => setVote(v => v && {...v, small: true}));
    for (let i = 1; i < 18; i++) at(500 + TIMING.ask + i * 480, () => setVote(v => v && {...v, votes: [v.votes[0] + (i % 3 ? 2 : 0), v.votes[1] + (i % 2)], ...(i === 9 ? {votes: [v.votes[0] + 10, v.votes[1]] as [number, number]} : {})}));
    at(500 + TIMING.ask + 9 * 480, () => view.current?.fx({type: 'gift', side: 1, votes: 10, text: ''}));
    const end = 500 + TIMING.ask + T; at(end, () => setVote(v => v && {...v, phase: 'count', left: 0, running: false, small: false})); at(end + 1000, () => setVote(v => v && {...v, phase: 'result', winner: 1}));
    at(end + 1000 + TIMING.resultAff, () => { setAff(61); view.current?.fx({type: 'aff', delta: 5}); }); at(end + 1000 + TIMING.result, () => setVote(null)); at(end + 2600 + TIMING.result, () => setVote(still()));
  };
  return <div className="twin page">
    <div className="see"><div className="frame"><Stage clear={clear} demo={demo} onReady={v => { view.current = v; }}/><span className="corner"><Ico icon={Grid2x2} label={clear ? '看示意背景' : '看透明背景'} side="down" on={clear} onClick={() => setClear(!clear)}/></span></div>
      <Btn icon={Play} id="lk-play" onClick={play}>演示一遍</Btn></div>
    <div className="doc side"><h1>外观</h1>
      <h2>好感条</h2><div className="grp">
        <Row label="样式"><Seg label="好感条样式" value={look.barStyle} set={v => set({barStyle: v})} options={[['top', '顶部横条'], ['card', '小卡片']]}/></Row>
        <Row label="头像" id="g-avatar"><span className="set"><input ref={pick} type="file" accept="image/*" hidden onChange={e => { const f = e.target.files?.[0]; e.target.value = ''; if (f) load(f).then(setCrop, (x: Error) => toast(x.message, true)); }}/>{look.avatar && <><img className="face" src={look.avatar} alt=""/><Ico icon={X} label="去掉头像" onClick={() => set({avatar: ''})}/></>}<Btn icon={ImagePlus} onClick={() => pick.current!.click()}>{look.avatar ? '换一张' : '选图片'}</Btn></span></Row>
        <Row label="名字" id="g-name"><Text label="名字" id="lk-name" max={LIMITS.name} value={look.name} set={v => set({name: v})}/></Row>
        <Row label="位置"><Seg label="好感条位置" value={look.bar} set={v => set({bar: v})} options={[['left', '左'], ['center', '中'], ['right', '右'], ['off', '不显示']]}/></Row>
        {look.barStyle === 'top' && <Row label="横条颜色" id="g-bar-color"><span className="set"><span className="pairs one">{BARS.map(([n, c]) => <button type="button" key={n} aria-label={n} data-tip={n} aria-pressed={look.barColor === c} onClick={() => set({barColor: c})}><i style={{background: c}}/></button>)}</span><label className="swatch"><i style={{background: look.barColor}}/>自选<input type="color" aria-label="横条颜色" value={look.barColor} onChange={e => set({barColor: e.target.value})}/></label></span></Row>}</div>
      <h2>选项框</h2><div className="grp">
        <Row label="颜色"><span className="pairs">{PAIRS.map(([n, a, b]) => <button type="button" key={n} aria-label={n} data-tip={n} aria-pressed={look.c1 === a && look.c2 === b} onClick={() => set({c1: a, c2: b})}><i style={{background: a}}/><i style={{background: b}}/></button>)}</span></Row>
        <Row label="自己选颜色"><span className="set"><label className="swatch"><i style={{background: look.c1}}/>1 号<input type="color" aria-label="1 号颜色" value={look.c1} onChange={e => set({c1: e.target.value})}/></label><label className="swatch"><i style={{background: look.c2}}/>2 号<input type="color" aria-label="2 号颜色" value={look.c2} onChange={e => set({c2: e.target.value})}/></label></span></Row>
        <Row label="底色浓度"><span className="rv"><Range label="底色浓度" min={20} max={100} value={look.base} set={v => set({base: v})}/><b>{look.base}%</b></span></Row>
        <Row label="颜色往哪边涨"><Seg label="颜色往哪边涨" value={look.fill} set={v => set({fill: v})} options={[['up', '往上'], ['right', '往右']]}/></Row>
        <Row label="样子"><Seg label="样子" value={look.skin} set={v => set({skin: v})} options={[['soft', '圆润'], ['glass', '玻璃']]}/></Row>
        <Row label="排列"><Seg label="排列" value={look.layout} set={v => set({layout: v})} options={[['row', '左右'], ['column', '上下']]}/></Row>
        <Row label="位置"><Seg label="选项框位置" value={look.place} set={v => set({place: v})} options={[['middle', '中间'], ['low', '靠下']]}/></Row>
        <Row label="缩到哪边" hint="什么时候缩，在“设置”里选"><Seg label="缩到哪边" value={look.side} set={v => { set({side: v}); timers.current.forEach(clearTimeout); setEnding(''); setVote({...still(), small: true}); timers.current.push(window.setTimeout(() => setVote(still()), 3500)); }} options={[['left', '左'], ['right', '右']]}/></Row></div>
      <h2>整体</h2><div className="grp">
        <Row label="大小"><span className="rv"><Range label="大小" min={70} max={130} value={look.scale} set={v => set({scale: v})}/><b>{look.scale}%</b></span></Row>
        <Row label="动画速度"><Seg label="动画速度" value={look.speed} set={v => set({speed: v})} options={[['slow', '慢'], ['normal', '标准'], ['fast', '快']]}/></Row>
        <Row label="显示问题"><Switch label="显示问题" on={look.showQuestion} set={v => set({showQuestion: v})}/></Row>
        <Row label="走到结局时显示名字"><Switch label="走到结局时显示名字" on={look.showEnd} set={v => { set({showEnd: v}); if (v) { setVote(null); setEnding('好结局'); timers.current.push(window.setTimeout(() => { setEnding(''); setVote(still()); }, 3200)); } }}/></Row></div></div>
    {crop && <Crop src={crop} done={a => set({avatar: a})} close={() => { URL.revokeObjectURL(crop.src); setCrop(null); }}/>}
  </div>;
}
