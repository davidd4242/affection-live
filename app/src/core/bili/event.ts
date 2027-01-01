import type { GiftIn, LiveEvent } from '../api.ts';
import {
  decodeBase64Strict,
  pbString,
  readPbMessage,
  toInt64,
  WIRE_BYTES,
  WIRE_VARINT,
} from './pb.ts';

const GUARD_NAMES: Record<number, string> = {
  1: '总督',
  2: '提督',
  3: '舰长',
};

const HEX_HASH_RE = /^[0-9a-fA-F]{1,8}$/;
const DEC_HASH_RE = /^\d+$/;
const MAX_HASH_UINT32 = 0xffffffff;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** 礼物和上舰消息不带匿名摘要，uid 为 0 时回退到用户名 */
function resolveUid(rawUid: unknown, name: string): string {
  if (typeof rawUid === 'number') {
    return Number.isFinite(rawUid) && Math.trunc(rawUid) > 0 ? String(Math.trunc(rawUid)) : name;
  }
  if (typeof rawUid === 'string') {
    const trimmed = rawUid.trim();
    return trimmed && trimmed !== '0' ? trimmed : name;
  }
  return name;
}

function readPositiveUid(rawUid: unknown): string {
  if (typeof rawUid === 'number') {
    return Number.isFinite(rawUid) && Math.trunc(rawUid) > 0 ? String(Math.trunc(rawUid)) : '';
  }
  if (typeof rawUid === 'string') {
    const trimmed = rawUid.trim();
    if (DEC_HASH_RE.test(trimmed)) {
      return trimmed.replace(/^0+/, '');
    }
  }
  return '';
}

function normalizeHexHash(raw: unknown): string {
  if (typeof raw !== 'string' || !HEX_HASH_RE.test(raw)) return '';
  // 去掉前导零并转小写，保证与十进制 user_hash 转十六进制后的结果一致
  return raw.toLowerCase().replace(/^0+/, '');
}

function readExtraUserHash(meta15: unknown): string {
  if (!isRecord(meta15) || typeof meta15.extra !== 'string') return '';
  let parsed: unknown;
  try {
    parsed = JSON.parse(meta15.extra);
  } catch {
    return '';
  }
  if (!isRecord(parsed)) return '';

  const raw = parsed.user_hash;
  let num = 0;
  if (typeof raw === 'number') {
    if (!Number.isInteger(raw)) return '';
    num = raw;
  } else if (typeof raw === 'string') {
    if (!DEC_HASH_RE.test(raw)) return '';
    num = Number(raw);
  } else {
    return '';
  }
  if (!Number.isSafeInteger(num) || num <= 0 || num > MAX_HASH_UINT32) return '';
  return num.toString(16);
}

/** 未登录时 B 站会把弹幕 uid 给成 0 并打码用户名，改用匿名摘要区分同打码名的不同观众，都缺失时再回退用户名 */
function resolveDanmuUid(info: unknown[], rawUid: unknown, name: string): string {
  const realUid = readPositiveUid(rawUid);
  if (realUid) return realUid;

  const meta = info[0];
  if (Array.isArray(meta)) {
    const hash = normalizeHexHash(meta[7]) || readExtraUserHash(meta[15]);
    if (hash) return `h:${hash}`;
  }
  return name;
}

function readIdString(v: unknown): string {
  if (typeof v === 'number' && Number.isFinite(v) && v > 0) return String(Math.trunc(v));
  if (typeof v === 'string') {
    const trimmed = v.trim();
    if (trimmed && trimmed !== '0') return trimmed;
  }
  return '';
}

function readPositiveInt(v: unknown): number {
  if (typeof v === 'number' && Number.isFinite(v) && v > 0) return Math.floor(v);
  return 0;
}

