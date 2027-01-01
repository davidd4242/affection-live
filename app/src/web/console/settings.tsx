import {useEffect, useMemo, useState} from 'react';
import {Check, Compass, Gift as GiftIcon, Plus, Trash2} from 'lucide-react';
import type {GiftRule, GiftSet, RoomGift, Side, VoteSet} from '../../shared/types.ts';
import {matchGiftRule} from '../../shared/aff.ts';
import {markGift} from '../../shared/gift.ts';
import {LIMITS} from '../../shared/defaults.ts';
import {Btn, I, Ico, Num, Row, Seg, Sheet, Switch, Text, toast} from './kit';
import {openGuide} from './guide';
import {act, call, edit, get, useWorld} from './net';

const DEMO: GiftRule[] = [{id: 'demo-a', name: '示例礼物 A', icon: '', price: 1, votes: 1, aff: 0.1}, {id: 'demo-b', name: '示例礼物 B', icon: '', price: 52, votes: 10, aff: 1}, {id: 'demo-c', name: '示例礼物 C', icon: '', price: 1000, votes: 100, aff: 5}];
const Pic = ({g}: {g: {icon: string}}) => <i className="pic">{g.icon ? <img src={g.icon} alt="" loading="lazy" referrerPolicy="no-referrer"/> : <I of={GiftIcon} size={14}/>}</i>;

export function SettingsPage({focusGift = '', onFocused}: {focusGift?: string; onFocused?: () => void} = {}) {
  const project = useWorld(w => w.project), {theme} = useWorld(w => w.app.set), version = useWorld(w => w.app.version), live = useWorld(w => w.run.on), {vote, gift, story} = project, [add, setAdd] = useState(false), [hi, setHi] = useState('');
  useEffect(() => {
    if (!focusGift) return;
    setHi(focusGift);
    const raf = requestAnimationFrame(() => {
      const row = document.querySelector<HTMLElement>(`[data-gift-row="${CSS.escape(focusGift)}"]`);
      row?.scrollIntoView({behavior: 'smooth', block: 'center'});
      row?.querySelector<HTMLInputElement>('input')?.focus({preventScroll: true});
    });
    const t = window.setTimeout(() => { setHi(''); onFocused?.(); }, 2200);
    return () => { cancelAnimationFrame(raf); clearTimeout(t); };
  }, [focusGift]);
  const v = (p: Partial<VoteSet>) => edit({vote: {...get().project.vote, ...p}}), g = (p: Partial<GiftSet>) => edit({gift: {...get().project.gift, ...p}}), rule = (id: string, p: Partial<GiftRule>) => g({table: get().project.gift.table.map(x => x.id === id ? {...x, ...p} : x)});
  /** 改礼物表时，把已经删掉的礼物从两边也清掉 */
  const table = (t: GiftRule[]) => g({table: t, pick: get().project.gift.pick.map(ids => ids.filter(id => t.some(x => x.id === id))) as [string[], string[]]});
  const mark = (id: string, side: Side) => edit({gift: markGift(get().project.gift, id, side)});
  const sideOf = (id: string): Side => gift.pick[0].includes(id) ? 1 : gift.pick[1].includes(id) ? 2 : 0;
  const len = vote.seconds === 60 || vote.seconds === 120 ? String(vote.seconds) : 'me', [own, setOwn] = useState(len === 'me');
  return <div className="doc page"><h1>设置</h1>
    <h2>投票</h2><div className="grp">
      <Row label="弹幕投票" hint="关掉后只能由你点选"><Switch label="弹幕投票" on={vote.danmaku} set={x => v({danmaku: x})}/></Row>
      <Row label="每人只算一票" id="g-once" hint="连发弹幕只算最后一次"><Switch label="每人只算一票" id="st-once" on={vote.once} set={x => v({once: x})}/></Row>
      <Row label="时长" id="g-time"><span className="set"><Seg label="时长" value={own ? 'me' : len} set={x => { setOwn(x === 'me'); if (x !== 'me') v({seconds: +x}); }} options={[['60', '60 秒'], ['120', '2 分钟'], ['me', '自己填']]}/>{(own || len === 'me') && <Num label="投票秒数" id="st-sec" min={5} max={3600} unit="秒" value={vote.seconds} set={x => v({seconds: x})}/>}</span></Row>
      <Row label="时间到后多收" hint="直播有延迟，等晚到的弹幕"><Num label="时间到后多收" unit="秒" max={30} value={vote.grace} set={x => v({grace: x})}/></Row>
      <Row label="平票时加时" hint="只加一次，再平就由你选；填 0 就不加"><Num label="平票时加时" unit="秒" max={300} value={vote.tie} set={x => v({tie: x})}/></Row>
      <Row label="起步票数" hint="票少时颜色不会一下涨满"><Num label="起步票数" unit="票" min={1} value={vote.floor} set={x => v({floor: x})}/></Row>
      <Row label="选项卡缩到旁边" id="g-mini" hint="时间一到都会回到中间，显示结果"><span className="set"><Seg label="选项卡缩到旁边" value={vote.mini} set={x => v({mini: x})} options={[['button', '按按钮才缩'], ['after', '过几秒再缩'], ['start', '一开始就缩']]}/>{vote.mini === 'after' && <Num label="弹出后几秒缩" id="st-mini" min={1} max={600} unit="秒" value={vote.miniAfter} set={x => v({miniAfter: x})}/>}</span></Row></div>
    <h2>剧情</h2><div className="grp"><Row label="一开始的好感" hint="点“重来”时会回到这个数"><Num label="一开始的好感" max={100} value={story.start} set={x => edit({story: {...get().project.story, start: x}})}/></Row></div>
    <h2>礼物</h2><div className="grp">
      <Row label="礼物加票" id="g-gv" hint="投票时，送了标 1 号或 2 号的礼物就给那边加票"><Switch label="礼物加票" id="st-gv" on={gift.votes} set={x => g({votes: x})}/></Row>
      <Row label="礼物加好感" id="g-ga" hint="投票时只加好感的礼物先攒着，投完再加"><Switch label="礼物加好感" id="st-ga" on={gift.aff} set={x => g({aff: x})}/></Row>
      <div className="gh" id="g-table-head"><span>每送 1 个</span><span>算哪边</span><span>票数</span><span>好感，可以填小数</span></div>
      {gift.table.map(x => { const side = sideOf(x.id); return <div className={'gr' + (hi === x.id ? ' hi' : '')} data-gift-row={x.id} key={x.id}><Pic g={x}/><span className="gn" title={x.name}>{x.name}<small>{x.price} 电池</small></span>
        <span className="gside" data-side={side} data-off={!gift.votes}><Seg label={x.name + '算哪边'} value={String(side) as '0' | '1' | '2'} set={v => mark(x.id, +v as Side)} options={[['1', '1 号'], ['2', '2 号'], ['0', '只加好感']]}/></span>
        {side ? <Num label={x.name + '票数'} min={1} value={x.votes} set={n => rule(x.id, {votes: n})}/> : <span className="gno" title="只加好感，不算票">—</span>}
        <Num label={x.name + '好感'} min={-100} max={100} decimals={3} step={0.1} value={x.aff} set={n => rule(x.id, {aff: n})}/><Ico icon={Trash2} label="删除" bad onClick={() => table(gift.table.filter(y => y.id !== x.id))}/></div>; })}
      <div className="gr"><Pic g={{icon: ''}}/><span className="gn">其他礼物</span><span className="gside gno">只加好感</span><span className="gno">—</span><Num label="其他礼物好感" min={-100} max={100} decimals={3} step={0.1} value={gift.other.aff} set={n => g({other: {aff: n}})}/><span/></div>
      <div className="row2" id="g-table-add"><Btn icon={Plus} kind="ghost" id="st-add" onClick={() => setAdd(true)}>添加礼物</Btn></div></div>
    <h2>通用</h2><div className="grp"><Row label="颜色"><Seg label="颜色" value={theme} set={x => act('app.set', {theme: x})} options={[['light', '浅色'], ['dark', '深色'], ['system', '跟随系统']]}/></Row>
      <Row label="新手教程" hint={live ? '先停止直播，再重新看' : '用练习剧情再走一遍'}><Btn icon={Compass} id="st-guide" disabled={live} onClick={openGuide}>重新看</Btn></Row></div>
    <p className="weak about">版本 {version}<br/>界面样式参考 Kimi Code（MIT 许可），图标来自 Lucide（ISC 许可）。许可原文在安装目录的“开源许可”里。</p>
    {add && <AddGift have={gift.table} put={table} close={() => setAdd(false)}/>}
  </div>;
}

