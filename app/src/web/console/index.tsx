import {useEffect, useRef, useState} from 'react';
import {createRoot} from 'react-dom/client';
import {FolderOpen, Heart, Palette, Plug, Radio, ScrollText, Settings, Waypoints, type LucideIcon} from 'lucide-react';
import {LIMITS} from '../../shared/defaults.ts';
import {I, Toasts, toast} from './kit';
import {Live} from './live';
import {Timeline} from './timeline';
import {LookPage} from './look';
import {ConnectPage, roomDot} from './connect';
import {LogPage, type SetupGiftTarget} from './log';
import {FilesPage} from './files';
import {SettingsPage} from './settings';
import {Guide, type GuideMode} from './guide';
import {edit, flush, get, ready, start, useWorld} from './net';
import './tokens.css'; import './kit.css'; import './app.css'; import './timeline.css';

type Page = 'live' | 'line' | 'look' | 'link' | 'log' | 'file' | 'set';
const NAV: [Page, LucideIcon, string][] = [['live', Radio, '直播'], ['line', Waypoints, '时间线'], ['look', Palette, '外观'], ['link', Plug, '连接'], ['log', ScrollText, '日志'], ['file', FolderOpen, '文件'], ['set', Settings, '设置']];
const dark = matchMedia('(prefers-color-scheme:dark)');

function App() {
  const up = useWorld(w => w.up), ok = useWorld(() => ready()), theme = useWorld(w => w.app?.set.theme ?? 'light'), notice = useWorld(w => w.app?.notice ?? ''), room = useWorld(w => w.links?.room), obs = useWorld(w => w.links?.obs ?? 0), sim = useWorld(w => !!w.links?.sim), guiding = useWorld(w => !!w.app?.guiding);
  const [page, setPage] = useState<Page>('live'), [sys, setSys] = useState(dark.matches), [hush, setHush] = useState(''), [guide, setGuide] = useState<GuideMode | null>(null), [focusGift, setFocusGift] = useState('');
  const auto = useRef(false);
  const setupGift = (g: SetupGiftTarget) => {
    const cur = get().project.gift;
    const trimmed = g.name.trim();
    const exist = cur.table.find(x => x.id === g.id) ?? (trimmed ? cur.table.find(x => x.name.trim() === trimmed) : undefined);
    if (!exist) {
      if (cur.table.length >= LIMITS.gifts) return toast('礼物太多了，先删掉一些', true);
      edit({gift: {...cur, table: [...cur.table, {id: g.id, name: g.name || g.id, icon: g.icon || '', price: 0, votes: 1, aff: 0.1}]}});
      flush();
    }
    setFocusGift(exist ? exist.id : g.id);
    setPage('set');
  };
  useEffect(() => { const f = () => setSys(dark.matches); dark.addEventListener('change', f); return () => dark.removeEventListener('change', f); }, []);
  useEffect(() => {
    if (!ok || auto.current) return;
    auto.current = true;
    const w = get();
    if (w.app.guiding) setGuide('run');
    else if (!w.app.set.guided && !w.run.on) setGuide('welcome');
  }, [ok]);
  useEffect(() => {
    const onOpen = () => {
      const w = get();
      if (w.run?.on && !w.app?.guiding) return toast('先停止直播，再开始练习', true);
      setGuide(w.app?.guiding ? 'run' : 'welcome');
    };
    addEventListener('guide', onOpen);
    return () => removeEventListener('guide', onOpen);
  }, []);
  const mode = theme === 'system' ? (sys ? 'dark' : 'light') : theme;
  const view = () => {
    switch (page) {
      case 'live': return <Live goLink={() => setPage('link')} goLog={() => setPage('log')}/>;
      case 'line': return <Timeline/>;
      case 'look': return <LookPage/>;
      case 'link': return <ConnectPage/>;
      case 'log': return <LogPage onSetupGift={setupGift}/>;
      case 'file': return <FilesPage/>;
      case 'set': return <SettingsPage focusGift={focusGift} onFocused={() => setFocusGift('')}/>;
    }
  };
  return <div className="shell" data-mode={mode}>
    {!up && ok && <div className="ribbon bad">和后台断开了，正在重连</div>}
    {guiding && <div className="ribbon">新手练习中，不会改动你原来的内容</div>}
    {notice && notice !== hush && <div className="ribbon"><span>{notice}</span><button type="button" onClick={() => setHush(notice)}>知道了</button></div>}
    <div className="app">
      <nav aria-label="页面"><div className="me"><i><Heart size={13} fill="currentColor" strokeWidth={0}/></i><b>好感度互动</b></div>
        {NAV.map(([p, icon, t]) => <button type="button" key={p} id={'nav-' + p} className={p === 'set' ? 'last' : ''} aria-current={page === p ? 'page' : undefined} onClick={() => setPage(p)}><I of={icon}/><span>{t}</span></button>)}
        <div className="links"><button type="button" onClick={() => setPage('link')}><i className={'dot ' + (room ? roomDot(room.state) : '')}/>直播间</button><button type="button" onClick={() => setPage('link')}><i className={'dot' + (obs ? ' ok' : '')}/>OBS</button>{sim && <button type="button" onClick={() => setPage('link')}><i className="dot run"/>模拟中</button>}</div></nav>
      <main key={page} data-page={page}>{ok ? view() : <div className="wait"><i className="spin"/>正在打开</div>}</main>
    </div><Toasts/>
    {ok && guide && <Guide initialMode={guide} go={p => setPage(p)} close={to => { setGuide(null); if (to) setPage(to); }}/>}
  </div>;
}
start();
/* 正在开播时，关窗口前先问一句 */
addEventListener('beforeunload', e => { flush(); if (get()?.run?.on && !get()?.app?.guiding) e.preventDefault(); });
createRoot(document.getElementById('root')!).render(<App/>);
