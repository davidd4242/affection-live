import type { RoomGift } from '../../shared/types.ts';
import { defaultDeps, HTTP_TIMEOUT_MS, USER_AGENT } from './deps.ts';
import type { BiliDeps } from './deps.ts';
import { extractWbiKey, sanitizeCookie, signWbi } from './wbi.ts';

export const MSG_NO_ROOM = '没有这个直播间';
export const MSG_LOGIN_EXPIRED = '登录过期了，请重新扫码';
export const MSG_RETRY = '连不上，正在重试';
export const MSG_NET_ERROR = '连不上直播间，请检查网络';
export const MSG_GIFTS_ERROR = '获取礼物列表失败，请稍后再试';
export const MSG_USER_ERROR = '检查登录状态失败，请检查网络';

export type BiliErrorKind = 'no_room' | 'login_expired' | 'api' | 'network';

export class BiliError extends Error {
  readonly kind: BiliErrorKind;
  readonly code: number;

  constructor(kind: BiliErrorKind, message: string, code = 0) {
    super(message);
    this.kind = kind;
    this.code = code;
  }
}

export type RoomInfo = {
  roomId: number;
  title: string;
  parentAreaId: number;
  areaId: number;
  /** 来自 B 站 live_status === 1；接口没返回有效数字时省略 */
  live?: boolean;
};

export type SpiInfo = {
  b3: string;
  b4: string;
};

export type NavInfo = {
  isLogin: boolean;
  uid: number;
  name: string;
  wbiKey: string;
};

export type DanmuHost = {
  host: string;
  wssPort: number;
};

export type DanmuInfo = {
  token: string;
  hosts: DanmuHost[];
};

const GUARD_GIFTS: RoomGift[] = [
  { id: 'guard-3', name: '舰长', icon: '', price: 1980 },
  { id: 'guard-2', name: '提督', icon: '', price: 19980 },
  { id: 'guard-1', name: '总督', icon: '', price: 198000 },
];

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function normalizeIcon(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const url = raw.trim();
  if (url.startsWith('https://')) return url;
  if (url.startsWith('http://')) return 'https://' + url.slice('http://'.length);
  if (url.startsWith('//')) return 'https:' + url;
  return '';
}

export async function fetchJson(
  url: string,
  cookie: string,
  deps: Pick<BiliDeps, 'fetch' | 'clock'>,
  outerSignal?: AbortSignal,
  networkMsg = MSG_NET_ERROR,
): Promise<Record<string, unknown>> {
  const controller = new AbortController();
  const onOuterAbort = () => controller.abort();
  if (outerSignal) {
    if (outerSignal.aborted) controller.abort();
    else outerSignal.addEventListener('abort', onOuterAbort, { once: true });
  }
  const timer = deps.clock.setTimeout(() => controller.abort(), HTTP_TIMEOUT_MS);

  let onInnerAbort: (() => void) | null = null;
  const abortPromise = new Promise<never>((_, reject) => {
    onInnerAbort = () => reject(new BiliError('network', networkMsg));
    if (controller.signal.aborted) {
      onInnerAbort();
    } else {
      controller.signal.addEventListener('abort', onInnerAbort, { once: true });
    }
  });
  // 避免正常路径下 abortPromise 无人消费触发未捕获拒绝
  abortPromise.catch(() => {});

  try {
    const headers: Record<string, string> = {
      'User-Agent': USER_AGENT,
      Referer: 'https://live.bilibili.com/',
    };
    if (cookie) headers.Cookie = cookie;

    const task = (async () => {
      const res = await deps.fetch(url, { headers, signal: controller.signal });
      if (!res.ok) {
        throw new BiliError('network', networkMsg, res.status);
      }
      const body = await res.json();
      if (!isRecord(body)) {
        throw new BiliError('network', networkMsg);
      }
      return body;
    })();
    task.catch(() => {});

    return await Promise.race([task, abortPromise]);
  } catch (err) {
    if (err instanceof BiliError) throw err;
    // 不透传底层异常信息，防止出现英文技术词或意外泄露请求信息
    throw new BiliError('network', networkMsg);
  } finally {
    deps.clock.clearTimeout(timer);
    outerSignal?.removeEventListener('abort', onOuterAbort);
    if (onInnerAbort) {
      controller.signal.removeEventListener('abort', onInnerAbort);
    }
  }
}