/** 从直播间现有的礼物里挑，不用自己打名字 */
function AddGift({have, put, close}: {have: GiftRule[]; put: (t: GiftRule[]) => void; close: () => void}) {
  const room = useWorld(w => w.links.room.id || w.app.set.room), [all, setAll] = useState<RoomGift[] | null>(null), [bad, setBad] = useState(''), [find, setFind] = useState('');
  useEffect(() => { if (!room) return; call('room.gifts', {room}).then(setAll, (e: Error) => setBad(e.message)); }, [room]);
  const show = useMemo(() => (all ?? []).filter(x => !find.trim() || x.name.includes(find.trim())), [all, find]);
  const flip = (x: RoomGift) => {
    const hit = matchGiftRule(have, x);
    if (hit) return put(have.filter(y => y.id !== hit.id));
    if (have.length >= LIMITS.gifts) return toast('礼物太多了，先删掉一些', true);
    put([...have, {...x, votes: Math.max(1, Math.round(x.price / 10)), aff: 0.1}]);
  };
  return <Sheet title="添加礼物" close={close} wide>
    {!room || bad ? <div className="none"><span>{bad || '先到“连接”页填直播间号，这里就会列出那个直播间的礼物。'}</span><Btn id="st-demo" onClick={() => { put([...have, ...DEMO.filter(d => !matchGiftRule(have, d))]); close(); }}>先加三个示例，用来试</Btn></div>
      : !all ? <div className="none"><span>正在读取礼物</span></div>
      : <><p><Text label="找礼物" hint="找礼物" value={find} set={setFind}/></p><div className="gifts">{show.map(x => { const on = !!matchGiftRule(have, x); return <button type="button" key={x.id} aria-pressed={on} onClick={() => flip(x)}><Pic g={x}/><b>{x.name}</b><small>{x.price} 电池</small>{on && <em><I of={Check} size={12}/></em>}</button>; })}{!show.length && <div className="none"><span>没有找到</span></div>}</div></>}
    <footer><Btn kind="primary" onClick={close}>好了</Btn></footer></Sheet>;
}