function parseSendGiftLegacy(
  d: Record<string, unknown>,
  cmd: string,
  onBadGift?: (cmd: string) => void,
): LiveEvent[] {
  const gift = readIdString(d.giftId);
  const count = readPositiveInt(d.num);
  if (!gift || count <= 0) {
    onBadGift?.(cmd);
    return [];
  }

  const giftName = typeof d.giftName === 'string' ? d.giftName : '';
  const name = typeof d.uname === 'string' ? d.uname : '';
  const uid = resolveUid(d.uid, name);
  const tid =
    typeof d.tid === 'string'
      ? d.tid
      : typeof d.tid === 'number' && Number.isFinite(d.tid)
        ? String(d.tid)
        : '';
  const blind = isRecord(d.blind_gift) ? d.blind_gift : null;
  const box = blind ? readIdString(blind.original_gift_id) : '';
  const boxName =
    blind && typeof blind.original_gift_name === 'string' ? blind.original_gift_name : '';

  const ev: GiftIn = {
    kind: 'gift',
    uid,
    name,
    tid,
    gift,
    giftName,
    count,
    box,
    ...(boxName ? { boxName } : {}),
    sim: false,
  };
  return [ev];
}

type PbGiftItem = {
  giftId: bigint;
  giftName: string;
  num: bigint;
  coinType: string;
  tid: string;
};

function parseSendGiftV2(
  d: Record<string, unknown>,
  cmd: string,
  onBadGift?: (cmd: string) => void,
): LiveEvent[] {
  // 网页播放器规则：没有 pb 时按旧结构读；有 pb 就解 pb
  if (d.pb === undefined || d.pb === null || d.pb === '') {
    return parseSendGiftLegacy(d, cmd, onBadGift);
  }
  if (typeof d.pb !== 'string') {
    onBadGift?.(cmd);
    return [];
  }

  const bytes = decodeBase64Strict(d.pb);
  if (!bytes) {
    onBadGift?.(cmd);
    return [];
  }

  let rawUid = 0n;
  let uname = '';
  let boxId = 0n;
  let boxName = '';
  let sw = false;
  let senderUid = 0n;
  const items: PbGiftItem[] = [];

  const ok = readPbMessage(bytes, (field, wire, value) => {
    if (field === 1 && wire === WIRE_VARINT) {
      rawUid = toInt64(value as bigint);
    } else if (field === 2 && wire === WIRE_BYTES) {
      uname = pbString(value as Uint8Array);
    } else if (field === 9 && wire === WIRE_BYTES) {
      return readPbMessage(value as Uint8Array, (bf, bw, bv) => {
        if (bf === 2 && bw === WIRE_VARINT) {
          boxId = toInt64(bv as bigint);
        } else if (bf === 3 && bw === WIRE_BYTES) {
          boxName = pbString(bv as Uint8Array);
        }
      });
    } else if (field === 10 && wire === WIRE_BYTES) {
      const item: PbGiftItem = { giftId: 0n, giftName: '', num: 0n, coinType: '', tid: '' };
      const itemOk = readPbMessage(value as Uint8Array, (gf, gw, gv) => {
        if (gf === 1 && gw === WIRE_VARINT) {
          item.giftId = toInt64(gv as bigint);
        } else if (gf === 2 && gw === WIRE_BYTES) {
          item.giftName = pbString(gv as Uint8Array);
        } else if (gf === 3 && gw === WIRE_VARINT) {
          item.num = toInt64(gv as bigint);
        } else if (gf === 8 && gw === WIRE_BYTES) {
          item.coinType = pbString(gv as Uint8Array);
        } else if (gf === 9 && gw === WIRE_BYTES) {
          item.tid = pbString(gv as Uint8Array);
        }
      });
      if (!itemOk) return false;
      items.push(item);
    } else if (field === 11 && wire === WIRE_VARINT) {
      sw = (value as bigint) !== 0n;
    } else if (field === 15 && wire === WIRE_BYTES) {
      return readPbMessage(value as Uint8Array, (sf, swire, sv) => {
        if (sf === 1 && swire === WIRE_VARINT) {
          senderUid = toInt64(sv as bigint);
        }
      });
    }
  });

  if (!ok) {
    onBadGift?.(cmd);
    return [];
  }
  if (!sw || items.length === 0) return [];

  const uid = rawUid > 0n ? rawUid.toString() : senderUid > 0n ? senderUid.toString() : uname;
  const box = boxId > 0n ? boxId.toString() : '';

  const out: LiveEvent[] = [];
  const usedTids = new Set<string>();
  const tidCounts = new Map<string, number>();

  for (const item of items) {
    if (item.giftId <= 0n || item.num <= 0n) continue;
    const count =
      item.num > BigInt(Number.MAX_SAFE_INTEGER) ? Number.MAX_SAFE_INTEGER : Number(item.num);

    // 同一条消息里多个礼物 tid 相同时，第一个保持原样（便于与旧消息去重），后续加后缀区分
    let tid = item.tid;
    if (tid) {
      if (usedTids.has(tid)) {
        let idx = (tidCounts.get(tid) ?? 1) + 1;
        while (usedTids.has(`${tid}#${idx}`)) idx += 1;
        tidCounts.set(tid, idx);
        tid = `${tid}#${idx}`;
      } else {
        tidCounts.set(tid, 1);
      }
      usedTids.add(tid);
    }

    out.push({
      kind: 'gift',
      uid,
      name: uname,
      tid,
      gift: item.giftId.toString(),
      giftName: item.giftName,
      count,
      box,
      ...(boxName ? { boxName } : {}),
      sim: false,
    });
  }

  return out;
}

