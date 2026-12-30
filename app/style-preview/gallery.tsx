import {useRef, useState, type ReactNode} from 'react';
import {Play, Pause, Plus, Trash2, Check, Scissors, Download, Gift as GiftIcon, Undo2, EyeOff, Zap} from 'lucide-react';
import {Button} from '@astryxdesign/core/Button';
import {IconButton} from '@astryxdesign/core/IconButton';
import {Switch} from '@astryxdesign/core/Switch';
import {Slider} from '@astryxdesign/core/Slider';
import {NumberInput} from '@astryxdesign/core/NumberInput';
import {TextInput} from '@astryxdesign/core/TextInput';
import {StatusDot} from '@astryxdesign/core/StatusDot';
import {AlertDialog} from '@astryxdesign/core/AlertDialog';
import {SegmentedControl, SegmentedControlItem} from '@astryxdesign/core/SegmentedControl';
import {Glass} from './glass';
import {Stage} from './stage';
import {cue} from './sim';

const CUES = [['ask', '弹出选项'], ['one', '1 号涨票'], ['two', '2 号涨票'], ['gift', '礼物加票'], ['hot', '最后 5 秒'], ['win1', '选中 1 号'], ['win2', '选中 2 号'], ['rise', '好感 +5'], ['fall', '好感 −3'], ['hide', '收起']] as const;
const Item = ({name, children}: {name: string; children: ReactNode}) => <div className="item"><span>{name}</span><div>{children}</div></div>;

export function Gallery() {
  const [on, setOn] = useState(true), [off, setOff] = useState(false), [vol, setVol] = useState(65), [num, setNum] = useState(10), [txt, setTxt] = useState('今晚想去哪里？'), [seg, setSeg] = useState('60');
  const [ask, setAsk] = useState(false), [pop, setPop] = useState(false), [toast, setToast] = useState(0), [load, setLoad] = useState(false), [cut, setCut] = useState(false), t = useRef(0);
  const say = () => { clearTimeout(t.current); setToast(Date.now()); t.current = window.setTimeout(() => setToast(0), 2200); };
  return <div className="gal">
    <section className="panel wide2">
      <header><h2>直播画面动画</h2><span className="tag">点一下，单独播放</span></header>
      <div className="motion"><Stage clear={false}/><div className="cues">{CUES.map(([k, l]) => <Button key={k} label={l} icon={<Play size={13}/>} onClick={() => cue(k)}/>)}</div></div>
    </section>
    <section className="panel">
      <header><h2>按键</h2></header>
      <Item name="主要"><Button variant="primary" label="开始" icon={<Play size={15}/>}/><Button variant="primary" label="完成" icon={<Check size={15}/>}/></Item>
      <Item name="普通"><Button label="弹出" icon={<Zap size={15}/>}/><Button label="收起" icon={<EyeOff size={15}/>}/><Button label="退回" icon={<Undo2 size={15}/>}/></Item>
      <Item name="轻"><Button variant="ghost" label="导出" icon={<Download size={15}/>}/><Button variant="ghost" label="添加" icon={<Plus size={15}/>}/></Item>
      <Item name="危险"><Button variant="destructive" label="删除" icon={<Trash2 size={15}/>} onClick={() => setAsk(true)}/></Item>
      <Item name="不能点"><Button label="暂停" icon={<Pause size={15}/>} isDisabled/><Button label="连接" isLoading={load} onClick={() => { setLoad(true); window.setTimeout(() => setLoad(false), 1600); }}/></Item>
      <Item name="图标"><IconButton label="暂停" tooltip="暂停" icon={<Pause size={16}/>}/><IconButton variant="ghost" label="删除" tooltip="删除" icon={<Trash2 size={16}/>}/><IconButton variant="primary" label="播放" tooltip="播放" icon={<Play size={16}/>}/></Item>
    </section>
    <section className="panel">
      <header><h2>开关和输入</h2></header>
      <Item name="开关"><Switch label="礼物加票" value={on} onChange={setOn}/><Switch label="加好感" value={off} onChange={setOff}/></Item>
      <Item name="选一个"><SegmentedControl label="时长" size="sm" value={seg} onChange={setSeg}><SegmentedControlItem value="60" label="60 秒"/><SegmentedControlItem value="120" label="2 分钟"/><SegmentedControlItem value="own" label="自己填"/></SegmentedControl></Item>
      <Item name="滑块"><Slider label="底色浓度" isLabelHidden value={vol} valueDisplay="text" formatValue={v => v + '%'} width={220} onChange={(v: number) => setVol(v)}/></Item>
      <Item name="数字"><NumberInput label="票数" isLabelHidden value={num} units="票" width={130} onChange={setNum}/></Item>
      <Item name="文字"><TextInput label="问题" isLabelHidden value={txt} width={220} onChange={setTxt}/></Item>
      <Item name="状态"><span className="st"><StatusDot variant="success" label="正常"/>正常</span><span className="st"><StatusDot variant="warning" isPulsing label="重连中"/>重连中</span><span className="st"><StatusDot variant="error" label="断开"/>断开</span></Item>
    </section>
    <section className="panel wide2">
      <header><h2>弹窗和玻璃浮层</h2><span className="tag">玻璃只用在这些小东西上</span></header>
      <div className="glassy"><div className="under" aria-hidden="true"><i/><i/><i/><b>60</b><i/><i/></div>
        <div className="floats">
          <Glass><button id="g-toast" onClick={say}><Check size={16}/>弹提示</button></Glass>
          <Glass><button id="g-pop" aria-expanded={pop} onClick={() => setPop(!pop)}><GiftIcon size={16}/>加礼物</button></Glass>
          <Glass><button id="g-ask" onClick={() => setAsk(true)}><Trash2 size={16}/>确认窗</button></Glass>
          <Glass bend={34}><button id="g-cut" onClick={() => { setCut(true); window.setTimeout(() => setCut(false), 1100); }}><Scissors size={16}/>剪断</button></Glass>
        </div>
        <svg className={'demo' + (cut ? ' cut' : '')} viewBox="0 0 600 40" preserveAspectRatio="none" aria-hidden="true"><path pathLength="100" d="M0 32C200 32 380 8 600 8"/></svg>
        {pop && <div className="menuwrap"><Glass className="menu" bend={40}>{[['礼物 A', '1 电池'], ['礼物 B', '52 电池'], ['礼物 C', '1000 电池']].map(([n, p]) => <button key={n} onClick={() => { setPop(false); say(); }}><GiftIcon size={16}/>{n}<small>{p}</small></button>)}</Glass></div>}
      </div>
    </section>
    {toast > 0 && <div className="toast" key={toast} role="status"><Glass><span><Check size={16}/>已存好</span></Glass></div>}
    <AlertDialog isOpen={ask} onOpenChange={setAsk} title="删除这张卡片？" description="连着它的线也会一起剪断。删错了可以点“退回”。" actionLabel="删除" cancelLabel="不删" onAction={() => { setAsk(false); say(); }}/>
  </div>;
}
