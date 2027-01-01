import type { Room, RoomEvents } from '../api.ts';
import { defaultDeps } from './deps.ts';
import type { BiliDeps, WsSocket } from './deps.ts';
import { parseLiveEvents } from './event.ts';
import {
  BiliError,
  fetchDanmuInfo,
  fetchNav,
  fetchRoomInfo,
  fetchSpi,
  MSG_LOGIN_EXPIRED,
  MSG_NET_ERROR,
  MSG_RETRY,
} from './http.ts';
import type { DanmuInfo } from './http.ts';
import { decodePackets, encodeAuth, encodeHeartbeat } from './packet.ts';
import { readCookieField, sanitizeCookie } from './wbi.ts';

type RoomState = 'off' | 'connecting' | 'on' | 'retry' | 'error';

const HEARTBEAT_MS = 30_000;
const WATCHDOG_MS = 60_000;
const AUTH_TIMEOUT_MS = 15_000;
const BACKOFF_MS = [1_000, 2_000, 4_000, 8_000, 15_000];
const WBI_MAX_AGE_MS = 12 * 60 * 60 * 1000;

type Session = {
  gen: number;
  roomId: number;
  title: string;
  live?: boolean;
  /** 每收到一次开播、下播消息加一，防止后台查到的旧结果盖掉它 */
  liveSeq: number;
  hasLogin: boolean;
  uid: number;
  buvid: string;
  reqCookie: string;
  hostIndex: number;
  retryCount: number;
  abort: AbortController;
};