export async function fetchRoomInfo(
  room: string,
  deps: Pick<BiliDeps, 'fetch' | 'clock'>,
  signal?: AbortSignal,
  cookie = '',
): Promise<RoomInfo> {
  const trimmed = room.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new BiliError('no_room', MSG_NO_ROOM);
  }
  const num = Number(trimmed);
  if (!Number.isSafeInteger(num) || num <= 0) {
    throw new BiliError('no_room', MSG_NO_ROOM);
  }

  const res = await fetchJson(
    `https://api.live.bilibili.com/room/v1/Room/get_info?room_id=${num}`,
    cookie,
    deps,
    signal,
  );
  const code = typeof res.code === 'number' ? res.code : -1;
  if (code === 1 || code === 60004) {
    throw new BiliError('no_room', MSG_NO_ROOM, code);
  }
  if (code !== 0) {
    throw new BiliError('api', MSG_NET_ERROR, code);
  }

  const data = isRecord(res.data) ? res.data : null;
  const roomId = data && typeof data.room_id === 'number' ? data.room_id : 0;
  if (!data || !Number.isSafeInteger(roomId) || roomId <= 0) {
    throw new BiliError('no_room', MSG_NO_ROOM);
  }

  const title = typeof data.title === 'string' ? data.title : '';
  const parentAreaId =
    typeof data.parent_area_id === 'number' && data.parent_area_id > 0 ? data.parent_area_id : 1;
  const areaId = typeof data.area_id === 'number' && data.area_id > 0 ? data.area_id : 21;
  const live =
    typeof data.live_status === 'number' && Number.isFinite(data.live_status)
      ? data.live_status === 1
      : undefined;

  return { roomId, title, parentAreaId, areaId, ...(live !== undefined ? { live } : {}) };
}

export async function fetchSpi(
  deps: Pick<BiliDeps, 'fetch' | 'clock'>,
  signal?: AbortSignal,
  cookie = '',
): Promise<SpiInfo> {
  const res = await fetchJson(
    'https://api.bilibili.com/x/frontend/finger/spi',
    cookie,
    deps,
    signal,
  );
  const data = isRecord(res.data) ? res.data : null;
  const b3 = data && typeof data.b_3 === 'string' ? data.b_3.trim() : '';
  const b4 = data && typeof data.b_4 === 'string' ? data.b_4.trim() : '';
  if (res.code !== 0 || !b3) {
    throw new BiliError('api', MSG_NET_ERROR, typeof res.code === 'number' ? res.code : -1);
  }
  return { b3, b4 };
}

export async function fetchNav(
  cookie: string,
  deps: Pick<BiliDeps, 'fetch' | 'clock'>,
  signal?: AbortSignal,
  networkMsg = MSG_NET_ERROR,
): Promise<NavInfo> {
  const res = await fetchJson(
    'https://api.bilibili.com/x/web-interface/nav',
    cookie,
    deps,
    signal,
    networkMsg,
  );
  const data = isRecord(res.data) ? res.data : null;
  const wbiImg = data && isRecord(data.wbi_img) ? data.wbi_img : null;
  const imgUrl = wbiImg && typeof wbiImg.img_url === 'string' ? wbiImg.img_url : '';
  const subUrl = wbiImg && typeof wbiImg.sub_url === 'string' ? wbiImg.sub_url : '';
  const wbiKey = imgUrl && subUrl ? extractWbiKey(imgUrl, subUrl) : '';

  const isLogin =
    res.code === 0 &&
    data !== null &&
    data.isLogin === true &&
    typeof data.mid === 'number' &&
    data.mid > 0;

  return {
    isLogin,
    uid: isLogin && data ? Math.trunc(data.mid as number) : 0,
    name: isLogin && data && typeof data.uname === 'string' ? data.uname : '',
    wbiKey,
  };
}

