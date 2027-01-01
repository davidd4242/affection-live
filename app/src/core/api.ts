/* 后端各模块之间的接口。实现文件各自独立，只通过这里相连。 */
import type {Fx, Log, OverlayState, Progress, Project, ProjectInfo, RoomGift, Run, Side} from '../shared/types.ts';

/** 可以换成假的，测试时不用真的等时间 */
export type Clock = {now(): number; setTimeout(f: () => void, ms: number): unknown; clearTimeout(id: unknown): void};

/** 直播间或模拟观众送进来的事件 */
export type Chat = {kind: 'chat'; uid: string; name: string; text: string; sim: boolean};
export type GiftIn = {
  kind: 'gift'; uid: string; name: string;
  /** 用来去重；没有就给空字符串 */
  tid: string;
  gift: string; giftName: string; count: number;
  /** 盲盒本身的礼物 id，没有就空 */
  box: string;
  /** 盲盒本身的名字，没有就省略或为空 */
  boxName?: string;
  sim: boolean;
};
export type LiveEvent = Chat | GiftIn;

// ───────── engine.ts ─────────
export type EngineEvents = {
  run(run: Run): void;
  overlay(state: OverlayState): void;
  log(items: Log[], reset: boolean): void;
  fx(fx: Fx): void;
  /** 剧情进度变了，要存档 */
  progress(p: Progress): void;
};
export interface Engine {
  /** 换工程：停掉当前投票，清空撤销记录，run.on 变成 false；keepLog 为 true 时保留现有日志 */
  load(project: Project, options?: {keepLog?: boolean}): void;
  /** 同一个工程的内容改了（编辑、改设置）。不打断正在进行的投票，除非正在投的卡片被删了 */
  update(project: Project): void;
  feed(e: LiveEvent): void;
  /** 直播间连线状态。true→false 时如果正在投票就自动暂停；恢复后自动继续。没连直播间（只用鼠标或模拟）时不要调用 false */
  online(on: boolean): void;
  start(): void; stop(): void; restart(): void; undo(): void;
  affect(p: {add?: number; set?: number}): void;
  pop(card: string): void; goto(card: string): void; hide(): void;
  pause(on: boolean): void; small(on: boolean): void; extend(seconds: number): void; finish(): void; pick(side: 1 | 2): void;
  /** 换剧情或关软件之前，把投票时攒着的礼物好感先加进当前剧情 */
  settle(): void;
  /** 记一条系统日志（连接/登录/解包失败等外部事件） */
  logSys(text: string): void;
  /** 只清日志，不影响票数和好感 */
  clearLog(): void;
  /** 导出当前内存日志副本（按时间正序），给新手练习保存/恢复用 */
  exportLogs(): Log[];
  /** 恢复内存日志并推送 reset */
  restoreLogs(items: Log[]): void;
  /** 当前的完整状态，给刚连上的窗口用 */
  snapshot(): {run: Run; overlay: OverlayState; log: Log[]};
  dispose(): void;
}
export type CreateEngine = (events: EngineEvents, clock: Clock) => Engine;

// ───────── store.ts ─────────
export type Saved = {theme: 'light' | 'dark' | 'system'; room: string; current: string; port: number; guided: boolean};
export interface Store {
  /** 没有任何工程时自动建一个“示例剧情” */
  init(): Promise<void>;
  settings(): Saved;
  saveSettings(p: Partial<Saved>): Promise<void>;
  list(): ProjectInfo[];
  get(id: string): Project;
  /** 先写临时文件再改名；连续调用时合并写入，flush 保证落盘 */
  put(p: Project): void;
  flush(): Promise<void>;
  create(title: string, from?: Partial<Omit<Project, 'id' | 'title' | 'updated'>>): Project;
  copy(id: string): Project;
  /** 至少留一个；删最后一个时自动补一个新的示例 */
  remove(id: string): void;
}

// ───────── bili/ ─────────
export type RoomEvents = {
  event(e: LiveEvent): void;
  state(s: 'off' | 'connecting' | 'on' | 'retry' | 'error', message: string, title: string, live?: boolean): void;
  /** 收到礼物消息但解不开时通知上层记日志（只传消息名，不传内容） */
  badGift?(cmd: string): void;
};
export interface Room {
  connect(room: string, cookie: string): Promise<void>;
  disconnect(): void;
}
export type CreateRoom = (events: RoomEvents) => Room;
export type GetRoomGifts = (room: string) => Promise<RoomGift[]>;
/** 用登录 cookie 查登录的人，失效返回 null */
export type GetUser = (cookie: string) => Promise<{uid: string; name: string} | null>;

// ───────── 由外壳（Electron 或命令行）提供 ─────────
export interface Shell {
  desktop: boolean;
  version: string;
  /** 打开 B 站登录窗口，成功返回 cookie 字符串，取消返回空。命令行版直接抛错“请在软件里登录” */
  login(): Promise<string>;
  logout(): Promise<void>;
  /** 登录信息，加密保存在本机；不能加密时不落盘，只放内存 */
  loadCookie(): Promise<string>;
  saveCookie(cookie: string): Promise<void>;
  green(on: boolean, url: string): void;
}
export type CoreOptions = {dataDir: string; webDir: string; shell: Shell; port?: number; token?: string};
export type Core = {port: number; token: string; consoleUrl: string; overlayUrl: string; close(): Promise<void>};
/** index.ts 导出：export const createCore: CreateCore */
export type CreateCore = (o: CoreOptions) => Promise<Core>;
export type {Side};