export function parseLiveEvents(
  msg: Record<string, unknown>,
  onBadGift?: (cmd: string) => void,
): LiveEvent[] {
  if (typeof msg.cmd !== 'string' || !msg.cmd) return [];
  const colon = msg.cmd.indexOf(':');
  const cmd = colon === -1 ? msg.cmd : msg.cmd.slice(0, colon);

  if (cmd === 'DANMU_MSG') {
    const info = msg.info;
    if (!Array.isArray(info) || info.length < 3) return [];
    if (typeof info[1] !== 'string') return [];
    const user = info[2];
    if (!Array.isArray(user) || user.length < 2) return [];

    const name = typeof user[1] === 'string' ? user[1] : String(user[1] ?? '');
    const uid = resolveDanmuUid(info, user[0], name);
    return [
      {
        kind: 'chat',
        uid,
        name,
        text: info[1],
        sim: false,
      },
    ];
  }

  if (cmd === 'SEND_GIFT_V2') {
    const d = msg.data;
    if (!isRecord(d)) {
      onBadGift?.(cmd);
      return [];
    }
    return parseSendGiftV2(d, cmd, onBadGift);
  }

  if (cmd === 'SEND_GIFT') {
    const d = msg.data;
    if (!isRecord(d)) {
      onBadGift?.(cmd);
      return [];
    }
    return parseSendGiftLegacy(d, cmd, onBadGift);
  }

  if (cmd === 'GUARD_BUY') {
    const d = msg.data;
    if (!isRecord(d)) return [];

    const level = typeof d.guard_level === 'number' ? d.guard_level : 0;
    const guardName = GUARD_NAMES[level];
    if (!guardName) return [];

    const count = d.num === undefined ? 1 : readPositiveInt(d.num);
    if (count <= 0) return [];

    const name = typeof d.username === 'string' ? d.username : '';
    const uid = resolveUid(d.uid, name);
    const tid = typeof d.tid === 'string' ? d.tid : '';

    return [
      {
        kind: 'gift',
        uid,
        name,
        tid,
        gift: `guard-${level}`,
        giftName: guardName,
        count,
        box: '',
        sim: false,
      },
    ];
  }

  // COMBO_SEND（连击汇总）、SUPER_CHAT_MESSAGE 等按规格忽略
  return [];
}
