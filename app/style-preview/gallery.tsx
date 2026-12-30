import {useState} from 'react';
import {Check, ChevronDown, Copy, Download, Flag, Pause, Play, Plus, Scissors, Trash2, Undo2} from 'lucide-react';
import {Btn, Dialog, I, Ico, Menu, Num, Range, Row, Seg, Switch, Text, toast} from './kit';
import {Glass} from './glass';
import {Stage} from './stage';
import {cue} from './sim';

const CUES: [Parameters<typeof cue>[0], string][] = [['ask', '弹出选项'], ['one', '1 号涨票'], ['two', '2 号涨票'], ['gift', '礼物加票'], ['hot', '最后 5 秒'], ['win1', '选中 1 号'], ['win2', '选中 2 号'], ['rise', '好感 +5'], ['fall', '好感 −3'], ['hide', '收起']];
export function Gallery() {
  const [on, setOn] = useState(true), [off, setOff] = useState(false), [seg, setSeg] = useState('60'), [n, setN] = useState(10), [r, setR] = useState(65), [t, setT] = useState('今晚想去哪里？');
  const [menu, setMenu] = useState<{x: number; y: number} | null>(null), [dlg, setDlg] = useState(false), [cut, setCut] = useState(0);
  return <div className="doc wide page"><h1>按键和动画</h1>
    <h2>直播画面</h2><div className="cues"><div className="tiny"><Stage clear={false}/></div><div>{CUES.map(([k, name]) => <Btn key={k} icon={Play} onClick={() => cue(k)}>{name}</Btn>)}</div></div>
    <h2>按键</h2><div className="grp">
      <Row label="主要"><span className="set"><Btn kind="primary" icon={Play}>开始</Btn><Btn kind="primary">完成</Btn></span></Row>
      <Row label="普通"><span className="set"><Btn icon={Plus}>添加</Btn><Btn>−5</Btn><Btn>+5</Btn><Btn kind="line" icon={Download}>导出</Btn></span></Row>
      <Row label="轻一点"><span className="set"><Btn kind="ghost" icon={Undo2}>退回</Btn><Btn disabled>不能点</Btn><Btn kind="bad" icon={Trash2} id="g-ask" onClick={() => setDlg(true)}>删除</Btn></span></Row>
      <Row label="图标"><span className="set"><Ico icon={Pause} label="暂停"/><Ico icon={Undo2} label="退回"/><Ico icon={Copy} label="复制" on/><Ico icon={Trash2} label="删除" bad/></span></Row></div>
    <h2>开关和输入</h2><div className="grp">
      <Row label="开关"><span className="set"><Switch label="示例开关一" on={on} set={setOn}/><Switch label="示例开关二" on={off} set={setOff}/></span></Row>
      <Row label="选一个"><Seg label="时长" value={seg} set={setSeg} options={[['60', '60 秒'], ['120', '2 分钟'], ['me', '自己填']]}/></Row>
      <Row label="数字"><Num label="票数" unit="票" value={n} set={setN}/></Row>
      <Row label="文字"><Text label="问题" value={t} set={setT}/></Row>
      <Row label="滑块"><span className="rv"><Range label="浓度" min={0} max={100} value={r} set={setR}/><b>{r}%</b></span></Row>
      <Row label="状态"><span className="set say"><span><i className="dot ok"/>已连接</span><span><i className="dot run"/>投票中</span><span><i className="dot bad"/>断开</span><span><i className="dot"/>没开</span></span></Row></div>
    <h2>弹出来的</h2><div className="grp">
      <Row label="菜单"><Btn id="g-menu" onClick={e => { const b = e.currentTarget.getBoundingClientRect(); setMenu({x: b.left, y: b.bottom + 6}); }}>更多<I of={ChevronDown} size={14}/></Btn></Row>
      <Row label="提示"><Btn icon={Check} id="g-toast" onClick={() => toast('已保存')}>弹一个提示</Btn></Row>
      <Row label="确认"><Btn onClick={() => setDlg(true)}>弹一个确认</Btn></Row>
      <Row label="剪线" hint="指着线出现剪刀，点一下剪断"><div className="snipdemo"><svg viewBox="0 0 260 60" aria-hidden key={cut} className={cut % 2 ? 'gone' : ''}><path pathLength="1" d="M8 46C70 46 70 14 130 30"/><path pathLength="1" d="M252 14C190 14 190 46 130 30"/></svg><Glass bend={30}><button type="button" id="g-cut" onClick={() => setCut(cut + 1)}><I of={cut % 2 ? Undo2 : Scissors} size={14}/>{cut % 2 ? '接回' : '剪断'}</button></Glass></div></Row></div>
    {menu && <Menu at={menu} close={() => setMenu(null)} items={[{icon: Copy, text: '复制', hint: '⌘D', run: () => toast('已复制')}, {icon: Flag, text: '设为结局', run: () => toast('已设置')}, '-', {icon: Trash2, text: '删除', bad: true, run: () => setDlg(true)}]}/>}
    {dlg && <Dialog title="删除这张卡片？" text="连着的线也会一起剪断。删错了可以点“退回”。" yes="删除" run={() => toast('已删除')} close={() => setDlg(false)}/>}
  </div>;
}
