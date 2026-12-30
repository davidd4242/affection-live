import type { LiveEvent } from '../api.ts';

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

export function parseLiveEvent(msg: Record<string, unknown>): LiveEvent | null {
  if (typeof msg.cmd !== 'string' || !msg.cmd) return null;
  const colon = msg.cmd.indexOf(':');
  const cmd = colon === -1 ? msg.cmd : msg.cmd.slice(0, colon);

  if (cmd === 'DANMU_MSG') {
    const info = msg.info;
    if (!Array.isArray(info) || info.length < 3) return null;
    if (typeof info[1] !== 'string') return null;
    const user = info[2];
    if (!Array.isArray(user) || user.length < 2) return null;

    const name = typeof user[1] === 'string' ? user[1] : String(user[1] ?? '');
    const uid = resolveDanmuUid(info, user[0], name);
    return {
      kind: 'chat',
      uid,
      name,
      text: info[1],
      sim: false,
    };
  }

  if (cmd === 'SEND_GIFT') {
    const d = msg.data;
    if (!isRecord(d)) return null;

    const gift = readIdString(d.giftId);
    const count = readPositiveInt(d.num);
    if (!gift || count <= 0) return null;

    const giftName = typeof d.giftName === 'string' ? d.giftName : '';
    const name = typeof d.uname === 'string' ? d.uname : '';
    const uid = resolveUid(d.uid, name);
    const tid =
      typeof d.tid === 'string'
        ? d.tid
        : typeof d.tid === 'number' && Number.isFinite(d.tid)
          ? String(d.tid)
          : '';
    const box = isRecord(d.blind_gift) ? readIdString(d.blind_gift.original_gift_id) : '';

    return {
      kind: 'gift',
      uid,
      name,
      tid,
      gift,
      giftName,
      count,
      box,
      sim: false,
    };
  }

  if (cmd === 'GUARD_BUY') {
    const d = msg.data;
    if (!isRecord(d)) return null;

    const level = typeof d.guard_level === 'number' ? d.guard_level : 0;
    const guardName = GUARD_NAMES[level];
    if (!guardName) return null;

    const count = d.num === undefined ? 1 : readPositiveInt(d.num);
    if (count <= 0) return null;

    const name = typeof d.username === 'string' ? d.username : '';
    const uid = resolveUid(d.uid, name);
    const tid = typeof d.tid === 'string' ? d.tid : '';

    return {
      kind: 'gift',
      uid,
      name,
      tid,
      gift: `guard-${level}`,
      giftName: guardName,
      count,
      box: '',
      sim: false,
    };
  }

  // COMBO_SEND（连击汇总）、SUPER_CHAT_MESSAGE 等按规格忽略
  return null;
}
