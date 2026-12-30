import {useEffect, useMemo, useState} from 'react';
import {Check, Compass, Gift as GiftIcon, Plus, Trash2} from 'lucide-react';
import type {GiftRule, GiftSet, RoomGift, VoteSet} from '../../shared/types.ts';
import {LIMITS} from '../../shared/defaults.ts';
import {Btn, I, Ico, Num, Row, Seg, Sheet, Switch, Text, toast} from './kit';
import {openGuide} from './guide';
import {act, call, edit, get, useWorld} from './net';

const DEMO: GiftRule[] = [{id: 'demo-a', name: '示例礼物 A', icon: '', price: 1, votes: 1, aff: 0}, {id: 'demo-b', name: '示例礼物 B', icon: '', price: 52, votes: 10, aff: 1}, {id: 'demo-c', name: '示例礼物 C', icon: '', price: 1000, votes: 100, aff: 5}];
const Pic = ({g}: {g: {icon: string}}) => <i className="pic">{g.icon ? <img src={g.icon} alt="" loading="lazy" referrerPolicy="no-referrer"/> : <I of={GiftIcon} size={14}/>}</i>;

export function SettingsPage() {
  const project = useWorld(w => w.project), {theme} = useWorld(w => w.app.set), version = useWorld(w => w.app.version), live = useWorld(w => w.run.on), {vote, gift, story} = project, [add, setAdd] = useState(false);
  const v = (p: Partial<VoteSet>) => edit({vote: {...get().project.vote, ...p}}), g = (p: Partial<GiftSet>) => edit({gift: {...get().project.gift, ...p}}), rule = (id: string, p: Partial<GiftRule>) => g({table: get().project.gift.table.map(x => x.id === id ? {...x, ...p} : x)});
  /** 改礼物表时，把已经删掉的代表礼物也清掉 */
  const table = (t: GiftRule[]) => g({table: t, pick: get().project.gift.pick.map(id => t.some(x => x.id === id) ? id : '') as [string, string]});
  /** 同一种礼物只能代表一边；代表礼物至少算 1 票 */
  const stand = (i: 0 | 1, id: string) => { const now = get().project.gift; g({pick: now.pick.map((x, n) => n === i ? id : x === id ? '' : x) as [string, string], table: now.table.map(x => x.id === id ? {...x, votes: Math.max(1, x.votes)} : x)}); };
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
      <Row label="礼物加票" id="g-gv" hint="可以一直送，每次都加"><Switch label="礼物加票" id="st-gv" on={gift.votes} set={x => g({votes: x})}/></Row>
      <Row label="礼物加好感" id="g-ga" hint="不在投票时也会加"><Switch label="礼物加好感" id="st-ga" on={gift.aff} set={x => g({aff: x})}/></Row>
      {([0, 1] as const).map(i => { const now = gift.table.find(x => x.id === gift.pick[i]); return <Row key={i} id={'g-p' + (i + 1)} label={`代表 ${i + 1} 号的礼物`} hint={i ? undefined : gift.votes ? '送了就直接投这一边，不用发弹幕；会写在选项上' : '先打开上面的“礼物加票”'}>
        <span className="set">{now && <Pic g={now}/>}<select id={'st-pick-' + (i + 1)} aria-label={`代表 ${i + 1} 号的礼物`} disabled={!gift.votes} value={now?.id ?? ''} onChange={e => e.target.value === '+' ? setAdd(true) : stand(i, e.target.value)}><option value="">不用</option>{gift.table.map(x => <option key={x.id} value={x.id}>{x.name}</option>)}<option value="+">添加礼物…</option></select></span></Row>; })}
      <div className="gh" id="g-table-head"><span>每送 1 个</span><span>票数</span><span>好感</span></div>
      {gift.table.map(x => <div className="gr" key={x.id}><Pic g={x}/><span>{x.name}<small>{x.price} 电池</small></span><Num label={x.name + '票数'} min={gift.pick.includes(x.id) ? 1 : 0} value={x.votes} set={n => rule(x.id, {votes: n})}/><Num label={x.name + '好感'} min={-100} max={100} value={x.aff} set={n => rule(x.id, {aff: n})}/><Ico icon={Trash2} label="删除" bad onClick={() => table(gift.table.filter(y => y.id !== x.id))}/></div>)}
      <div className="gr"><Pic g={{icon: ''}}/><span>其他礼物</span><Num label="其他礼物票数" value={gift.other.votes} set={n => g({other: {...gift.other, votes: n}})}/><Num label="其他礼物好感" min={-100} max={100} value={gift.other.aff} set={n => g({other: {...gift.other, aff: n}})}/><span/></div>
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
  const ids = new Set(have.map(x => x.id)), show = useMemo(() => (all ?? []).filter(x => !find.trim() || x.name.includes(find.trim())), [all, find]);
  const flip = (x: RoomGift) => { if (ids.has(x.id)) return put(have.filter(y => y.id !== x.id)); if (have.length >= LIMITS.gifts) return toast('礼物太多了，先删掉一些', true); put([...have, {...x, votes: Math.max(1, Math.round(x.price / 10)), aff: 0}]); };
  return <Sheet title="添加礼物" close={close} wide>
    {!room || bad ? <div className="none"><span>{bad || '先到“连接”页填直播间号，这里就会列出那个直播间的礼物。'}</span><Btn id="st-demo" onClick={() => { put([...have, ...DEMO.filter(d => !ids.has(d.id))]); close(); }}>先加三个示例，用来试</Btn></div>
      : !all ? <div className="none"><span>正在读取礼物</span></div>
      : <><p><Text label="找礼物" hint="找礼物" value={find} set={setFind}/></p><div className="gifts">{show.map(x => <button type="button" key={x.id} aria-pressed={ids.has(x.id)} onClick={() => flip(x)}><Pic g={x}/><b>{x.name}</b><small>{x.price} 电池</small>{ids.has(x.id) && <em><I of={Check} size={12}/></em>}</button>)}{!show.length && <div className="none"><span>没有找到</span></div>}</div></>}
    <footer><Btn kind="primary" onClick={close}>好了</Btn></footer></Sheet>;
}
