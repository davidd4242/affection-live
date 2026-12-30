import {useEffect, useState} from 'react';
import {createRoot} from 'react-dom/client';
import {FolderOpen, Heart, Palette, Plug, Radio, Settings, Waypoints, type LucideIcon} from 'lucide-react';
import {I, Toasts} from './kit';
import {Live} from './live';
import {Timeline} from './timeline';
import {LookPage} from './look';
import {ConnectPage, roomDot} from './connect';
import {FilesPage} from './files';
import {SettingsPage} from './settings';
import {flush, get, ready, start, useWorld} from './net';
import './tokens.css'; import './kit.css'; import './app.css'; import './timeline.css';

const PAGES = {live: Live, line: Timeline, look: LookPage, link: ConnectPage, file: FilesPage, set: SettingsPage};
type Page = keyof typeof PAGES;
const NAV: [Page, LucideIcon, string][] = [['live', Radio, '直播'], ['line', Waypoints, '时间线'], ['look', Palette, '外观'], ['link', Plug, '连接'], ['file', FolderOpen, '文件'], ['set', Settings, '设置']];
const dark = matchMedia('(prefers-color-scheme:dark)');

function App() {
  const up = useWorld(w => w.up), ok = useWorld(() => ready()), theme = useWorld(w => w.app?.set.theme ?? 'light'), notice = useWorld(w => w.app?.notice ?? ''), room = useWorld(w => w.links?.room), obs = useWorld(w => w.links?.obs ?? 0), sim = useWorld(w => !!w.links?.sim);
  const [page, setPage] = useState<Page>('live'), [sys, setSys] = useState(dark.matches), [hush, setHush] = useState('');
  useEffect(() => { const f = () => setSys(dark.matches); dark.addEventListener('change', f); return () => dark.removeEventListener('change', f); }, []);
  const mode = theme === 'system' ? (sys ? 'dark' : 'light') : theme, Now = PAGES[page];
  return <div className="shell" data-mode={mode}>
    {!up && ok && <div className="ribbon bad">和后台断开了，正在重连</div>}
    {notice && notice !== hush && <div className="ribbon"><span>{notice}</span><button type="button" onClick={() => setHush(notice)}>知道了</button></div>}
    <div className="app">
      <nav aria-label="页面"><div className="me"><i><Heart size={13} fill="currentColor" strokeWidth={0}/></i><b>好感度互动</b></div>
        {NAV.map(([p, icon, t]) => <button type="button" key={p} id={'nav-' + p} className={p === 'set' ? 'last' : ''} aria-current={page === p ? 'page' : undefined} onClick={() => setPage(p)}><I of={icon}/><span>{t}</span></button>)}
        <div className="links"><button type="button" onClick={() => setPage('link')}><i className={'dot ' + (room ? roomDot(room.state) : '')}/>直播间</button><button type="button" onClick={() => setPage('link')}><i className={'dot' + (obs ? ' ok' : '')}/>OBS</button>{sim && <button type="button" onClick={() => setPage('link')}><i className="dot run"/>模拟中</button>}</div></nav>
      <main key={page} data-page={page}>{ok ? <Now/> : <div className="wait"><i className="spin"/>正在打开</div>}</main>
    </div><Toasts/>
  </div>;
}
start();
/* 正在开播时，关窗口前先问一句 */
addEventListener('beforeunload', e => { flush(); if (get()?.run?.on) e.preventDefault(); });
createRoot(document.getElementById('root')!).render(<App/>);
