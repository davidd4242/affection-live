import {useRef, useState} from 'react';
import {Check, Copy, Download, EllipsisVertical, FileText, FolderOpen, Package, PencilLine, Plus, Trash2, Upload} from 'lucide-react';
import type {ProjectInfo} from '../../shared/types.ts';
import {LIMITS} from '../../shared/defaults.ts';
import {Btn, Dialog, I, Ico, Menu, Sheet, Text, toast} from './kit';
import {act, call, flush, useWorld} from './net';

const ago = (t: number) => { const m = (Date.now() - t) / 60_000, d = new Date(t); return m < 1 ? '刚刚' : m < 60 ? `${Math.floor(m)} 分钟前` : m < 1440 && d.getDate() === new Date().getDate() ? `今天 ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}` : `${d.getMonth() + 1} 月 ${d.getDate()} 日`; };
type Found = {text: string; title: string; kind: 'template' | 'project'; asks: number; ends: number};
const HAS: [string, boolean, boolean][] = [['问题、选项、连线', true, true], ['投票和礼物设置', false, true], ['名字、头像、外观', false, true], ['走到哪里了', false, true]];

export function FilesPage() {
  const list = useWorld(w => w.list), cur = useWorld(w => w.project.id), live = useWorld(w => w.run.on), pick = useRef<HTMLInputElement>(null);
  const [menu, setMenu] = useState<{at: {x: number; y: number}; p: ProjectInfo} | null>(null), [name, setName] = useState<{id: string; title: string} | null>(null), [out, setOut] = useState<ProjectInfo | null>(null), [del, setDel] = useState<ProjectInfo | null>(null), [found, setFound] = useState<Found | null>(null), [over, setOver] = useState(false), [swap, setSwap] = useState<ProjectInfo | null>(null);
  const read = async (f?: File) => { if (!f) return; if (f.size > LIMITS.file) return toast('这个文件太大了，请换一个', true); const text = await f.text(); call('project.check', {text}).then(r => setFound({...r, text}), (e: Error) => toast(e.message, true)); };
  const save = async (p: ProjectInfo, kind: 'template' | 'project') => {
    setOut(null); flush();
    try { const f = await call('project.export', {id: p.id, kind}), a = document.createElement('a'), u = URL.createObjectURL(new Blob([f.text], {type: 'application/json'})); a.href = u; a.download = f.name; a.click(); setTimeout(() => URL.revokeObjectURL(u), 10_000); } catch (e) { toast((e as Error).message, true); }
  };
  const open = (p: ProjectInfo) => { if (p.id === cur) return; if (live) return setSwap(p); flush(); void act('project.open', {id: p.id}, `已打开“${p.title}”`); };
  const rename = () => { if (!name) return; if (name.title.trim()) void act('project.rename', {id: name.id, title: name.title.trim()}); setName(null); };
  return <div className={'doc wide page' + (over ? ' drop' : '')} onDragOver={e => { e.preventDefault(); setOver(true); }} onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setOver(false); }} onDrop={e => { e.preventDefault(); setOver(false); void read(e.dataTransfer.files[0]); }}>
    <header className="dhead"><h1>文件</h1><input ref={pick} type="file" accept=".json,application/json" hidden onChange={e => { const f = e.target.files?.[0]; e.target.value = ''; void read(f); }}/><Btn icon={Upload} id="fl-in" onClick={() => pick.current!.click()}>导入</Btn><Btn kind="primary" icon={Plus} id="fl-new" onClick={() => act('project.new', {title: '新剧情'}, '已新建')}>新建</Btn></header>
    <div className="grp files">{list.map(p => <div className={'file' + (p.id === cur ? ' on' : '')} key={p.id}>
      <button type="button" className="hit" aria-label={`打开 ${p.title}`} onClick={() => open(p)}/><i><I of={p.id === cur ? FolderOpen : FileText}/></i><span><b>{p.title}</b><small>{p.asks} 个问题，{p.ends} 个结局 · {ago(p.updated)}</small></span>{p.id === cur && <em><I of={Check} size={13}/>打开中</em>}
      <Btn icon={Download} sm onClick={() => setOut(p)}>导出</Btn><Ico icon={EllipsisVertical} label="更多" onClick={e => { const r = e.currentTarget.getBoundingClientRect(); setMenu({at: {x: r.right - 172, y: r.bottom + 6}, p}); }}/></div>)}</div>
    <p className="weak">改动会自动保存。把别人发来的文件拖到这里，也能导入。</p>
    {menu && <Menu at={menu.at} close={() => setMenu(null)} items={[{icon: PencilLine, text: '改名', run: () => setName({id: menu.p.id, title: menu.p.title})}, {icon: Copy, text: '复制一份', run: () => { flush(); void act('project.copy', {id: menu.p.id}, '已复制'); }}, '-', {icon: Trash2, text: '删除', bad: true, run: () => setDel(menu.p)}]}/>}
    {name && <Sheet title="改名" close={() => setName(null)}><p><Text label="名字" auto max={40} value={name.title} set={v => setName({...name, title: v})} onEnter={rename}/></p><footer><Btn onClick={() => setName(null)}>取消</Btn><Btn kind="primary" onClick={rename}>好了</Btn></footer></Sheet>}
    {out && <Sheet title="导出哪一种？" close={() => setOut(null)} wide><div className="ways">{([['template', FileText, '模板', '发给别人用', 1], ['project', Package, '整个工程', '搬到另一台电脑', 2]] as const).map(([k, icon, t, s, i]) => <button type="button" key={k} id={'out-' + k} onClick={() => save(out, k)}><I of={icon} size={22}/><b>{t}</b><small>{s}</small><ul>{HAS.map(h => <li key={h[0]} className={h[i] ? '' : 'no'}><I of={h[i] ? Check : Plus} size={13}/>{h[0]}</li>)}</ul></button>)}</div><p className="weak">两种都不含直播间号和登录信息。</p><footer><Btn onClick={() => setOut(null)}>取消</Btn></footer></Sheet>}
    {found && <Dialog title={`导入“${found.title}”？`} text={`${found.kind === 'project' ? '整个工程' : '模板'}：${found.asks} 个问题，${found.ends} 个结局。会存成新的一份，不会盖掉原来的。${live ? '现在正在开播，导入后会停下来。' : ''}`} yes="导入" run={() => { flush(); void act('project.import', {text: found.text}, '已导入'); }} close={() => setFound(null)}/>}
    {swap && <Dialog title="正在开播，要换剧情吗？" text={`打开“${swap.title}”后，现在的投票会停下来。`} yes="换过去" run={() => { flush(); void act('project.open', {id: swap.id}); }} close={() => setSwap(null)}/>}
    {del && <Dialog bad title={`删除“${del.title}”？`} text="删除后找不回来。需要的话可以先导出一份。" yes="删除" no="不删" run={() => act('project.remove', {id: del.id}, '已删除')} close={() => setDel(null)}/>}
  </div>;
}