export function createRoomWithDeps(events: RoomEvents, deps: BiliDeps = defaultDeps): Room {
  let sessionGen = 0;
  let wsGen = 0;
  let activeSession: Session | null = null;
  let activeWs: WsSocket | null = null;

  let heartbeatTimer: unknown = null;
  let watchdogTimer: unknown = null;
  let authTimer: unknown = null;
  let reconnectTimer: unknown = null;

  let cachedWbiKey = '';
  let cachedWbiAt = 0;

  let curState: RoomState = 'off';
  let curMsg = '';
  let curTitle = '';
  let curLive: boolean | undefined = undefined;

  let pendingResolve: (() => void) | null = null;

  function emitState(state: RoomState, message: string, title: string, live?: boolean): void {
    if (curState === state && curMsg === message && curTitle === title && curLive === live) return;
    curState = state;
    curMsg = message;
    curTitle = title;
    curLive = live;
    events.state(state, message, title, live);
  }

  function clearWsTimers(): void {
    if (heartbeatTimer !== null) {
      deps.clock.clearTimeout(heartbeatTimer);
      heartbeatTimer = null;
    }
    if (watchdogTimer !== null) {
      deps.clock.clearTimeout(watchdogTimer);
      watchdogTimer = null;
    }
    if (authTimer !== null) {
      deps.clock.clearTimeout(authTimer);
      authTimer = null;
    }
  }

  function clearReconnectTimer(): void {
    if (reconnectTimer !== null) {
      deps.clock.clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
  }

  function closeActiveWs(): void {
    wsGen++;
    clearWsTimers();
    const ws = activeWs;
    activeWs = null;
    if (ws) ws.close();
  }

  function finishPendingConnect(): void {
    const resolve = pendingResolve;
    pendingResolve = null;
    if (resolve) resolve();
  }

  function stopSession(): void {
    sessionGen++;
    clearReconnectTimer();
    closeActiveWs();
    if (activeSession) {
      activeSession.abort.abort();
      activeSession = null;
    }
    finishPendingConnect();
  }

  async function refreshWbiAndLogin(session: Session): Promise<string> {
    const nav = await fetchNav(session.reqCookie, deps, session.abort.signal);
    if (session.hasLogin && (!nav.isLogin || nav.uid <= 0)) {
      throw new BiliError('login_expired', MSG_LOGIN_EXPIRED, -101);
    }
    if (session.hasLogin) {
      session.uid = nav.uid;
    }
    if (!nav.wbiKey) {
      throw new BiliError('api', MSG_NET_ERROR);
    }
    cachedWbiKey = nav.wbiKey;
    cachedWbiAt = deps.clock.now();
    return cachedWbiKey;
  }

  async function fetchDanmuWithWbiRetry(session: Session): Promise<DanmuInfo> {
    let key = cachedWbiKey;
    if (!key || deps.clock.now() - cachedWbiAt > WBI_MAX_AGE_MS) {
      key = await refreshWbiAndLogin(session);
    }

    try {
      return await fetchDanmuInfo(
        session.roomId,
        session.reqCookie,
        key,
        deps,
        session.abort.signal,
      );
    } catch (err) {
      if (err instanceof BiliError && err.kind === 'api') {
        if (session.hasLogin && err.code === -101) {
          throw new BiliError('login_expired', MSG_LOGIN_EXPIRED, -101);
        }
        // 签名密钥每天会变，接口返回异常时强制刷新一次密钥重试
        const freshKey = await refreshWbiAndLogin(session);
        try {
          return await fetchDanmuInfo(
            session.roomId,
            session.reqCookie,
            freshKey,
            deps,
            session.abort.signal,
          );
        } catch (retryErr) {
          if (
            retryErr instanceof BiliError &&
            retryErr.kind === 'api' &&
            session.hasLogin &&
            retryErr.code === -101
          ) {
            throw new BiliError('login_expired', MSG_LOGIN_EXPIRED, -101);
          }
          throw retryErr;
        }
      }
      throw err;
    }
  }

  /** 开播、下播的变化；只更新状态，不影响连接 */
  function setLive(session: Session, live: boolean): void {
    if (session.live === live) return;
    session.live = live;
    emitState(curState, curMsg, session.title, live);
  }

  /** 断线期间可能错过开播、下播消息，重连后在后台再查一次；查不到就沿用原来的 */
  async function refreshLive(session: Session): Promise<void> {
    try {
      const seq = session.liveSeq;
      const info = await fetchRoomInfo(String(session.roomId), deps, session.abort.signal, session.reqCookie);
      if (sessionGen !== session.gen || seq !== session.liveSeq || info.live === undefined) return;
      setLive(session, info.live);
    } catch {
      // 忽略
    }
  }

  function scheduleReconnect(session: Session): void {
    if (sessionGen !== session.gen) return;
    clearReconnectTimer();

    const delay = BACKOFF_MS[Math.min(session.retryCount, BACKOFF_MS.length - 1)];
    session.retryCount++;
    session.hostIndex++;

    emitState('retry', MSG_RETRY, session.title, session.live);
    // 首次连接阶段如果转入重连，立即结束 connect 的等待，让调用方不再挂起
    finishPendingConnect();

    reconnectTimer = deps.clock.setTimeout(() => {
      reconnectTimer = null;
      void runReconnect(session);
    }, delay);
  }

  async function runReconnect(session: Session): Promise<void> {
    if (sessionGen !== session.gen) return;
    try {
      const info = await fetchDanmuWithWbiRetry(session);
      if (sessionGen !== session.gen) return;
      openSocket(session, info);
    } catch (err) {
      if (sessionGen !== session.gen) return;
      if (err instanceof BiliError && err.kind === 'login_expired') {
        stopSession();
        emitState('error', MSG_LOGIN_EXPIRED, session.title, session.live);
        return;
      }
      scheduleReconnect(session);
    }
  }

  function openSocket(session: Session, info: DanmuInfo): void {
    if (sessionGen !== session.gen) return;
    closeActiveWs();

    const host = info.hosts[session.hostIndex % info.hosts.length];
    const url = `wss://${host.host}:${host.wssPort}/sub`;
    const ws = deps.createWs(url);
    activeWs = ws;

    const mySession = session.gen;
    const myWs = wsGen;
    const isCurrent = () => sessionGen === mySession && wsGen === myWs;
    let authed = false;

    const failAndRetry = () => {
      if (!isCurrent()) return;
      closeActiveWs();
      scheduleReconnect(session);
    };

    const scheduleHeartbeat = () => {
      if (!isCurrent()) return;
      heartbeatTimer = deps.clock.setTimeout(() => {
        heartbeatTimer = null;
        if (!isCurrent()) return;
        ws.send(encodeHeartbeat());
        scheduleHeartbeat();
      }, HEARTBEAT_MS);
    };

    const resetWatchdog = () => {
      if (watchdogTimer !== null) {
        deps.clock.clearTimeout(watchdogTimer);
      }
      watchdogTimer = deps.clock.setTimeout(() => {
        watchdogTimer = null;
        failAndRetry();
      }, WATCHDOG_MS);
    };

    authTimer = deps.clock.setTimeout(() => {
      authTimer = null;
      failAndRetry();
    }, AUTH_TIMEOUT_MS);

    ws.onOpen(() => {
      if (!isCurrent()) return;
      ws.send(
        encodeAuth({
          uid: session.uid,
          roomid: session.roomId,
          buvid: session.buvid,
          key: info.token,
        }),
      );
      ws.send(encodeHeartbeat());
    });

    ws.onMessage((data) => {
      if (!isCurrent()) return;
      const packets = decodePackets(data);
      if (packets.length === 0) return;

      if (authed) {
        resetWatchdog();
      }

      for (const pkt of packets) {
        if (!isCurrent()) return;

        if (pkt.kind === 'auth') {
          if (pkt.code !== 0) {
            failAndRetry();
            return;
          }
          if (!authed) {
            authed = true;
            if (authTimer !== null) {
              deps.clock.clearTimeout(authTimer);
              authTimer = null;
            }
            const again = session.retryCount > 0;
            session.retryCount = 0;
            emitState('on', '', session.title, session.live);
            if (again) void refreshLive(session);
            scheduleHeartbeat();
            resetWatchdog();
            finishPendingConnect();
          }
          continue;
        }

        if (pkt.kind === 'msg') {
          const cmd = typeof pkt.data.cmd === 'string' ? pkt.data.cmd.split(':')[0] : '';
          if (cmd === 'LIVE' || cmd === 'PREPARING') {
            session.liveSeq++;
            setLive(session, cmd === 'LIVE');
            continue;
          }
          for (const ev of parseLiveEvents(pkt.data, (cmd) => events.badGift?.(cmd))) {
            if (!isCurrent()) return;
            events.event(ev);
          }
        }
      }
    });

    ws.onError(() => {
      failAndRetry();
    });

    ws.onClose(() => {
      failAndRetry();
    });
  }

  return {
    async connect(room: string, cookie: string): Promise<void> {
      stopSession();

      const myGen = ++sessionGen;
      const abort = new AbortController();
      const cleanCookie = sanitizeCookie(cookie);
      const hasLogin = cleanCookie.length > 0;

      const session: Session = {
        gen: myGen,
        roomId: 0,
        title: '',
        liveSeq: 0,
        hasLogin,
        uid: 0,
        buvid: '',
        reqCookie: cleanCookie,
        hostIndex: 0,
        retryCount: 0,
        abort,
      };
      activeSession = session;
      emitState('connecting', '', '');

      try {
        const roomInfo = await fetchRoomInfo(room, deps, abort.signal, cleanCookie);
        if (sessionGen !== myGen) return;
        session.roomId = roomInfo.roomId;
        session.title = roomInfo.title;
        session.live = roomInfo.live;
        emitState('connecting', '', session.title, session.live);

        let buvid = hasLogin ? readCookieField(cleanCookie, 'buvid3') : '';
        if (!buvid) {
          const spi = await fetchSpi(deps, abort.signal, cleanCookie);
          if (sessionGen !== myGen) return;
          buvid = spi.b3;
          const extra = spi.b4
            ? `buvid3=${spi.b3}; buvid4=${encodeURIComponent(spi.b4)}`
            : `buvid3=${spi.b3}`;
          session.reqCookie = hasLogin ? `${cleanCookie}; ${extra}` : extra;
        }
        session.buvid = buvid;

        // 登录后每次主动连接都验证一次登录状态，确保过期及时提示并拿到 uid
        if (hasLogin || !cachedWbiKey || deps.clock.now() - cachedWbiAt > WBI_MAX_AGE_MS) {
          await refreshWbiAndLogin(session);
          if (sessionGen !== myGen) return;
        }

        const danmuInfo = await fetchDanmuWithWbiRetry(session);
        if (sessionGen !== myGen) return;

        await new Promise<void>((resolve) => {
          if (sessionGen !== myGen) {
            resolve();
            return;
          }
          pendingResolve = resolve;
          openSocket(session, danmuInfo);
        });
      } catch (err) {
        if (sessionGen !== myGen) return;
        const msg = err instanceof BiliError ? err.message : MSG_NET_ERROR;
        stopSession();
        emitState('error', msg, session.title, session.live);
        throw new Error(msg);
      }
    },

    disconnect(): void {
      const wasOff = curState === 'off' && activeSession === null;
      stopSession();
      if (!wasOff) {
        emitState('off', '', '');
      }
    },
  };
}
