import { randomBytes } from 'node:crypto';
import type {
  Clock,
  Core,
  CoreOptions,
  CreateCore,
  CreateEngine,
  CreateRoom,
  EngineEvents,
  GetRoomGifts,
  GetUser,
  LiveEvent,
  RoomEvents,
  Store,
} from './api.ts';
import { createRoom as defaultCreateRoom, getRoomGifts as defaultGetRoomGifts, getUser as defaultGetUser } from './bili/index.ts';
import { createEngine as defaultCreateEngine } from './engine.ts';
import {
  exportFile,
  readFile,
  validateGift,
  validateLook,
  validateStory,
  validateTitle,
  validateVote,
} from './file.ts';
import { startLocalServer } from './server.ts';
import type { LocalServer } from './server.ts';
import { createSim } from './sim.ts';
import { createStore as defaultCreateStore } from './store.ts';
import { TidCache } from './tally.ts';
import { defGift, defLook, defProgress, defVote, sampleStory } from '../shared/defaults.ts';
import type { AppInfo, Links, Log, OverlayState, Project } from '../shared/types.ts';

const PORT_RETRY_STEPS = 20;
const AUTH_RETRY_MS = 30_000;
const AUTH_MAX_RETRIES = 5;
const BAD_GIFT_LOG_MS = 60_000;
const SEEN_PUSH_MS = 1000;
const MSG_PORT_CHANGED = '端口换了，请重新复制 OBS 地址';
const MSG_NO_PORT = '找不到能用的端口，请关闭占用的程序后重试';
const MSG_GENERIC_ERROR = '操作失败，请重试';

type CreateStoreWithOnSave = (
  dataDir: string,
  now?: () => number,
  onSave?: (error: string) => void,
) => Store;

export type CoreDeps = {
  createRoom?: CreateRoom;
  getRoomGifts?: GetRoomGifts;
  getUser?: GetUser;
  createEngine?: CreateEngine;
  createStore?: CreateStoreWithOnSave;
  clock?: Clock;
  pingMs?: number;
};

const defaultClock: Clock = {
  now: () => Date.now(),
  setTimeout: (f, ms) => setTimeout(f, ms),
  clearTimeout: (id) => clearTimeout(id as ReturnType<typeof setTimeout>),
};

const TECH_ERR_RE =
  /(?:TypeError|RangeError|SyntaxError|ReferenceError|ENOENT|EACCES|EADDRINUSE|ECONNREFUSED|ETIMEDOUT|Error:|\n\s*at\s|sessdata=|bili_jct=)/i;

const expectString = (v: unknown, message: string): string => {
  if (typeof v !== 'string' || v.trim().length === 0) {
    throw new Error(message);
  }
  return v;
};

const expectRoomId = (v: unknown): string => {
  if (typeof v !== 'string') throw new Error('直播间号只能填数字');
  const trimmed = v.trim();
  if (!/^\d{1,15}$/.test(trimmed)) throw new Error('直播间号只能填数字');
  return trimmed;
};

const isValidLiveEvent = (e: unknown): e is LiveEvent => {
  if (typeof e !== 'object' || e === null) return false;
  const obj = e as Record<string, unknown>;
  if (obj.kind === 'chat') {
    return (
      typeof obj.uid === 'string' &&
      typeof obj.name === 'string' &&
      typeof obj.text === 'string' &&
      typeof obj.sim === 'boolean'
    );
  }
  if (obj.kind === 'gift') {
    return (
      typeof obj.uid === 'string' &&
      typeof obj.name === 'string' &&
      typeof obj.tid === 'string' &&
      typeof obj.gift === 'string' &&
      typeof obj.giftName === 'string' &&
      typeof obj.count === 'number' &&
      Number.isFinite(obj.count) &&
      typeof obj.box === 'string' &&
      (obj.boxName === undefined || typeof obj.boxName === 'string') &&
      typeof obj.sim === 'boolean'
    );
  }
  return false;
};

