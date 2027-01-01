import {useEffect, useState} from 'react';
import {AppWindow, Copy, Gift, LogOut, MessageSquare, Play, Plug, QrCode, Square, Unplug} from 'lucide-react';
import {Btn, Row, Seg, Text, toast} from './kit';
import {act, useWorld} from './net';

const STATE = {off: ['', '没连'], connecting: ['warn', '正在连'], on: ['ok', '已连上'], retry: ['warn', '正在重连'], error: ['bad', '连不上']} as const;
export const roomDot = (s: keyof typeof STATE) => STATE[s][0];

export function ConnectPage() {
  const {room, obs, sim} = useWorld(w => w.links), app = useWorld(w => w.app), table = useWorld(w => w.project.gift.table), on = useWorld(w => w.run.on), [id, setId] = useState(room.id || app.set.room), [speed, setSpeed] = useState<'3' | '10' | '40'>('10'), [busy, setBusy] = useState(false);
  useEffect(() => { if (room.id) setId(room.id); }, [room.id]);
  const live = room.state !== 'off' && room.state !== 'error', go = () => { if (!/^\d+$/.test(id.trim())) return toast('直播间号只有数字', true); void act('room.connect', {room: id.trim()}); };
  const copy = () => {
    dispatchEvent(new Event('guide-copied'));
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(app.overlayUrl).then(() => toast('已复制，去 OBS 里粘贴'), () => toast('复制不了，请手动选中地址', true));
    } else {
      toast('复制不了，请手动选中地址', true);
    }
  };
  const [dot, word] = STATE[room.state];
  return <div className="doc wide page"><h1>连接</h1>
    <h2>直播间</h2><div className="grp" id="g-room">
      <Row label="登录" hint={room.login ? '登录信息只加密存在这台电脑，不会导出' : '建议用小号，用手机 B 站扫码'}>{room.login ? <span className="set"><span className="who1"><i className="dot ok"/>{room.user}</span><Btn kind="ghost" icon={LogOut} onClick={() => act('room.logout', {}, '已退出登录')}>退出</Btn></span>
        : <Btn icon={QrCode} id="cn-login" disabled={busy} onClick={() => { setBusy(true); void act('room.login', {}).finally(() => setBusy(false)); }}>{busy ? '等你扫码' : '扫码登录'}</Btn>}</Row>
      <Row label="直播间号"><span className="set"><Text id="cn-room" label="直播间号" hint="只填数字" max={12} value={id} set={v => setId(v.replace(/\D/g, ''))} onEnter={go}/>{live ? <Btn icon={Unplug} id="cn-off" onClick={() => act('room.disconnect', {})}>断开</Btn> : <Btn kind="primary" icon={Plug} id="cn-on" disabled={!id} onClick={go}>连接</Btn>}</span></Row>
      <Row label="状态"><span className="who1"><i className={'dot ' + dot}/>{room.message || (room.state === 'on' && room.live === false ? '已连上 · 没开播' : word)}{room.state === 'on' && room.title && <small>{room.title}</small>}</span></Row></div>
    {!room.login && live && <p className="tipbar">没登录收不到礼物，大部分弹幕也会漏。请扫码登录，建议用小号。</p>}

    <h2>OBS</h2><div className="grp" id="g-obs">
      <Row label="画面地址"><span className="set addr"><code>{app.overlayUrl}</code><Btn kind="primary" icon={Copy} id="cn-copy" onClick={copy}>复制</Btn></span></Row>
      <ol className="steps">{[['点“＋”', '选“浏览器”'], ['贴地址', '粘贴到网址'], ['填大小', '宽 1920，高 1080'], ['填帧率', '勾自定义，填 60']].map(([a, b], i) => <li key={a}><i>{i + 1}</i><b>{a}</b><small>{b}</small></li>)}</ol>
      <Row label="状态"><span className="who1"><i className={'dot' + (obs ? ' ok' : '')}/>{obs ? 'OBS 已经打开画面' : '还没有打开'}</span></Row>
      {app.desktop && <Row label="绿底窗口" hint="上面的方法不行时才用，OBS 里用窗口采集再抠掉绿色"><Btn icon={AppWindow} id="cn-green" onClick={() => act('window.green', {on: true})}>打开</Btn></Row>}</div>

    <h2>模拟观众</h2><div className="grp" id="g-sim">
      <Row label="假装有人发弹幕和送礼" hint={on ? '不开播也能完整试一遍' : '先到“直播”页点“开始”，好感到了才会弹选项'}><span className="set"><Seg label="快慢" value={speed} set={v => { setSpeed(v); if (sim) void act('sim.start', {speed: +v}); }} options={[['3', '慢'], ['10', '中'], ['40', '快']]}/>{sim ? <Btn icon={Square} id="sim-off" onClick={() => act('sim.stop', {})}>停止</Btn> : <Btn kind="primary" icon={Play} id="sim-on" onClick={() => act('sim.start', {speed: +speed})}>开始模拟</Btn>}</span></Row>
      <Row label="试一条"><span className="set"><Btn icon={MessageSquare} id="sim-1" onClick={() => act('sim.say', {side: 1})}>弹幕 1</Btn><Btn icon={MessageSquare} id="sim-2" onClick={() => act('sim.say', {side: 2})}>弹幕 2</Btn>{table[0] ? <Btn icon={Gift} id="sim-g" onClick={() => act('sim.gift', {gift: table[0].id, count: 1})}>{table[0].name}</Btn> : <small className="weak">礼物表是空的，到“设置”里添加</small>}</span></Row></div>
  </div>;
}
