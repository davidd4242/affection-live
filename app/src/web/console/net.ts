import {useSyncExternalStore} from 'react';
import type {AppInfo, Cmd, Commands, ConsolePush, Fx, Links, Log, OverlayState, Project, ProjectInfo, ProjectPatch, Reply, Run} from '../../shared/types.ts';
import {LIMITS} from '../../shared/defaults.ts';
import {toast} from './kit';

/** 中控台只负责显示和发命令，真正的状态都在后台引擎里。 */
export type World = {up: boolean; client: string; app: AppInfo; list: ProjectInfo[]; project: Project; run: Run; links: Links; log: Log[]; overlay: OverlayState};
let world: Partial<World> = {up: false, log: []};
const subs = new Set<() => void>(), fxs = new Set<(f: Fx) => void>(), overs = new Set<(o: OverlayState) => void>();
const put = (p: Partial<World>) => { world = {...world, ...p}; subs.forEach(f => f()); };
const sub = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };
export const get = () => world as World;
export const ready = () => !!(world.app && world.project && world.run && world.links && world.list && world.overlay);
export const useWorld = <T>(pick: (w: World) => T): T => useSyncExternalStore(sub, () => pick(world as World));
export const onFx = (f: (x: Fx) => void) => { fxs.add(f); return () => { fxs.delete(f); }; };
export const onOverlay = (f: (o: OverlayState) => void) => { overs.add(f); if (world.overlay) f(world.overlay); return () => { overs.delete(f); }; };

const token = new URLSearchParams(location.hash.slice(1)).get('token') ?? '';
let ws: WebSocket | null = null, seq = 0, wait = 300;
const waiting = new Map<number, {ok: (v: never) => void; no: (e: Error) => void}>();
function connect() {
  const s = ws = new WebSocket(`ws://${location.host}/ws/console?token=${encodeURIComponent(token)}`);
  s.onopen = () => { wait = 300; put({up: true}); };
  s.onmessage = e => {
    const m = JSON.parse(e.data) as ConsolePush | Reply;
    if ('re' in m) { const w = waiting.get(m.re); waiting.delete(m.re); m.ok ? w?.ok(m.data as never) : w?.no(new Error(m.error)); return; }
    switch (m.type) {
      case 'hello': return put({client: m.client});
      case 'app': return put({app: m.app});
      case 'list': return put({list: m.list});
      // 自己刚改的内容会原样传回来；这时手上可能已经有更新的改动，不能用旧的盖掉
      case 'project': if (m.by && m.by === world.client && m.project.id === world.project?.id) return; 
        // 重连时先收到旧内容：把断线期间没发出去的改动补上去再发
        if (!m.by && m.project.id === world.project?.id && Object.keys(dirty).length) { put({project: {...m.project, ...dirty}}); return flush(); }
        clearTimeout(timer); dirty = {}; return put({project: m.project});
      case 'run': return put({run: m.run});
      case 'links': return put({links: m.links});
      case 'log': return put({log: (m.reset ? m.items : [...m.items, ...(world.log ?? [])]).slice(0, LIMITS.log)});
      case 'fx': return fxs.forEach(f => f(m.fx));
      case 'overlay': put({overlay: m.overlay}); return overs.forEach(f => f(m.overlay));
    }
  };
  s.onclose = () => { put({up: false}); waiting.forEach(w => w.no(new Error('和后台断开了，正在重连'))); waiting.clear(); setTimeout(connect, wait); wait = Math.min(3000, wait * 1.6); };
}
export function call<C extends Cmd>(cmd: C, args: Commands[C][0]): Promise<Commands[C][1]> {
  return new Promise((ok, no) => {
    if (ws?.readyState !== WebSocket.OPEN) return no(new Error('和后台断开了，正在重连'));
    const id = ++seq; waiting.set(id, {ok: ok as (v: never) => void, no}); ws.send(JSON.stringify({id, cmd, args}));
  });
}
/** 不关心返回值的命令：出错就弹一句提示 */
export const act = <C extends Cmd>(cmd: C, args: Commands[C][0], done?: string) => call(cmd, args).then(() => { if (done) toast(done); return true; }, (e: Error) => { toast(e.message, true); return false; });

// ───── 改工程：先改眼前的，隔一会儿合并发出去，拖滑块时不会一直发 ─────
let dirty: ProjectPatch = {}, timer = 0;
export function edit(p: ProjectPatch) {
  if (!world.project) return;
  dirty = {...dirty, ...p}; put({project: {...world.project, ...p}});
  clearTimeout(timer); timer = window.setTimeout(flush, 180);
}
export function flush() {
  clearTimeout(timer); if (!Object.keys(dirty).length || ws?.readyState !== WebSocket.OPEN) return;
  const p = dirty; dirty = {}; void act('project.patch', p);
}
export function discard() {
  clearTimeout(timer); dirty = {};
}
addEventListener('pagehide', flush);
export const start = connect;