export const createCore = async (o: CoreOptions, deps: CoreDeps = {}): Promise<Core> => {
  const clock = deps.clock ?? defaultClock;
  const storeFactory: CreateStoreWithOnSave = deps.createStore ?? defaultCreateStore;
  const engineFactory = deps.createEngine ?? defaultCreateEngine;
  const roomFactory = deps.createRoom ?? defaultCreateRoom;
  const getRoomGifts = deps.getRoomGifts ?? defaultGetRoomGifts;
  const getUser = deps.getUser ?? defaultGetUser;
  const token = o.token && o.token.length > 0 ? o.token : randomBytes(24).toString('hex');

  const secrets = new Set<string>();
  const trackSecret = (raw: string): void => {
    const trimmed = raw.trim();
    if (!trimmed) return;
    secrets.add(trimmed);
    for (const part of trimmed.split(';')) {
      const piece = part.trim();
      if (!piece) continue;
      if (piece.length >= 6) secrets.add(piece);
      const eq = piece.indexOf('=');
      if (eq > 0) {
        const val = piece.slice(eq + 1).trim();
        if (val.length >= 6) secrets.add(val);
      }
    }
  };

  const hasSecret = (text: string): boolean => {
    for (const s of secrets) {
      if (text.includes(s)) return true;
    }
    return false;
  };

  const safeText = (text: string, fallback: string): string => {
    const trimmed = text.trim();
    if (!trimmed || hasSecret(trimmed) || TECH_ERR_RE.test(trimmed)) return fallback;
    if (!/[\u4e00-\u9fff]/.test(trimmed)) return fallback;
    return trimmed;
  };

  const safeError = (err: unknown, fallback = MSG_GENERIC_ERROR): string => {
    if (!(err instanceof Error)) return fallback;
    return safeText(err.message, fallback);
  };

  let server: LocalServer | null = null;
  let closed = false;
  let portNotice = '';
  let saveNotice = '';
  let overlayUrl = '';
  let obsCount = 0;

  let roomId = '';
  let roomTitle = '';
  let roomState: Links['room']['state'] = 'off';
  let roomMessage = '';
  let roomLive: boolean | undefined = undefined;
  let roomSeen: { chat: number; gift: number } | null = null;
  let roomSeenTid = new TidCache(5000);
  let pendingSeenReset = false;
  let lastSeenPushAt = -Infinity;
  let seenDirty = false;
  let seenTimer: unknown = null;
  let wasEverOn = false;
  let intentionalDisconnect = false;
  let engineOffline = false;
  let connectSeq = 0;
  let loggingIn = false;
  let login = false;
  let user = '';
  let cookie = '';
  let authVerified = false;
  let authGen = 0;
  let authChecking = false;
  let authRetriesLeft = 0;
  let authRetryTimer: unknown = null;
  let cookieWriteQueue: Promise<void> = Promise.resolve();

  let guiding = false;
  let guideOriginId = '';
  let guideFrozenOverlay: OverlayState | null = null;
  let guideSavedLogs: Log[] | null = null;
  let guideSeq = 0;
  let lastBadGiftLogAt = -Infinity;

  const buildAppInfo = (): AppInfo => ({
    set: store.settings(),
    version: o.shell.version,
    desktop: o.shell.desktop,
    overlayUrl,
    // 存盘出错与端口变动同时存在时，优先展示存盘提示
    notice: saveNotice || portNotice,
    guiding,
  });

  const buildLinks = (): Links => ({
    room: {
      id: roomId,
      title: roomTitle,
      state: roomState,
      message: roomMessage,
      login,
      user,
      ...(roomLive !== undefined ? { live: roomLive } : {}),
      ...(roomSeen !== null ? { seen: { chat: roomSeen.chat, gift: roomSeen.gift } } : {}),
    },
    obs: obsCount,
    sim: sim.running,
  });

  const clearSeenTimer = (): void => {
    if (seenTimer !== null) {
      clock.clearTimeout(seenTimer);
      seenTimer = null;
    }
    seenDirty = false;
  };

  const broadcastApp = (): void => {
    server?.broadcastConsole({ type: 'app', app: buildAppInfo() });
  };

  const broadcastList = (): void => {
    server?.broadcastConsole({ type: 'list', list: store.list() });
  };

  const broadcastProject = (by: string): void => {
    server?.broadcastConsole({ type: 'project', project: structuredClone(currentProject), by });
  };

  const broadcastLinks = (): void => {
    clearSeenTimer();
    lastSeenPushAt = clock.now();
    server?.broadcastConsole({ type: 'links', links: buildLinks() });
  };

  const scheduleSeenPush = (): void => {
    if (closed) return;
    const now = clock.now();
    if (seenTimer === null && now - lastSeenPushAt >= SEEN_PUSH_MS) {
      broadcastLinks();
      return;
    }
    seenDirty = true;
    if (seenTimer === null) {
      const wait = Math.max(0, SEEN_PUSH_MS - (now - lastSeenPushAt));
      seenTimer = clock.setTimeout(() => {
        seenTimer = null;
        if (closed || !seenDirty) return;
        broadcastLinks();
      }, wait);
    }
  };

  const handleSaveNotice = (error: string): void => {
    const next = error === '' ? '' : safeText(error, '存不进去，可能是磁盘满了');
    if (next === saveNotice) return;
    saveNotice = next;
    broadcastApp();
  };

  const store = storeFactory(o.dataDir, () => clock.now(), handleSaveNotice);
  await store.init();

  let currentProject: Project;
  {
    const curId = store.settings().current;
    const list = store.list();
    const targetId = curId && list.some((p) => p.id === curId) ? curId : list[0].id;
    currentProject = store.get(targetId);
  }

  const engineEvents: EngineEvents = {
    run(run) {
      server?.broadcastConsole({ type: 'run', run });
    },
    overlay(overlay) {
      server?.broadcastConsole({ type: 'overlay', overlay });
      if (!guiding) {
        server?.broadcastOverlay({ type: 'overlay', overlay });
      }
    },
    log(items, reset) {
      server?.broadcastConsole({ type: 'log', items, reset });
    },
    fx(fx) {
      server?.broadcastConsole({ type: 'fx', fx });
      if (!guiding) {
        server?.broadcastOverlay({ type: 'fx', fx });
      }
    },
    progress(p) {
      currentProject = {
        ...currentProject,
        updated: clock.now(),
        progress: structuredClone(p),
      };
      if (!guiding) {
        store.put(currentProject);
      }
    },
  };

  const engine = engineFactory(engineEvents, clock);
  engine.load(currentProject);

  const feedSafely = (e: LiveEvent): void => {
    try {
      if (!isValidLiveEvent(e)) return;
      if (guiding && !e.sim) return;
      engine.feed(e);
    } catch {
      // 单条坏数据不能影响进程，也不能断开直播间
    }
  };

  const sim = createSim({
    onEvent: (e) => feedSafely(e),
    getGifts: () => currentProject.gift.table,
    clock,
  });

  const persistCookie = (value: string): Promise<void> => {
    const next = cookieWriteQueue.catch(() => {}).then(() => o.shell.saveCookie(value));
    cookieWriteQueue = next;
    return next;
  };

  const clearAuthRetryTimer = (): void => {
    if (authRetryTimer !== null) {
      clock.clearTimeout(authRetryTimer);
      authRetryTimer = null;
    }
  };

  const invalidateAuthCheck = (): void => {
    authGen += 1;
    authChecking = false;
    authRetriesLeft = 0;
    clearAuthRetryTimer();
  };

  const clearLoginState = (): void => {
    invalidateAuthCheck();
    login = false;
    user = '';
    cookie = '';
    authVerified = false;
    void persistCookie('').catch(() => {});
  };

  const runAuthCheck = async (
    expectedGen: number,
    targetCookie: string,
    scheduleRetryOnError: boolean,
  ): Promise<void> => {
    if (
      closed ||
      expectedGen !== authGen ||
      !login ||
      authVerified ||
      cookie !== targetCookie ||
      authChecking
    ) {
      return;
    }

    authChecking = true;
    clearAuthRetryTimer();

    let info: { uid: string; name: string } | null;
    try {
      info = await getUser(targetCookie);
    } catch {
      // 网络失败不能说明登录失效，保留已存 cookie 与登录状态并按计划重查
      if (closed || expectedGen !== authGen) return;
      authChecking = false;
      if (scheduleRetryOnError && authRetriesLeft > 0) {
        authRetriesLeft -= 1;
        authRetryTimer = clock.setTimeout(() => {
          authRetryTimer = null;
          void runAuthCheck(expectedGen, targetCookie, true);
        }, AUTH_RETRY_MS);
      }
      return;
    }

    // 检查期间如已重新扫码、退出登录、过期清掉或正在关闭，旧结果作废
    if (closed || expectedGen !== authGen) return;
    authChecking = false;

    if (info === null) {
      // 明确失效时清掉登录态，但不主动断开可能正在使用的直播间连接
      clearLoginState();
      if (!guiding) engine.logSys('登录已过期，请重新扫码');
      broadcastLinks();
      return;
    }

    authVerified = true;
    authRetriesLeft = 0;
    clearAuthRetryTimer();
    user = typeof info.name === 'string' && !hasSecret(info.name) ? info.name : '';
    broadcastLinks();
  };

  const resumeEngineOnline = (): void => {
    engineOffline = false;
    if (!guiding) engine.online(true);
  };

  const roomEvents: RoomEvents = {
    event(e) {
      if (guiding) return;
      if (isValidLiveEvent(e) && !e.sim) {
        if (e.kind === 'chat') {
          if (!roomSeen) {
            roomSeen = { chat: 0, gift: 0 };
            pendingSeenReset = false;
          }
          roomSeen.chat += 1;
          scheduleSeenPush();
        } else if (e.kind === 'gift' && Number.isFinite(e.count) && e.count > 0) {
          if (!roomSeenTid.seen(e.tid)) {
            if (!roomSeen) {
              roomSeen = { chat: 0, gift: 0 };
              pendingSeenReset = false;
            }
            roomSeen.gift += 1;
            scheduleSeenPush();
          }
        }
      }
      feedSafely(e);
    },
    badGift(cmd) {
      if (closed || guiding) return;
      const now = clock.now();
      if (now - lastBadGiftLogAt < BAD_GIFT_LOG_MS) return;
      lastBadGiftLogAt = now;
      const safeCmd = /^[A-Za-z0-9_:-]{1,40}$/.test(cmd) ? cmd : 'SEND_GIFT_V2';
      engine.logSys(`收到一条看不懂的礼物消息（${safeCmd}）`);
    },
    state(state, message, title, live) {
      if (closed) return;
      const prevState = roomState;
      const prevLive = roomLive;
      const safeMsg = message ? safeText(message, '连不上，正在重试') : '';
      const safeTitle = typeof title === 'string' && !hasSecret(title) ? title : '';

      roomState = state;
      roomMessage = safeMsg;
      roomTitle = safeTitle;
      roomLive = state === 'off' ? undefined : live;

      if (state === 'on') {
        wasEverOn = true;
        if (pendingSeenReset || roomSeen === null) {
          roomSeen = { chat: 0, gift: 0 };
          roomSeenTid = new TidCache(5000);
          pendingSeenReset = false;
        }
        if (engineOffline) {
          resumeEngineOnline();
        }
      } else if (state === 'error' && safeMsg.includes('登录过期')) {
        clearLoginState();
        wasEverOn = false;
        resumeEngineOnline();
      } else if (state === 'retry' || state === 'off' || state === 'error') {
        if (wasEverOn && !intentionalDisconnect && !engineOffline) {
          engineOffline = true;
          if (!guiding) engine.online(false);
        }
      }

      if (!guiding && state === 'on' && prevState === 'on' && prevLive !== undefined && roomLive !== undefined && roomLive !== prevLive) {
        engine.logSys(roomLive ? '开播了' : '直播结束了');
      }

      if (!guiding && state !== prevState) {
        if (state === 'on') {
          if (roomLive === false) {
            engine.logSys(
              safeTitle ? `直播间已连上，但现在没开播：${safeTitle}` : '直播间已连上，但现在没开播',
            );
          } else {
            engine.logSys(safeTitle ? `直播间已连上：${safeTitle}` : '直播间已连上');
          }
        } else if (state === 'retry') {
          engine.logSys('直播间断开，正在重连');
        } else if (state === 'off' && (prevState === 'on' || prevState === 'retry' || prevState === 'connecting')) {
          engine.logSys('直播间已断开');
        } else if (state === 'error') {
          engine.logSys(
            safeMsg.includes('登录过期')
              ? '登录已过期，请重新扫码'
              : safeMsg
                ? `直播间已断开：${safeMsg}`
                : '直播间已断开',
          );
        }
      }

      broadcastLinks();
    },
  };

  const room = roomFactory(roomEvents);

  // 仅做本机读取，不等待网络；有已存 cookie 时先按已登录（名字暂空）启动服务
  let initialCookie = '';
  try {
    const savedCookie = await o.shell.loadCookie();
    if (typeof savedCookie === 'string' && savedCookie.trim().length > 0) {
      initialCookie = savedCookie;
      trackSecret(savedCookie);
      cookie = savedCookie;
      login = true;
      user = '';
      authVerified = false;
    }
  } catch {
    // 读取失败时按未登录启动，不阻断服务
  }

  const createPracticeProject = (): Project => {
    const story = sampleStory();
    return {
      id: `guide-${++guideSeq}`,
      title: '新手练习',
      updated: clock.now(),
      story,
      vote: { ...defVote(), seconds: 20 },
      gift: {
        ...defGift(),
        table: [
          { id: 'guide-g1', name: '小花花', icon: '', price: 1, votes: 5, aff: 1 },
          { id: 'guide-g2', name: '小星星', icon: '', price: 10, votes: 10, aff: 2 },
        ],
      },
      look: defLook(),
      progress: defProgress(story.start),
    };
  };

  const openProject = async (target: Project): Promise<void> => {
    const wasSim = sim.running;
    sim.stop();
    currentProject = target;
    // 先把新工程推给前端，避免随后到达的运行状态引用到还没切换的卡片
    broadcastProject('');
    engine.load(currentProject, { keepLog: true });
    engine.logSys(`换成剧情：${currentProject.title}`);
    await store.saveSettings({ current: currentProject.id });
    broadcastApp();
    if (wasSim) broadcastLinks();
  };

  const handleCommand = async (
    cmd: string,
    args: Record<string, unknown>,
    clientId: string,
  ): Promise<unknown> => {
    try {
      switch (cmd) {
        case 'app.set': {
          const patch: Partial<{ theme: 'light' | 'dark' | 'system'; room: string }> = {};
          if (args.theme !== undefined) {
            if (args.theme !== 'light' && args.theme !== 'dark' && args.theme !== 'system') {
              throw new Error('主题设置不对');
            }
            patch.theme = args.theme;
          }
          if (args.room !== undefined) {
            if (typeof args.room !== 'string') throw new Error('直播间号只能填数字');
            const trimmed = args.room.trim();
            if (trimmed !== '' && !/^\d{1,15}$/.test(trimmed)) {
              throw new Error('直播间号只能填数字');
            }
            patch.room = trimmed;
          }
          await store.saveSettings(patch);
          broadcastApp();
          return;
        }

        case 'project.new': {
          const title = validateTitle(args.title);
          const created = store.create(title);
          broadcastList();
          return { id: created.id };
        }

        case 'project.open': {
          if (guiding) throw new Error('请先结束新手练习');
          const id = expectString(args.id, '找不到这个工程');
          engine.settle();
          const target = store.get(id);
          await openProject(target);
          return;
        }

        case 'project.copy': {
          const id = expectString(args.id, '找不到这个工程');
          const copied = store.copy(id);
          broadcastList();
          return { id: copied.id };
        }

        case 'project.rename': {
          const id = expectString(args.id, '找不到这个工程');
          const title = validateTitle(args.title);
          const target = store.get(id);
          target.title = title;
          store.put(target);
          if (id === currentProject.id) {
            currentProject = { ...currentProject, title, updated: clock.now() };
            engine.update(currentProject);
            broadcastProject('');
          }
          broadcastList();
          return;
        }

        case 'project.remove': {
          const id = expectString(args.id, '找不到这个工程');
          const removingCurrent = id === currentProject.id;
          store.remove(id);
          broadcastList();
          if (removingCurrent) {
            const nextId = store.settings().current || store.list()[0]?.id;
            if (nextId) {
              await openProject(store.get(nextId));
            }
          }
          return;
        }

        case 'project.patch': {
          const nextTitle =
            args.title !== undefined ? validateTitle(args.title) : currentProject.title;
          const nextStory =
            args.story !== undefined ? validateStory(args.story) : currentProject.story;
          const nextVote =
            args.vote !== undefined ? validateVote(args.vote) : currentProject.vote;
          const nextGift =
            args.gift !== undefined ? validateGift(args.gift) : currentProject.gift;
          const nextLook =
            args.look !== undefined ? validateLook(args.look) : currentProject.look;
          const listChanged = args.title !== undefined || args.story !== undefined;

          currentProject = {
            ...currentProject,
            title: nextTitle,
            updated: clock.now(),
            story: nextStory,
            vote: nextVote,
            gift: nextGift,
            look: nextLook,
          };
          if (!guiding) {
            store.put(currentProject);
          }
          engine.update(currentProject);
          broadcastProject(clientId);
          if (!guiding && listChanged) broadcastList();
          return;
        }

        case 'project.export': {
          const id = expectString(args.id, '找不到这个工程');
          if (args.kind !== 'template' && args.kind !== 'project') {
            throw new Error('导出类型不对');
          }
          const target = store.get(id);
          return exportFile(target, args.kind);
        }

        case 'project.check': {
          const text = expectString(args.text, '文件打不开，请重新发一次');
          const parsed = readFile(text);
          let asks = 0;
          let ends = 0;
          for (const c of parsed.data.story.cards) {
            if (c.kind === 'ask') asks += 1;
            else ends += 1;
          }
          return { title: parsed.title, kind: parsed.kind, asks, ends };
        }

        case 'project.import': {
          if (guiding) throw new Error('请先结束新手练习');
          const text = expectString(args.text, '文件打不开，请重新发一次');
          const parsed = readFile(text);
          const created = store.create(parsed.title, parsed.data);
          broadcastList();
          engine.settle();
          await openProject(created);
          return { id: created.id };
        }

        case 'run.start': {
          engine.start();
          return;
        }

        case 'run.stop': {
          engine.stop();
          return;
        }

        case 'run.restart': {
          engine.restart();
          return;
        }

        case 'run.undo': {
          engine.undo();
          return;
        }

        case 'run.aff': {
          const hasAdd = args.add !== undefined;
          const hasSet = args.set !== undefined;
          if (!hasAdd && !hasSet) throw new Error('好感数值不对');
          if (hasAdd && (typeof args.add !== 'number' || !Number.isFinite(args.add))) {
            throw new Error('好感数值不对');
          }
          if (hasSet && (typeof args.set !== 'number' || !Number.isFinite(args.set))) {
            throw new Error('好感数值不对');
          }
          engine.affect({
            add: hasAdd ? (args.add as number) : undefined,
            set: hasSet ? (args.set as number) : undefined,
          });
          return;
        }

        case 'run.pop': {
          const card = expectString(args.card, '找不到这张卡片');
          engine.pop(card);
          return;
        }

        case 'run.goto': {
          const card = expectString(args.card, '找不到这张卡片');
          engine.goto(card);
          return;
        }

        case 'run.hide': {
          engine.hide();
          return;
        }

        case 'run.pause': {
          if (typeof args.on !== 'boolean') throw new Error('暂停参数不对');
          engine.pause(args.on);
          return;
        }

        case 'run.small': {
          if (typeof args.on !== 'boolean') throw new Error('缩放参数不对');
          engine.small(args.on);
          return;
        }

        case 'run.extend': {
          if (
            typeof args.seconds !== 'number' ||
            !Number.isFinite(args.seconds) ||
            args.seconds <= 0
          ) {
            throw new Error('加时秒数不对');
          }
          engine.extend(Math.min(3600, Math.round(args.seconds)));
          return;
        }

        case 'run.finish': {
          engine.finish();
          return;
        }

        case 'run.pick': {
          if (args.side !== 1 && args.side !== 2) throw new Error('选项不对');
          engine.pick(args.side);
          return;
        }

        case 'sim.start': {
          if (
            typeof args.speed !== 'number' ||
            !Number.isFinite(args.speed) ||
            args.speed <= 0
          ) {
            throw new Error('模拟速度不对');
          }
          const wasRunning = sim.running;
          sim.start(args.speed);
          if (!wasRunning) broadcastLinks();
          return;
        }

        case 'sim.stop': {
          const wasRunning = sim.running;
          sim.stop();
          if (wasRunning) broadcastLinks();
          return;
        }

        case 'sim.say': {
          if (args.side !== 1 && args.side !== 2) throw new Error('选项不对');
          sim.say(args.side);
          return;
        }

        case 'sim.gift': {
          const giftId = expectString(args.gift, '礼物不对');
          if (
            typeof args.count !== 'number' ||
            !Number.isFinite(args.count) ||
            args.count <= 0
          ) {
            throw new Error('礼物数量不对');
          }
          const count = Math.min(10_000, Math.max(1, Math.round(args.count)));
          sim.gift(giftId, count);
          return;
        }

        case 'room.connect': {
          const nextRoom = expectRoomId(args.room);
          const mySeq = ++connectSeq;
          const switching = roomId !== '' || roomState !== 'off';

          intentionalDisconnect = true;
          wasEverOn = false;
          if (switching || engineOffline) {
            resumeEngineOnline();
          }

          roomId = nextRoom;
          roomTitle = '';
          roomMessage = '';
          roomLive = undefined;
          if (roomSeen !== null) {
            roomSeen = { chat: 0, gift: 0 };
          }
          roomSeenTid = new TidCache(5000);
          pendingSeenReset = true;
          roomState = 'connecting';
          broadcastLinks();

          intentionalDisconnect = false;
          try {
            await room.connect(nextRoom, cookie);
          } catch (err) {
            const msg = safeError(err, '连不上直播间，请检查网络');
            if (mySeq === connectSeq && !closed) {
              roomState = 'error';
              roomMessage = msg;
              if (msg.includes('登录过期')) {
                clearLoginState();
                wasEverOn = false;
                resumeEngineOnline();
              }
              broadcastLinks();
            }
            throw new Error(msg);
          }

          if (mySeq === connectSeq && !closed) {
            await store.saveSettings({ room: nextRoom });
            broadcastApp();
            // 后台 5 次重查都失败后，用户每次连上直播间时顺便补查一次名字
            if (
              login &&
              !authVerified &&
              cookie &&
              !authChecking &&
              authRetryTimer === null &&
              authRetriesLeft === 0
            ) {
              void runAuthCheck(authGen, cookie, false);
            }
          }
          return;
        }

        case 'room.disconnect': {
          connectSeq += 1;
          intentionalDisconnect = true;
          wasEverOn = false;
          room.disconnect();
          const needLog = roomState !== 'off';
          roomState = 'off';
          roomMessage = '';
          roomTitle = '';
          roomLive = undefined;
          pendingSeenReset = false;
          resumeEngineOnline();
          if (needLog && !guiding) engine.logSys('直播间已断开');
          broadcastLinks();
          return;
        }

        case 'room.login': {
          if (loggingIn) throw new Error('正在登录，请先完成扫码');
          loggingIn = true;
          try {
            const newCookie = await o.shell.login();
            if (!newCookie || !newCookie.trim()) return;
            trackSecret(newCookie);
            const info = await getUser(newCookie);
            if (!info || !info.name) {
              throw new Error('登录没成功，请重新扫码');
            }
            invalidateAuthCheck();
            cookie = newCookie;
            login = true;
            user = info.name;
            authVerified = true;
            await persistCookie(newCookie);
            if (!guiding) {
              engine.logSys(!hasSecret(user) && user ? `已登录：${user}` : '已登录');
            }
            broadcastLinks();

            // 没登录时连着直播间，扫码后自动用登录身份重连以恢复完整弹幕和礼物
            if (
              roomId &&
              (roomState === 'on' || roomState === 'connecting' || roomState === 'retry')
            ) {
              const targetRoom = roomId;
              const mySeq = ++connectSeq;
              intentionalDisconnect = true;
              wasEverOn = false;
              resumeEngineOnline();
              intentionalDisconnect = false;
              void room.connect(targetRoom, cookie).catch(() => {
                if (mySeq === connectSeq && !closed) {
                  broadcastLinks();
                }
              });
            }
          } finally {
            loggingIn = false;
          }
          return;
        }

        case 'room.logout': {
          await o.shell.logout();
          invalidateAuthCheck();
          login = false;
          user = '';
          cookie = '';
          authVerified = false;
          await persistCookie('');
          if (!guiding) engine.logSys('已退出登录');
          broadcastLinks();
          return;
        }

        case 'room.gifts': {
          const targetRoom = expectRoomId(args.room);
          return await getRoomGifts(targetRoom);
        }

        case 'window.green': {
          if (typeof args.on !== 'boolean') throw new Error('窗口参数不对');
          o.shell.green(args.on, `${overlayUrl}?bg=green`);
          return;
        }

        case 'log.clear': {
          engine.clearLog();
          return;
        }

        case 'guide.start': {
          if (!guiding && engine.snapshot().run.on) {
            throw new Error('先停止直播，再开始练习');
          }
          const wasSim = sim.running;
          sim.stop();
          if (!guiding) {
            engine.settle();
            await store.flush();
            guideOriginId = currentProject.id;
            guideFrozenOverlay = { ...structuredClone(engine.snapshot().overlay), vote: null };
            guideSavedLogs = engine.exportLogs();
            guiding = true;
            server?.broadcastOverlay({
              type: 'overlay',
              overlay: structuredClone(guideFrozenOverlay),
            });
          }
          currentProject = createPracticeProject();
          if (engineOffline) {
            engine.online(true);
          }
          broadcastApp();
          broadcastProject('');
          engine.load(currentProject);
          if (wasSim) broadcastLinks();
          return;
        }

        case 'guide.end': {
          if (!store.settings().guided) {
            await store.saveSettings({ guided: true });
          }
          if (!guiding) {
            broadcastApp();
            return;
          }
          const wasSim = sim.running;
          sim.stop();
          const targetId = guideOriginId;
          const savedLogs = guideSavedLogs;
          guiding = false;
          guideOriginId = '';
          guideFrozenOverlay = null;
          guideSavedLogs = null;

          const list = store.list();
          const restoreId =
            targetId && list.some((p) => p.id === targetId) ? targetId : list[0].id;
          currentProject = store.get(restoreId);
          broadcastApp();
          broadcastProject('');
          engine.load(currentProject);
          if (savedLogs !== null) {
            engine.restoreLogs(savedLogs);
          }
          if (engineOffline) {
            engine.online(false);
          }
          if (wasSim) broadcastLinks();
          return;
        }

        default:
          throw new Error('不支持这个操作');
      }
    } catch (err) {
      throw new Error(safeError(err, MSG_GENERIC_ERROR));
    }
  };

  const preferredPort = o.port !== undefined ? o.port : store.settings().port;
  const maxOffset = preferredPort === 0 ? 0 : PORT_RETRY_STEPS;

  try {
    let started: LocalServer | null = null;
    for (let offset = 0; offset <= maxOffset; offset += 1) {
      const candidate = preferredPort === 0 ? 0 : preferredPort + offset;
      if (candidate > 65535) break;
      try {
        started = await startLocalServer({
          port: candidate,
          webDir: o.webDir,
          token,
          pingMs: deps.pingMs,
          getSnapshot: () => {
            const snap = engine.snapshot();
            return {
              app: buildAppInfo(),
              list: store.list(),
              project: structuredClone(currentProject),
              run: snap.run,
              links: buildLinks(),
              log: snap.log,
              overlay: snap.overlay,
            };
          },
          getOverlay: () =>
            guiding && guideFrozenOverlay
              ? structuredClone(guideFrozenOverlay)
              : engine.snapshot().overlay,
          onCommand: handleCommand,
          onObsChange: (count) => {
            if (count === obsCount) return;
            obsCount = count;
            broadcastLinks();
          },
        });
        break;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'EADDRINUSE' && offset < maxOffset) {
          continue;
        }
        if ((err as NodeJS.ErrnoException).code === 'EADDRINUSE') {
          throw new Error(MSG_NO_PORT);
        }
        throw err;
      }
    }

    if (!started) {
      throw new Error(MSG_NO_PORT);
    }

    server = started;
    overlayUrl = `http://127.0.0.1:${started.port}/overlay`;

    if (preferredPort > 0 && started.port !== preferredPort) {
      portNotice = MSG_PORT_CHANGED;
      await store.saveSettings({ port: started.port });
    }
  } catch (err) {
    closed = true;
    clearSeenTimer();
    invalidateAuthCheck();
    sim.dispose();
    intentionalDisconnect = true;
    room.disconnect();
    engine.dispose();
    await store.flush().catch(() => {});
    throw err;
  }

  // 服务启动后再在后台检查已存登录，避免慢网或断网拖住启动
  if (initialCookie) {
    authRetriesLeft = AUTH_MAX_RETRIES;
    void runAuthCheck(authGen, initialCookie, true);
  }

  const actualPort = server.port;
  const consoleUrl = `http://127.0.0.1:${actualPort}/console#token=${encodeURIComponent(token)}`;

  let closingPromise: Promise<void> | null = null;
  const close = (): Promise<void> => {
    if (closingPromise) return closingPromise;
    closed = true;
    clearSeenTimer();
    invalidateAuthCheck();
    closingPromise = (async () => {
      sim.dispose();
      intentionalDisconnect = true;
      room.disconnect();
      if (server) {
        await server.close();
      }
      // 正在投票时关软件，攒着的礼物好感先存下来
      engine.settle();
      engine.dispose();
      await store.flush();
    })();
    return closingPromise;
  };

  return {
    port: actualPort,
    token,
    consoleUrl,
    overlayUrl,
    close,
  };
};

// 编译期确认导出签名与 api.ts 的 CreateCore 兼容
type _AssertCreateCore = typeof createCore extends CreateCore ? true : never;
export type { _AssertCreateCore };