export async function fetchDanmuInfo(
  roomId: number,
  cookie: string,
  wbiKey: string,
  deps: Pick<BiliDeps, 'fetch' | 'clock'>,
  signal?: AbortSignal,
): Promise<DanmuInfo> {
  const signed = signWbi(
    { id: roomId, type: 0, web_location: '444.8' },
    wbiKey,
    deps.clock.now(),
  );
  const res = await fetchJson(
    `https://api.live.bilibili.com/xlive/web-room/v1/index/getDanmuInfo?${signed}`,
    cookie,
    deps,
    signal,
  );
  const code = typeof res.code === 'number' ? res.code : -1;
  if (code !== 0) {
    throw new BiliError('api', MSG_NET_ERROR, code);
  }

  const data = isRecord(res.data) ? res.data : null;
  const token = data && typeof data.token === 'string' ? data.token : '';
  const rawHosts = data && Array.isArray(data.host_list) ? data.host_list : [];
  const hosts: DanmuHost[] = [];
  for (const item of rawHosts) {
    if (!isRecord(item)) continue;
    const host = typeof item.host === 'string' ? item.host.trim() : '';
    const wssPort =
      typeof item.wss_port === 'number' && Number.isFinite(item.wss_port) && item.wss_port > 0
        ? Math.trunc(item.wss_port)
        : 0;
    if (host && wssPort > 0) {
      hosts.push({ host, wssPort });
    }
  }
  if (!token || hosts.length === 0) {
    throw new BiliError('api', MSG_NET_ERROR);
  }
  return { token, hosts };
}

export async function getUserWithDeps(
  cookie: string,
  deps: Pick<BiliDeps, 'fetch' | 'clock'> = defaultDeps,
): Promise<{ uid: string; name: string } | null> {
  const clean = sanitizeCookie(cookie);
  if (!clean) return null;

  const nav = await fetchNav(clean, deps, undefined, MSG_USER_ERROR);
  if (!nav.isLogin || nav.uid <= 0) return null;
  return { uid: String(nav.uid), name: nav.name };
}

function collectRawGifts(data: Record<string, unknown>): unknown[] {
  const out: unknown[] = [];
  const cfg = isRecord(data.gift_config) ? data.gift_config : null;
  if (!cfg) return out;

  const base = isRecord(cfg.base_config) ? cfg.base_config : null;
  if (base && Array.isArray(base.list)) {
    out.push(...base.list);
  }

  const roomCfg = cfg.room_config;
  if (Array.isArray(roomCfg)) {
    out.push(...roomCfg);
  } else if (isRecord(roomCfg) && Array.isArray(roomCfg.list)) {
    out.push(...roomCfg.list);
  }
  return out;
}

export async function getRoomGiftsWithDeps(
  room: string,
  deps: Pick<BiliDeps, 'fetch' | 'clock'> = defaultDeps,
): Promise<RoomGift[]> {
  const info = await fetchRoomInfo(room, deps);
  const url = `https://api.live.bilibili.com/xlive/web-room/v1/giftPanel/roomGiftList?platform=pc&room_id=${info.roomId}&area_parent_id=${info.parentAreaId}&area_id=${info.areaId}&source=live`;
  const res = await fetchJson(url, '', deps, undefined, MSG_GIFTS_ERROR);
  if (res.code !== 0 || !isRecord(res.data)) {
    throw new BiliError('api', MSG_GIFTS_ERROR, typeof res.code === 'number' ? res.code : -1);
  }

  const seen = new Set<string>();
  const seenNamePrice = new Set<string>();
  const gifts: RoomGift[] = [];

  for (const item of collectRawGifts(res.data)) {
    if (!isRecord(item)) continue;
    if (item.coin_type !== 'gold') continue;
    const rawId = item.id;
    const id =
      typeof rawId === 'number' && Number.isFinite(rawId) && rawId > 0
        ? String(Math.trunc(rawId))
        : typeof rawId === 'string' && rawId.trim()
          ? rawId.trim()
          : '';
    const name = typeof item.name === 'string' ? item.name.trim() : '';
    const rawPrice = item.price;
    if (!id || !name || typeof rawPrice !== 'number' || !Number.isFinite(rawPrice) || rawPrice < 0) {
      continue;
    }
    const price = rawPrice / 100;
    const namePriceKey = `${name}\0${price}`;
    if (seen.has(id) || seenNamePrice.has(namePriceKey)) continue;
    seen.add(id);
    seenNamePrice.add(namePriceKey);

    gifts.push({
      id,
      name,
      icon: normalizeIcon(item.img_basic),
      price,
    });
  }

  for (const g of GUARD_GIFTS) {
    const namePriceKey = `${g.name}\0${g.price}`;
    if (!seen.has(g.id) && !seenNamePrice.has(namePriceKey)) {
      seen.add(g.id);
      seenNamePrice.add(namePriceKey);
      gifts.push({ ...g });
    }
  }

  gifts.sort((a, b) => a.price - b.price);
  return gifts;
}
