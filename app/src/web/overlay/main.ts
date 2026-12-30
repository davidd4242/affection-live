import type {OverlayPush} from '../../shared/types.ts';
import {mountOverlay} from './render.ts';
import './overlay.css';

const q = new URLSearchParams(location.search);
document.documentElement.style.cssText = 'height:100%;overflow:hidden;background:' + (q.get('bg') === 'green' ? '#00b140' : 'transparent');
document.body.style.cssText = 'margin:0;height:100%;overflow:hidden;background:transparent';
const view = mountOverlay(document.body);
/** OBS 里填的宽高不是 1920×1080 时也按比例放满 */
const size = () => { (document.querySelector('.ov') as HTMLElement).style.transform = `scale(${Math.min(innerWidth / 1920, innerHeight / 1080)})`; };
addEventListener('resize', size); size();

let wait = 500;
/** 软件没开或重开时一直重试，OBS 里不用手动刷新 */
function connect() {
  const ws = new WebSocket(`ws://${location.host}/ws/overlay${location.search}`);
  ws.onopen = () => { wait = 500; };
  ws.onmessage = e => { const m = JSON.parse(e.data) as OverlayPush; m.type === 'overlay' ? view.state(m.overlay) : view.fx(m.fx); };
  ws.onclose = () => { setTimeout(connect, wait); wait = Math.min(4000, wait * 1.6); };
}
connect();
