import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { describe, it } from 'node:test';
import { brotliCompressSync, deflateSync } from 'node:zlib';

import type { Clock, LiveEvent } from '../src/core/api.ts';
import type { BiliDeps, HttpFetch, HttpResponse, WsFactory, WsSocket } from '../src/core/bili/deps.ts';
import { parseLiveEvents } from '../src/core/bili/event.ts';
import { readPbMessage } from '../src/core/bili/pb.ts';
import { getRoomGiftsWithDeps, getUserWithDeps } from '../src/core/bili/http.ts';
import * as biliPublic from '../src/core/bili/index.ts';
import {
  decodePackets,
  encodeAuth,
  encodeHeartbeat,
  encodePacket,
  OP_AUTH,
  OP_AUTH_REPLY,
  OP_HEARTBEAT,
  OP_HEARTBEAT_REPLY,
  OP_MESSAGE,
} from '../src/core/bili/packet.ts';
import { createRoomWithDeps } from '../src/core/bili/room.ts';
import { extractWbiKey, readCookieField, signWbi } from '../src/core/bili/wbi.ts';

// ───────── 测试桩：假时钟、假 WebSocket、假 HTTP ─────────

type TimerTask = { id: number; at: number; fn: () => void };

class FakeClock implements Clock {
  private time = 1_700_000_000_000;
  private nextId = 1;
  private timers = new Map<number, TimerTask>();

  now(): number {
    return this.time;
  }

  setTimeout(fn: () => void, ms: number): unknown {
    const id = this.nextId++;
    this.timers.set(id, { id, at: this.time + Math.max(0, ms), fn });
    return id;
  }

  clearTimeout(id: unknown): void {
    if (typeof id === 'number') {
      this.timers.delete(id);
    }
  }

  pendingCount(): number {
    return this.timers.size;
  }

  async advance(ms: number): Promise<void> {
    const target = this.time + ms;
    while (true) {
      let next: TimerTask | null = null;
      for (const t of this.timers.values()) {
        if (t.at <= target && (!next || t.at < next.at || (t.at === next.at && t.id < next.id))) {
          next = t;
        }
      }
      if (!next) break;
      this.timers.delete(next.id);
      this.time = next.at;
      next.fn();
      await flushMicrotasks();
    }
    this.time = target;
    await flushMicrotasks();
  }
}

async function flushMicrotasks(): Promise<void> {
  await new Promise<void>((resolve) => setImmediate(resolve));
}

class FakeWs implements WsSocket {
  readonly url: string;
  readonly sent: Buffer[] = [];
  closed = false;

  private openFn: (() => void) | null = null;
  private msgFn: ((data: Buffer) => void) | null = null;
  private errFn: ((err: Error) => void) | null = null;
  private closeFn: ((code: number) => void) | null = null;

  constructor(url: string) {
    this.url = url;
  }

  send(data: Buffer): void {
    this.sent.push(Buffer.from(data));
  }

  close(): void {
    this.closed = true;
  }

  onOpen(fn: () => void): void {
    this.openFn = fn;
  }

  onMessage(fn: (data: Buffer) => void): void {
    this.msgFn = fn;
  }

  onError(fn: (err: Error) => void): void {
    this.errFn = fn;
  }

  onClose(fn: (code: number) => void): void {
    this.closeFn = fn;
  }

  emitOpen(): void {
    this.openFn?.();
  }

  emitMessage(data: Buffer): void {
    this.msgFn?.(data);
  }

  emitError(err: Error = new Error('socket error')): void {
    this.errFn?.(err);
  }

  emitClose(code = 1006): void {
    this.closeFn?.(code);
  }
}

function jsonResp(body: unknown, status = 200): HttpResponse {
  return {
    ok: status >= 200 && status < 300,
    status,
    async json() {
      return body;
    },
  };
}

function makeAuthReply(code = 0): Buffer {
  return encodePacket(OP_AUTH_REPLY, JSON.stringify({ code }), 1);
}

function makeHeartbeatReply(popularity = 1234): Buffer {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(popularity, 0);
  return encodePacket(OP_HEARTBEAT_REPLY, b, 1);
}

function makeMsgPacket(payload: Record<string, unknown>, protover = 0): Buffer {
  return encodePacket(OP_MESSAGE, JSON.stringify(payload), protover);
}

function wrapZlib(inner: Buffer): Buffer {
  return encodePacket(OP_MESSAGE, deflateSync(inner), 2);
}

function wrapBrotli(inner: Buffer): Buffer {
  return encodePacket(OP_MESSAGE, brotliCompressSync(inner), 3);
}

const WBI_IMG_1 = 'https://i0.hdslb.com/bfs/wbi/7cd084941338484aae1ad9425b84077c.png';
const WBI_SUB_1 = 'https://i0.hdslb.com/bfs/wbi/4932caff0ff746eab6f01bf08b70ac45.png';
const WBI_IMG_2 = 'https://i0.hdslb.com/bfs/wbi/11112222333344445555666677778888.png';
const WBI_SUB_2 = 'https://i0.hdslb.com/bfs/wbi/aaaabbbbccccddddeeeeffff00001111.png';

type RecordedFetch = { url: string; headers: Record<string, string> };

function makeEnv(
  handler: (url: string, headers: Record<string, string>, idx: number) => Promise<HttpResponse> | HttpResponse,
) {
  const clock = new FakeClock();
  const fetches: RecordedFetch[] = [];
  const sockets: FakeWs[] = [];

  const fakeFetch: HttpFetch = async (url, init) => {
    const idx = fetches.length;
    fetches.push({ url, headers: { ...init.headers } });
    return await handler(url, init.headers, idx);
  };

  const createWs: WsFactory = (url) => {
    const ws = new FakeWs(url);
    sockets.push(ws);
    return ws;
  };

  const deps: BiliDeps = { fetch: fakeFetch, createWs, clock };
  return { clock, fetches, sockets, deps };
}

// ───────── 1. 二进制协议解包/封包 ─────────

describe('二进制封包与解包', () => {
  it('认证包与心跳包格式正确', () => {
    const auth = encodeAuth({ uid: 42, roomid: 21452505, buvid: 'B3-TEST', key: 'TOK-1' });
    assert.equal(auth.readUInt32BE(0), auth.length);
    assert.equal(auth.readUInt16BE(4), 16);
    assert.equal(auth.readUInt16BE(6), 1);
    assert.equal(auth.readUInt32BE(8), OP_AUTH);
    assert.equal(auth.readUInt32BE(12), 1);
    assert.deepEqual(JSON.parse(auth.subarray(16).toString('utf8')), {
      uid: 42,
      roomid: 21452505,
      protover: 2,
      platform: 'web',
      type: 2,
      buvid: 'B3-TEST',
      key: 'TOK-1',
    });

    const hb = encodeHeartbeat();
    assert.equal(hb.length, 16);
    assert.equal(hb.readUInt32BE(0), 16);
    assert.equal(hb.readUInt32BE(8), OP_HEARTBEAT);
  });

  it('支持 zlib（protover 2）与 brotli（protover 3）一包多条及嵌套解包', () => {
    const m1 = makeMsgPacket({ cmd: 'DANMU_MSG', info: [[], '1', [101, '观众甲']] });
    const m2 = makeMsgPacket({ cmd: 'DANMU_MSG', info: [[], '2', [102, '观众乙']] });
    const m3 = makeMsgPacket({ cmd: 'SEND_GIFT', data: { giftId: 1, giftName: '小花', num: 3, uid: 103, uname: '观众丙' } });

    const zMulti = wrapZlib(Buffer.concat([m1, m2]));
    const zDecoded = decodePackets(zMulti);
    assert.equal(zDecoded.length, 2);
    assert.equal(zDecoded[0].kind, 'msg');
    assert.equal(zDecoded[1].kind, 'msg');

    const bMulti = wrapBrotli(Buffer.concat([m2, m3]));
    const bDecoded = decodePackets(bMulti);
    assert.equal(bDecoded.length, 2);
    assert.equal(bDecoded[0].kind, 'msg');
    assert.equal(bDecoded[1].kind, 'msg');

    // 嵌套压缩：brotli 内嵌 zlib，外层同时拼接认证回包和心跳回包
    const nested = Buffer.concat([
      makeAuthReply(0),
      makeHeartbeatReply(999),
      wrapBrotli(Buffer.concat([wrapZlib(Buffer.concat([m1, m2])), m3])),
    ]);
    const all = decodePackets(nested);
    assert.equal(all.length, 5);
    assert.deepEqual(all[0], { kind: 'auth', code: 0 });
    assert.deepEqual(all[1], { kind: 'heartbeat', popularity: 999 });
    assert.equal(all[2].kind, 'msg');
    assert.equal(all[3].kind, 'msg');
    assert.equal(all[4].kind, 'msg');
  });

  it('残缺包、长度异常包、损坏压缩包和坏 JSON 不崩溃且保留前序合法包', () => {
    assert.deepEqual(decodePackets(Buffer.alloc(0)), []);
    assert.deepEqual(decodePackets(Buffer.alloc(10)), []);

    // packetLen = 0（防止死循环）
    const zeroLen = Buffer.alloc(16);
    assert.deepEqual(decodePackets(zeroLen), []);

    // headerLen > packetLen
    const badHeader = Buffer.alloc(20);
    badHeader.writeUInt32BE(20, 0);
    badHeader.writeUInt16BE(24, 4);
    assert.deepEqual(decodePackets(badHeader), []);

    // 合法包 + 被截断的尾包
    const good = makeMsgPacket({ cmd: 'DANMU_MSG', info: [[], '1', [1, '甲']] });
    const truncated = good.subarray(0, good.length - 5);
    const partial = decodePackets(Buffer.concat([good, truncated]));
    assert.equal(partial.length, 1);
    assert.equal(partial[0].kind, 'msg');

    // 损坏 zlib + 损坏 brotli + 坏 JSON + 后续合法包
    const badZlib = encodePacket(OP_MESSAGE, Buffer.from([0x78, 0x9c, 0xff, 0x00, 0xaa]), 2);
    const badBrotli = encodePacket(OP_MESSAGE, Buffer.from([0xde, 0xad, 0xbe, 0xef]), 3);
    const badJson = encodePacket(OP_MESSAGE, '{broken json', 0);
    const mixed = decodePackets(Buffer.concat([badZlib, badBrotli, badJson, good]));
    assert.equal(mixed.length, 1);
    assert.equal(mixed[0].kind, 'msg');
  });
});

// ───────── 测试用最小 protobuf 编码小工具 ─────────

function encodeVarint(val: bigint): Buffer {
  let v = val < 0n ? (1n << 64n) + val : val;
  const bytes: number[] = [];
  do {
    let b = Number(v & 0x7fn);
    v >>= 7n;
    if (v > 0n) b |= 0x80;
    bytes.push(b);
  } while (v > 0n);
  return Buffer.from(bytes);
}

function pbTag(field: number, wire: number): Buffer {
  return encodeVarint((BigInt(field) << 3n) | BigInt(wire));
}

function pbVarint(field: number, val: bigint | number): Buffer {
  return Buffer.concat([pbTag(field, 0), encodeVarint(BigInt(val))]);
}

function pbFixed64(field: number, buf8: Buffer): Buffer {
  return Buffer.concat([pbTag(field, 1), buf8]);
}

function pbBytes(field: number, data: Buffer): Buffer {
  return Buffer.concat([pbTag(field, 2), encodeVarint(BigInt(data.length)), data]);
}

function pbStringField(field: number, text: string): Buffer {
  return pbBytes(field, Buffer.from(text, 'utf8'));
}

function pbFixed32(field: number, buf4: Buffer): Buffer {
  return Buffer.concat([pbTag(field, 5), buf4]);
}

type TestGiftItem = {
  giftId?: bigint | number;
  giftName?: string;
  num?: bigint | number;
  coinType?: string;
  tid?: string;
  extra?: Buffer[];
};

function encodeGiftItem(item: TestGiftItem): Buffer {
  const parts: Buffer[] = [];
  if (item.giftId !== undefined) parts.push(pbVarint(1, item.giftId));
  if (item.giftName !== undefined) parts.push(pbStringField(2, item.giftName));
  if (item.num !== undefined) parts.push(pbVarint(3, item.num));
  if (item.coinType !== undefined) parts.push(pbStringField(8, item.coinType));
  if (item.tid !== undefined) parts.push(pbStringField(9, item.tid));
  if (item.extra) parts.push(...item.extra);
  return Buffer.concat(parts);
}

function encodeBlindGift(origId?: bigint | number, origName?: string, extra: Buffer[] = []): Buffer {
  const parts: Buffer[] = [];
  if (origId !== undefined) parts.push(pbVarint(2, origId));
  if (origName !== undefined) parts.push(pbStringField(3, origName));
  parts.push(...extra);
  return Buffer.concat(parts);
}

function encodeSenderUinfo(uid: bigint | number, extra: Buffer[] = []): Buffer {
  return Buffer.concat([pbVarint(1, uid), ...extra]);
}

function encodeSendGiftV2(opts: {
  uid?: bigint | number;
  uname?: string;
  blindGift?: Buffer;
  gifts?: Buffer[];
  sw?: boolean;
  senderUinfo?: Buffer;
  extra?: Buffer[];
}): Buffer {
  const parts: Buffer[] = [];
  if (opts.uid !== undefined) parts.push(pbVarint(1, opts.uid));
  if (opts.uname !== undefined) parts.push(pbStringField(2, opts.uname));
  if (opts.blindGift) parts.push(pbBytes(9, opts.blindGift));
  if (opts.gifts) {
    for (const g of opts.gifts) parts.push(pbBytes(10, g));
  }
  if (opts.sw !== undefined) parts.push(pbVarint(11, opts.sw ? 1 : 0));
  if (opts.senderUinfo) parts.push(pbBytes(15, opts.senderUinfo));
  if (opts.extra) parts.push(...opts.extra);
  return Buffer.concat(parts);
}

// ───────── 2. 事件转换 ─────────

describe('事件转换', () => {
  it('解析 DANMU_MSG（含冒号后缀和 uid=0 回退用户名）', () => {
    const ev1 = parseLiveEvents({
      cmd: 'DANMU_MSG',
      info: [[], '1', [12345, '观众甲']],
    });
    assert.deepEqual(ev1, [{ kind: 'chat', uid: '12345', name: '观众甲', text: '1', sim: false }]);

    const ev2 = parseLiveEvents({
      cmd: 'DANMU_MSG:4:0:2:2:2:0',
      info: [[], '2', [0, '匿名观众']],
    });
    assert.deepEqual(ev2, [{ kind: 'chat', uid: '匿名观众', name: '匿名观众', text: '2', sim: false }]);
  });

  it('DANMU_MSG 未登录匿名摘要：同打码名可区分、双来源与前导零一致、非法回退名字、登录仍用真实 uid', () => {
    const makeMeta = (hash7: unknown, extra?: unknown): unknown[] => {
      const m: unknown[] = new Array(16).fill(0);
      m[7] = hash7;
      m[15] = extra === undefined ? {} : { extra };
      return m;
    };

    // 两个同打码名字但摘要不同的人，得到不同的 uid
    const [p1] = parseLiveEvents({
      cmd: 'DANMU_MSG',
      info: [makeMeta('a1b2c3d4'), '1', [0, '某***']],
    });
    const [p2] = parseLiveEvents({
      cmd: 'DANMU_MSG',
      info: [makeMeta('b5c6d7e8'), '2', [0, '某***']],
    });
    assert.equal(p1?.kind, 'chat');
    assert.equal(p2?.kind, 'chat');
    assert.equal(p1.uid, 'h:a1b2c3d4');
    assert.equal(p2.uid, 'h:b5c6d7e8');
    assert.notEqual(p1.uid, p2.uid);

    // 同一个人分别通过 info[0][7] 与 extra.user_hash，结果完全一致（含最大 32 位值）
    const [fromHex] = parseLiveEvents({
      cmd: 'DANMU_MSG',
      info: [makeMeta('FFFFFFFF'), '1', [0, '某***']],
    });
    const [fromExtra] = parseLiveEvents({
      cmd: 'DANMU_MSG',
      info: [makeMeta('', JSON.stringify({ user_hash: '4294967295' })), '1', [undefined, '某***']],
    });
    assert.equal(fromHex?.uid, 'h:ffffffff');
    assert.equal(fromExtra?.uid, 'h:ffffffff');

    // 前导零与大小写归一化：info[0][7] 与 extra.user_hash（0x001a2b = 6699）结果一致
    const [leadZero8] = parseLiveEvents({
      cmd: 'DANMU_MSG',
      info: [makeMeta('00001A2B'), '1', [0, '某***']],
    });
    const [leadZeroShort] = parseLiveEvents({
      cmd: 'DANMU_MSG',
      info: [makeMeta('01a2b'), '1', [0, '某***']],
    });
    const [fromDec] = parseLiveEvents({
      cmd: 'DANMU_MSG',
      info: [makeMeta(null, JSON.stringify({ user_hash: '6699' })), '1', [0, '某***']],
    });
    assert.equal(leadZero8?.uid, 'h:1a2b');
    assert.equal(leadZeroShort?.uid, 'h:1a2b');
    assert.equal(fromDec?.uid, 'h:1a2b');

    // 摘要非法、超长、全 0 或 extra 解析失败时回退到用户名且不抛错
    const invalidCases: unknown[][] = [
      makeMeta('00000000'),
      makeMeta('0'),
      makeMeta('123456789'),
      makeMeta('not-hex!'),
      makeMeta('', '{broken json'),
      makeMeta('', JSON.stringify({ user_hash: '0' })),
      makeMeta('', JSON.stringify({ user_hash: '4294967296' })),
      makeMeta('', JSON.stringify({ user_hash: '-10' })),
      makeMeta('', JSON.stringify({ user_hash: '1a2b' })),
    ];
    for (const meta of invalidCases) {
      const [ev] = parseLiveEvents({
        cmd: 'DANMU_MSG',
        info: [meta, '1', [0, '回退名***']],
      });
      assert.equal(ev?.kind, 'chat');
      assert.equal(ev.uid, '回退名***');
    }

    // info[0][7] 为全 0 时，若 extra.user_hash 合法则继续使用 extra
    const [fallbackToExtra] = parseLiveEvents({
      cmd: 'DANMU_MSG',
      info: [makeMeta('00000000', JSON.stringify({ user_hash: '255' })), '1', [0, '某***']],
    });
    assert.equal(fallbackToExtra?.uid, 'h:ff');

    // 登录后有真实正数 uid 时，即使带摘要也仍用真实 uid
    const [loggedIn] = parseLiveEvents({
      cmd: 'DANMU_MSG',
      info: [makeMeta('a1b2c3d4', JSON.stringify({ user_hash: '2712847316' })), '1', [987654, '正式用户']],
    });
    assert.deepEqual(loggedIn, { kind: 'chat', uid: '987654', name: '正式用户', text: '1', sim: false });
  });

  it('解析旧 SEND_GIFT（含普通礼物、盲盒、盲盒名、uid=0、缺失 tid）', () => {
    const normal = parseLiveEvents({
      cmd: 'SEND_GIFT',
      data: {
        giftId: 31036,
        giftName: '小花花',
        num: 5,
        uid: 888,
        uname: '观众乙',
        tid: 't-001',
        blind_gift: null,
      },
    });
    assert.deepEqual(normal, [
      {
        kind: 'gift',
        uid: '888',
        name: '观众乙',
        tid: 't-001',
        gift: '31036',
        giftName: '小花花',
        count: 5,
        box: '',
        sim: false,
      },
    ]);

    const blind = parseLiveEvents({
      cmd: 'SEND_GIFT',
      data: {
        giftId: 31500,
        giftName: '爆出礼物',
        num: 2,
        uid: 0,
        uname: '某***',
        blind_gift: { original_gift_id: 32000, original_gift_name: '心动盲盒' },
      },
    });
    assert.deepEqual(blind, [
      {
        kind: 'gift',
        uid: '某***',
        name: '某***',
        tid: '',
        gift: '31500',
        giftName: '爆出礼物',
        count: 2,
        box: '32000',
        boxName: '心动盲盒',
        sim: false,
      },
    ]);
  });

  it('解析 SEND_GIFT_V2（单个礼物、多个礼物、同 tid 去重后缀、盲盒、冒号后缀、无 pb 回退旧结构）', () => {
    // 1. 单个礼物
    const singlePb = encodeSendGiftV2({
      uid: 123456,
      uname: '礼物观众',
      gifts: [encodeGiftItem({ giftId: 34102, giftName: '人气票', num: 3, coinType: 'gold', tid: 'v2-t1' })],
      sw: true,
    });
    assert.deepEqual(
      parseLiveEvents({ cmd: 'SEND_GIFT_V2', data: { pb: singlePb.toString('base64') } }),
      [
        {
          kind: 'gift',
          uid: '123456',
          name: '礼物观众',
          tid: 'v2-t1',
          gift: '34102',
          giftName: '人气票',
          count: 3,
          box: '',
          sim: false,
        },
      ],
    );

    // 2. 多个礼物 + 相同 tid 从第二个起加后缀区分，第一个保持原样；空 tid 保持为空
    const multiPb = encodeSendGiftV2({
      uid: 777,
      uname: '连送观众',
      gifts: [
        encodeGiftItem({ giftId: 31036, giftName: '小花花', num: 2, coinType: 'gold', tid: 'same-tid' }),
        encodeGiftItem({ giftId: 35534, giftName: '打call', num: 1, coinType: 'gold', tid: 'same-tid' }),
        encodeGiftItem({ giftId: 35520, giftName: '比心', num: 4, coinType: 'gold', tid: 'same-tid' }),
        encodeGiftItem({ giftId: 30606, giftName: '泡泡机', num: 1, coinType: 'gold', tid: '' }),
      ],
      sw: true,
    });
    assert.deepEqual(
      parseLiveEvents({ cmd: 'SEND_GIFT_V2:1:0', data: { pb: multiPb.toString('base64') } }),
      [
        { kind: 'gift', uid: '777', name: '连送观众', tid: 'same-tid', gift: '31036', giftName: '小花花', count: 2, box: '', sim: false },
        { kind: 'gift', uid: '777', name: '连送观众', tid: 'same-tid#2', gift: '35534', giftName: '打call', count: 1, box: '', sim: false },
        { kind: 'gift', uid: '777', name: '连送观众', tid: 'same-tid#3', gift: '35520', giftName: '比心', count: 4, box: '', sim: false },
        { kind: 'gift', uid: '777', name: '连送观众', tid: '', gift: '30606', giftName: '泡泡机', count: 1, box: '', sim: false },
      ],
    );

    // 3. 盲盒（original_gift_id + original_gift_name）
    const blindPb = encodeSendGiftV2({
      uid: 999,
      uname: '盲盒观众',
      blindGift: encodeBlindGift(32251, '心动盲盒'),
      gifts: [encodeGiftItem({ giftId: 31164, giftName: '粉丝团灯牌', num: 1, coinType: 'gold', tid: 'box-t1' })],
      sw: true,
    });
    assert.deepEqual(
      parseLiveEvents({ cmd: 'SEND_GIFT_V2', data: { pb: blindPb.toString('base64') } }),
      [
        {
          kind: 'gift',
          uid: '999',
          name: '盲盒观众',
          tid: 'box-t1',
          gift: '31164',
          giftName: '粉丝团灯牌',
          count: 1,
          box: '32251',
          boxName: '心动盲盒',
          sim: false,
        },
      ],
    );

    // 4. 没有 pb 而 data 是旧结构时按旧结构读
    assert.deepEqual(
      parseLiveEvents({
        cmd: 'SEND_GIFT_V2',
        data: { giftId: 31036, giftName: '小花花', num: 2, uid: 55, uname: '旧格式', tid: 'legacy-1' },
      }),
      [
        {
          kind: 'gift',
          uid: '55',
          name: '旧格式',
          tid: 'legacy-1',
          gift: '31036',
          giftName: '小花花',
          count: 2,
          box: '',
          sim: false,
        },
      ],
    );
  });

  it('SEND_GIFT_V2：switch 为假/缺失忽略、uid=0 回退 sender_uinfo 和用户名、超过 2^53 的 uid、跳过未知字段', () => {
    // switch=false 和未写 switch 都忽略
    const swFalse = encodeSendGiftV2({
      uid: 100,
      uname: '甲',
      gifts: [encodeGiftItem({ giftId: 1, giftName: '花', num: 1, tid: 't1' })],
      sw: false,
    });
    const swMissing = encodeSendGiftV2({
      uid: 100,
      uname: '甲',
      gifts: [encodeGiftItem({ giftId: 1, giftName: '花', num: 1, tid: 't2' })],
    });
    assert.deepEqual(parseLiveEvents({ cmd: 'SEND_GIFT_V2', data: { pb: swFalse.toString('base64') } }), []);
    assert.deepEqual(parseLiveEvents({ cmd: 'SEND_GIFT_V2', data: { pb: swMissing.toString('base64') } }), []);

    // uid=0 时先看 sender_uinfo.uid，再回退 uname
    const uidFromSender = encodeSendGiftV2({
      uid: 0,
      uname: '用户A',
      senderUinfo: encodeSenderUinfo(9007199254740995n),
      gifts: [encodeGiftItem({ giftId: 1, giftName: '花', num: 1, tid: 't3' })],
      sw: true,
    });
    assert.equal(parseLiveEvents({ cmd: 'SEND_GIFT_V2', data: { pb: uidFromSender.toString('base64') } })[0]?.uid, '9007199254740995');

    const uidFallbackName = encodeSendGiftV2({
      uid: 0,
      uname: '游客名',
      senderUinfo: encodeSenderUinfo(0),
      gifts: [encodeGiftItem({ giftId: 1, giftName: '花', num: 1, tid: 't4' })],
      sw: true,
    });
    assert.equal(parseLiveEvents({ cmd: 'SEND_GIFT_V2', data: { pb: uidFallbackName.toString('base64') } })[0]?.uid, '游客名');

    // 顶层 uid 超过 2^53（Number.MAX_SAFE_INTEGER = 9007199254740991）精确保留
    const bigUid = 354612345678901234n;
    const bigUidPb = encodeSendGiftV2({
      uid: bigUid,
      uname: '大号观众',
      gifts: [encodeGiftItem({ giftId: 34102, giftName: '人气票', num: 2, tid: 'big-1' })],
      sw: true,
    });
    assert.equal(parseLiveEvents({ cmd: 'SEND_GIFT_V2', data: { pb: bigUidPb.toString('base64') } })[0]?.uid, '354612345678901234');

    // 未知字段（线型 0/1/2/5 全覆盖）在外层与嵌套消息里都能安全跳过
    const unknownFields = [
      pbVarint(30, 123456789n),
      pbFixed64(31, Buffer.from([1, 2, 3, 4, 5, 6, 7, 8])),
      pbStringField(32, 'unknown-bytes-payload'),
      pbFixed32(33, Buffer.from([9, 10, 11, 12])),
    ];
    const withUnknown = encodeSendGiftV2({
      uid: 8888,
      uname: '带未知字段',
      blindGift: encodeBlindGift(32000, '神秘盒', unknownFields),
      gifts: [
        encodeGiftItem({
          giftId: 34102,
          giftName: '人气票',
          num: 5,
          coinType: 'gold',
          tid: 'unk-1',
          extra: unknownFields,
        }),
      ],
      sw: true,
      senderUinfo: encodeSenderUinfo(9999, unknownFields),
      extra: unknownFields,
    });
    assert.deepEqual(
      parseLiveEvents({ cmd: 'SEND_GIFT_V2', data: { pb: withUnknown.toString('base64') } }),
      [
        {
          kind: 'gift',
          uid: '8888',
          name: '带未知字段',
          tid: 'unk-1',
          gift: '34102',
          giftName: '人气票',
          count: 5,
          box: '32000',
          boxName: '神秘盒',
          sim: false,
        },
      ],
    );
  });

  it('pb 读取器与 SEND_GIFT_V2 面对截断、超长 varint、非法线型和乱码安全返回空且不抛错', () => {
    const valid = encodeSendGiftV2({
      uid: 123,
      uname: '正常',
      blindGift: encodeBlindGift(900, '盲盒'),
      gifts: [encodeGiftItem({ giftId: 31036, giftName: '小花花', num: 2, tid: 'ok' })],
      sw: true,
      extra: [pbFixed64(20, Buffer.alloc(8)), pbFixed32(21, Buffer.alloc(4))],
    });

    // 任意长度截断（只要不是恰好落在完整字段边界上就会失败，且永不抛异常）
    for (let len = 1; len < valid.length; len += 1) {
      const slice = valid.subarray(0, len);
      assert.doesNotThrow(() => {
        readPbMessage(slice, () => {});
        parseLiveEvents({ cmd: 'SEND_GIFT_V2', data: { pb: slice.toString('base64') } });
      });
    }
    // 明确截断的 length-delimited、fixed64、fixed32、varint
    assert.equal(readPbMessage(Buffer.from([0x12, 0x05, 0x61, 0x62]), () => {}), false);
    assert.equal(readPbMessage(Buffer.from([0x09, 1, 2, 3]), () => {}), false);
    assert.equal(readPbMessage(Buffer.from([0x0d, 1, 2]), () => {}), false);
    assert.equal(readPbMessage(Buffer.from([0x08, 0x80]), () => {}), false);

    // 超长 varint（11 字节、第 10 字节 > 1）
    assert.equal(
      readPbMessage(Buffer.from([0x08, 0x81, 0x81, 0x81, 0x81, 0x81, 0x81, 0x81, 0x81, 0x81, 0x81, 0x01]), () => {}),
      false,
    );
    assert.equal(
      readPbMessage(Buffer.from([0x08, 0x81, 0x81, 0x81, 0x81, 0x81, 0x81, 0x81, 0x81, 0x81, 0x02]), () => {}),
      false,
    );

    // 非法线型（3/4/6/7）和 0 号字段
    assert.equal(readPbMessage(Buffer.from([(1 << 3) | 3]), () => {}), false);
    assert.equal(readPbMessage(Buffer.from([(1 << 3) | 4]), () => {}), false);
    assert.equal(readPbMessage(Buffer.from([(1 << 3) | 6]), () => {}), false);
    assert.equal(readPbMessage(Buffer.from([(1 << 3) | 7]), () => {}), false);
    assert.equal(readPbMessage(Buffer.from([0x00, 0x01]), () => {}), false);

    // 乱码 base64、非法类型、截断 pb 会触发 onBadGift（只传消息名），而 switch=false 不触发
    const badCmds: string[] = [];
    for (const badPb of ['!!!乱码@@@', 'not=valid=b64', 'a', valid.subarray(0, valid.length - 3).toString('base64'), 12345, {}]) {
      assert.deepEqual(
        parseLiveEvents({ cmd: 'SEND_GIFT_V2:1', data: { pb: badPb } }, (c) => badCmds.push(c)),
        [],
      );
    }
    assert.deepEqual(badCmds, [
      'SEND_GIFT_V2',
      'SEND_GIFT_V2',
      'SEND_GIFT_V2',
      'SEND_GIFT_V2',
      'SEND_GIFT_V2',
      'SEND_GIFT_V2',
    ]);
    const swFalseOnly = encodeSendGiftV2({
      uid: 1,
      uname: '甲',
      gifts: [encodeGiftItem({ giftId: 1, giftName: '花', num: 1, tid: 'sw' })],
      sw: false,
    });
    const swBad: string[] = [];
    assert.deepEqual(
      parseLiveEvents({ cmd: 'SEND_GIFT_V2', data: { pb: swFalseOnly.toString('base64') } }, (c) => swBad.push(c)),
      [],
    );
    assert.deepEqual(swBad, []);
  });

  it('解析 GUARD_BUY 三档大航海，忽略 COMBO_SEND 和 SUPER_CHAT_MESSAGE', () => {
    assert.deepEqual(
      parseLiveEvents({
        cmd: 'GUARD_BUY',
        data: { uid: 11, username: '船员一', guard_level: 3, num: 1 },
      }),
      [
        {
          kind: 'gift',
          uid: '11',
          name: '船员一',
          tid: '',
          gift: 'guard-3',
          giftName: '舰长',
          count: 1,
          box: '',
          sim: false,
        },
      ],
    );
    assert.deepEqual(
      parseLiveEvents({
        cmd: 'GUARD_BUY',
        data: { uid: 12, username: '船员二', guard_level: 2, num: 2 },
      }),
      [
        {
          kind: 'gift',
          uid: '12',
          name: '船员二',
          tid: '',
          gift: 'guard-2',
          giftName: '提督',
          count: 2,
          box: '',
          sim: false,
        },
      ],
    );
    assert.deepEqual(
      parseLiveEvents({
        cmd: 'GUARD_BUY',
        data: { uid: 13, username: '船员三', guard_level: 1, num: 1 },
      }),
      [
        {
          kind: 'gift',
          uid: '13',
          name: '船员三',
          tid: '',
          gift: 'guard-1',
          giftName: '总督',
          count: 1,
          box: '',
          sim: false,
        },
      ],
    );

    assert.deepEqual(parseLiveEvents({ cmd: 'COMBO_SEND', data: { gift_id: 1, combo_num: 10 } }), []);
    assert.deepEqual(parseLiveEvents({ cmd: 'SUPER_CHAT_MESSAGE', data: { message: '你好' } }), []);
    assert.deepEqual(parseLiveEvents({ cmd: 'SUPER_CHAT_MESSAGE:1', data: { message: '你好' } }), []);
    assert.deepEqual(parseLiveEvents({ cmd: 'INTERACT_WORD', data: {} }), []);
    assert.deepEqual(parseLiveEvents({ cmd: 'GUARD_BUY', data: { uid: 1, username: '甲', guard_level: 9, num: 1 } }), []);
    // 残缺或非法字段安全忽略
    assert.deepEqual(parseLiveEvents({ cmd: 'DANMU_MSG', info: ['only-one'] }), []);
    assert.deepEqual(parseLiveEvents({ cmd: 'SEND_GIFT', data: { giftId: 1, num: 0, uid: 1, uname: '甲' } }), []);
    assert.deepEqual(parseLiveEvents({ cmd: 'SEND_GIFT', data: null }), []);
  });
});

// ───────── 3. WBI 签名与 Cookie 解析 ─────────

describe('WBI 签名与 Cookie 字段解析', () => {
  it('生成的 WBI 签名与参考实现算法一致', () => {
    const key = extractWbiKey(WBI_IMG_1, WBI_SUB_1);
    assert.equal(key.length, 32);

    const nowMs = 1_700_000_123_456;
    const qs = signWbi({ id: 7734200, type: 0, web_location: '444.8' }, key, nowMs);
    const expectedBase = 'id=7734200&type=0&web_location=444.8&wts=1700000123';
    const expectedRid = createHash('md5')
      .update(expectedBase + key)
      .digest('hex');
    assert.equal(qs, `${expectedBase}&w_rid=${expectedRid}`);
  });

  it('精确提取 buvid3 字段', () => {
    assert.equal(readCookieField('SESSDATA=a=b; buvid3=ABC-123; DedeUserID=9', 'buvid3'), 'ABC-123');
    assert.equal(readCookieField('x_buvid3=WRONG; buvid3=RIGHT', 'buvid3'), 'RIGHT');
    assert.equal(readCookieField('SESSDATA=only', 'buvid3'), '');
  });
});

// ───────── 4. getUser 与 getRoomGifts ─────────

describe('getUser 与 getRoomGifts', () => {
  it('getUser 支持有效登录、失效返回 null、空 cookie 不发请求、网络失败不泄露 cookie', async () => {
    const secret = 'SESSDATA=TOP_SECRET_999; bili_jct=JCT_SECRET';
    const { deps, fetches } = makeEnv((url, headers) => {
      if (url.includes('/x/web-interface/nav')) {
        if (headers.Cookie?.includes('VALID')) {
          return jsonResp({ code: 0, data: { isLogin: true, mid: 654321, uname: '测试主播' } });
        }
        if (headers.Cookie?.includes('EXPIRED')) {
          return jsonResp({ code: -101, data: { isLogin: false } });
        }
        throw new Error(`network failed with ${headers.Cookie}`);
      }
      return jsonResp({ code: -1 });
    });

    assert.equal(await getUserWithDeps('   ', deps), null);
    assert.equal(fetches.length, 0);

    assert.deepEqual(await getUserWithDeps('SESSDATA=VALID', deps), { uid: '654321', name: '测试主播' });
    assert.equal(await getUserWithDeps('SESSDATA=EXPIRED', deps), null);

    await assert.rejects(
      () => getUserWithDeps(secret, deps),
      (err: unknown) => {
        assert(err instanceof Error);
        assert(!err.message.includes('TOP_SECRET_999'));
        assert(!err.message.includes('SESSDATA'));
        assert.equal(err.message, '检查登录状态失败，请检查网络');
        return true;
      },
    );
  });

  it('getRoomGifts 解析短号、只取 gold 礼物、换算电池、补大航海并按价格升序', async () => {
    const { deps, fetches } = makeEnv((url) => {
      if (url.includes('/room/v1/Room/get_info')) {
        assert(url.includes('room_id=510'));
        return jsonResp({
          code: 0,
          data: { room_id: 21452505, title: '测试间', parent_area_id: 9, area_id: 371 },
        });
      }
      if (url.includes('/giftPanel/roomGiftList')) {
        assert(url.includes('room_id=21452505'));
        assert(url.includes('area_parent_id=9'));
        assert(url.includes('area_id=371'));
        return jsonResp({
          code: 0,
          data: {
            gift_config: {
              base_config: {
                list: [
                  { id: 1, name: '辣条', price: 100, coin_type: 'silver', img_basic: 'https://a/1.png' },
                  { id: 2, name: '梦幻城堡', price: 520000, coin_type: 'gold', img_basic: 'http://a/2.png' },
                  { id: 3, name: '小花花', price: 100, coin_type: 'gold', img_basic: '//a/3.png' },
                  { id: 4, name: '摩天大楼', price: 4500000, coin_type: 'gold', img_basic: 'https://a/4.png' },
                  { id: 5, name: '荧光棒', price: 1000, coin_type: 'gold', img_basic: 'invalid-url' },
                ],
              },
            },
          },
        });
      }
      throw new Error('unexpected url');
    });

    const list = await getRoomGiftsWithDeps('510', deps);
    assert.equal(fetches.length, 2);
    assert.deepEqual(list, [
      { id: '3', name: '小花花', icon: 'https://a/3.png', price: 1 },
      { id: '5', name: '荧光棒', icon: '', price: 10 },
      { id: 'guard-3', name: '舰长', icon: '', price: 1980 },
      { id: '2', name: '梦幻城堡', icon: 'https://a/2.png', price: 5200 },
      { id: 'guard-2', name: '提督', icon: '', price: 19980 },
      { id: '4', name: '摩天大楼', icon: 'https://a/4.png', price: 45000 },
      { id: 'guard-1', name: '总督', icon: '', price: 198000 },
    ]);
  });

  it('getRoomGifts 同名同价去重只留第一个，同名不同价保留', async () => {
    const { deps } = makeEnv((url) => {
      if (url.includes('/Room/get_info')) {
        return jsonResp({ code: 0, data: { room_id: 100, title: '间', parent_area_id: 1, area_id: 2 } });
      }
      if (url.includes('/giftPanel/roomGiftList')) {
        return jsonResp({
          code: 0,
          data: {
            gift_config: {
              base_config: {
                list: [
                  { id: 34102, name: '人气票', price: 100, coin_type: 'gold', img_basic: 'https://a/p1.png' },
                  { id: 33988, name: ' 人气票 ', price: 100, coin_type: 'gold', img_basic: 'https://a/p2.png' },
                  { id: 31164, name: '粉丝团灯牌', price: 100, coin_type: 'gold', img_basic: 'https://a/f1.png' },
                ],
              },
              room_config: [
                { id: 34001, name: '粉丝团灯牌', price: 100, coin_type: 'gold', img_basic: 'https://a/f2.png' },
                { id: 34002, name: '粉丝团灯牌', price: 1000, coin_type: 'gold', img_basic: 'https://a/f3.png' },
              ],
            },
          },
        });
      }
      throw new Error('unexpected url');
    });

    const list = await getRoomGiftsWithDeps('100', deps);
    const nonGuard = list.filter((g) => !g.id.startsWith('guard-'));
    assert.deepEqual(nonGuard, [
      { id: '34102', name: '人气票', icon: 'https://a/p1.png', price: 1 },
      { id: '31164', name: '粉丝团灯牌', icon: 'https://a/f1.png', price: 1 },
      { id: '34002', name: '粉丝团灯牌', icon: 'https://a/f3.png', price: 10 },
    ]);
  });

  it('getRoomGifts 遇到不存在的房间报简体中文错误', async () => {
    const { deps } = makeEnv(() => jsonResp({ code: 1, message: 'room not found' }));
    await assert.rejects(() => getRoomGiftsWithDeps('999999999', deps), { message: '没有这个直播间' });
    await assert.rejects(() => getRoomGiftsWithDeps('abc', deps), { message: '没有这个直播间' });
  });
});

// ───────── 5. 直播间连接、认证、WBI 刷新、心跳、断线重连与隔离 ─────────

describe('直播间连接与重连', () => {
  it('未登录连接：短号转长号、拿标题、WBI 签名、收包转事件', async () => {
    const { deps, fetches, sockets } = makeEnv((url) => {
      if (url.includes('/Room/get_info')) {
        return jsonResp({ code: 0, data: { room_id: 21452505, title: '晚上好测试间' } });
      }
      if (url.includes('/finger/spi')) {
        return jsonResp({ code: 0, data: { b_3: 'B3_ANON', b_4: 'B4/VAL' } });
      }
      if (url.includes('/web-interface/nav')) {
        return jsonResp({
          code: -101,
          data: { isLogin: false, wbi_img: { img_url: WBI_IMG_1, sub_url: WBI_SUB_1 } },
        });
      }
      if (url.includes('/getDanmuInfo')) {
        return jsonResp({
          code: 0,
          data: {
            token: 'TOK_ANON',
            host_list: [{ host: 'h0.example', wss_port: 443 }],
          },
        });
      }
      throw new Error('unexpected url: ' + url);
    });

    const states: Array<[string, string, string]> = [];
    const received: LiveEvent[] = [];
    const room = createRoomWithDeps(
      {
        state: (s, m, t) => states.push([s, m, t]),
        event: (e) => received.push(e),
      },
      deps,
    );

    const connecting = room.connect('510', '');
    await flushMicrotasks();

    assert.equal(sockets.length, 1);
    assert.equal(sockets[0].url, 'wss://h0.example:443/sub');

    // 验证 getDanmuInfo 带了真实房间号、w_rid、wts 与 buvid3 Cookie
    const dmReq = fetches.find((f) => f.url.includes('/getDanmuInfo'));
    assert(dmReq);
    assert(dmReq.url.includes('id=21452505'));
    assert(dmReq.url.includes('w_rid='));
    assert(dmReq.url.includes('wts='));
    assert(dmReq.headers.Cookie?.includes('buvid3=B3_ANON'));

    sockets[0].emitOpen();
    assert.equal(sockets[0].sent.length, 2);
    const authJson = JSON.parse(sockets[0].sent[0].subarray(16).toString('utf8'));
    assert.deepEqual(authJson, {
      uid: 0,
      roomid: 21452505,
      protover: 2,
      platform: 'web',
      type: 2,
      buvid: 'B3_ANON',
      key: 'TOK_ANON',
    });
    assert.equal(sockets[0].sent[1].readUInt32BE(8), OP_HEARTBEAT);

    sockets[0].emitMessage(makeAuthReply(0));
    await connecting;

    assert.deepEqual(states, [
      ['connecting', '', ''],
      ['connecting', '', '晚上好测试间'],
      ['on', '', '晚上好测试间'],
    ]);

    // 推送 zlib 与 brotli 压缩消息（含坏 SEND_GIFT_V2 不影响后续多礼物消息）
    const v2Multi = encodeSendGiftV2({
      uid: 88,
      uname: '双礼观众',
      gifts: [
        encodeGiftItem({ giftId: 34102, giftName: '人气票', num: 2, coinType: 'gold', tid: 'ws-t1' }),
        encodeGiftItem({ giftId: 31164, giftName: '粉丝团灯牌', num: 1, coinType: 'gold', tid: 'ws-t1' }),
      ],
      sw: true,
    });
    sockets[0].emitMessage(
      wrapZlib(
        Buffer.concat([
          makeMsgPacket({ cmd: 'DANMU_MSG:4:0', info: [[], '1', [0, '游客甲']] }),
          makeMsgPacket({ cmd: 'SEND_GIFT_V2', data: { pb: '!!!坏数据!!!' } }),
          makeMsgPacket({ cmd: 'SEND_GIFT_V2:1', data: { pb: v2Multi.toString('base64') } }),
          makeMsgPacket({ cmd: 'COMBO_SEND', data: { gift_id: 1, combo_num: 9 } }),
        ]),
      ),
    );
    sockets[0].emitMessage(
      wrapBrotli(
        makeMsgPacket({
          cmd: 'GUARD_BUY',
          data: { uid: 77, username: '新舰长', guard_level: 3, num: 1 },
        }),
      ),
    );

    assert.deepEqual(received, [
      { kind: 'chat', uid: '游客甲', name: '游客甲', text: '1', sim: false },
      { kind: 'gift', uid: '88', name: '双礼观众', tid: 'ws-t1', gift: '34102', giftName: '人气票', count: 2, box: '', sim: false },
      { kind: 'gift', uid: '88', name: '双礼观众', tid: 'ws-t1#2', gift: '31164', giftName: '粉丝团灯牌', count: 1, box: '', sim: false },
      { kind: 'gift', uid: '77', name: '新舰长', tid: '', gift: 'guard-3', giftName: '舰长', count: 1, box: '', sim: false },
    ]);

    room.disconnect();
  });

  it('已登录连接：带 cookie 请求，有 buvid3 时不调 spi，无 buvid3 时调 spi，uid 填登录者 uid', async () => {
    // 场景 A：cookie 自带 buvid3
    const envA = makeEnv((url) => {
      if (url.includes('/Room/get_info')) return jsonResp({ code: 0, data: { room_id: 10001, title: '登录间' } });
      if (url.includes('/finger/spi')) throw new Error('should not call spi when buvid3 exists');
      if (url.includes('/web-interface/nav')) {
        return jsonResp({
          code: 0,
          data: { isLogin: true, mid: 888999, uname: '测试号', wbi_img: { img_url: WBI_IMG_1, sub_url: WBI_SUB_1 } },
        });
      }
      if (url.includes('/getDanmuInfo')) {
        return jsonResp({ code: 0, data: { token: 'TOK_A', host_list: [{ host: 'h0.example', wss_port: 443 }] } });
      }
      throw new Error('unexpected');
    });

    const roomA = createRoomWithDeps({ state() {}, event() {} }, envA.deps);
    const pA = roomA.connect('10001', 'SESSDATA=OK_A; buvid3=COOKIE_B3');
    await flushMicrotasks();
    envA.sockets[0].emitOpen();
    envA.sockets[0].emitMessage(makeAuthReply(0));
    await pA;

    const dmA = envA.fetches.find((f) => f.url.includes('/getDanmuInfo'));
    assert(dmA?.headers.Cookie?.includes('SESSDATA=OK_A'));
    assert(dmA?.headers.Cookie?.includes('buvid3=COOKIE_B3'));
    // 登录后所有 HTTP 请求都带上 cookie
    for (const req of envA.fetches) {
      assert(req.headers.Cookie?.includes('SESSDATA=OK_A'));
    }
    const authA = JSON.parse(envA.sockets[0].sent[0].subarray(16).toString('utf8'));
    assert.equal(authA.uid, 888999);
    assert.equal(authA.buvid, 'COOKIE_B3');
    roomA.disconnect();

    // 场景 B：cookie 无 buvid3，用 spi 补全
    const envB = makeEnv((url) => {
      if (url.includes('/Room/get_info')) return jsonResp({ code: 0, data: { room_id: 10002, title: '补齐间' } });
      if (url.includes('/finger/spi')) return jsonResp({ code: 0, data: { b_3: 'SPI_B3', b_4: 'SPI_B4' } });
      if (url.includes('/web-interface/nav')) {
        return jsonResp({
          code: 0,
          data: { isLogin: true, mid: 123456, uname: '测试号2', wbi_img: { img_url: WBI_IMG_1, sub_url: WBI_SUB_1 } },
        });
      }
      if (url.includes('/getDanmuInfo')) {
        return jsonResp({ code: 0, data: { token: 'TOK_B', host_list: [{ host: 'h0.example', wss_port: 443 }] } });
      }
      throw new Error('unexpected');
    });

    const roomB = createRoomWithDeps({ state() {}, event() {} }, envB.deps);
    const pB = roomB.connect('10002', 'SESSDATA=OK_B');
    await flushMicrotasks();
    envB.sockets[0].emitOpen();
    envB.sockets[0].emitMessage(makeAuthReply(0));
    await pB;

    const dmB = envB.fetches.find((f) => f.url.includes('/getDanmuInfo'));
    assert(dmB?.headers.Cookie?.includes('SESSDATA=OK_B'));
    assert(dmB?.headers.Cookie?.includes('buvid3=SPI_B3'));
    const authB = JSON.parse(envB.sockets[0].sent[0].subarray(16).toString('utf8'));
    assert.equal(authB.uid, 123456);
    assert.equal(authB.buvid, 'SPI_B3');
    roomB.disconnect();
  });

  it('WBI 签名密钥过期出错时自动重新取 nav 密钥并重试成功', async () => {
    let navCalls = 0;
    let dmCalls = 0;
    const { deps, sockets } = makeEnv((url) => {
      if (url.includes('/Room/get_info')) return jsonResp({ code: 0, data: { room_id: 20001, title: '密钥间' } });
      if (url.includes('/finger/spi')) return jsonResp({ code: 0, data: { b_3: 'B3', b_4: 'B4' } });
      if (url.includes('/web-interface/nav')) {
        navCalls++;
        const img = navCalls === 1 ? WBI_IMG_1 : WBI_IMG_2;
        const sub = navCalls === 1 ? WBI_SUB_1 : WBI_SUB_2;
        return jsonResp({ code: -101, data: { isLogin: false, wbi_img: { img_url: img, sub_url: sub } } });
      }
      if (url.includes('/getDanmuInfo')) {
        dmCalls++;
        if (dmCalls === 1) {
          return jsonResp({ code: -352, message: 'risk control' });
        }
        return jsonResp({ code: 0, data: { token: 'TOK_FRESH', host_list: [{ host: 'h0.example', wss_port: 443 }] } });
      }
      throw new Error('unexpected');
    });

    const room = createRoomWithDeps({ state() {}, event() {} }, deps);
    const p = room.connect('20001', '');
    await flushMicrotasks();
    sockets[0].emitOpen();
    sockets[0].emitMessage(makeAuthReply(0));
    await p;

    assert.equal(navCalls, 2);
    assert.equal(dmCalls, 2);
    const auth = JSON.parse(sockets[0].sent[0].subarray(16).toString('utf8'));
    assert.equal(auth.key, 'TOK_FRESH');
    room.disconnect();
  });

  it('无此房间与登录过期报错且不泄露 cookie，也不会触发重连', async () => {
    const secretCookie = 'SESSDATA=LEAK_CHECK_SECRET; buvid3=B3';

    // 房间不存在
    const env1 = makeEnv(() => jsonResp({ code: 1, message: 'not found' }));
    const states1: Array<[string, string, string]> = [];
    const room1 = createRoomWithDeps({ state: (s, m, t) => states1.push([s, m, t]), event() {} }, env1.deps);
    await assert.rejects(() => room1.connect('999999', secretCookie), { message: '没有这个直播间' });
    assert.deepEqual(states1.at(-1), ['error', '没有这个直播间', '']);
    assert.equal(env1.clock.pendingCount(), 0);

    // 登录过期
    const env2 = makeEnv((url) => {
      if (url.includes('/Room/get_info')) return jsonResp({ code: 0, data: { room_id: 30001, title: '过期测试间' } });
      if (url.includes('/web-interface/nav')) return jsonResp({ code: -101, data: { isLogin: false } });
      throw new Error('unexpected');
    });
    const states2: Array<[string, string, string]> = [];
    const room2 = createRoomWithDeps({ state: (s, m, t) => states2.push([s, m, t]), event() {} }, env2.deps);
    await assert.rejects(
      () => room2.connect('30001', secretCookie),
      (err: unknown) => {
        assert(err instanceof Error);
        assert.equal(err.message, '登录过期了，请重新扫码');
        assert(!err.message.includes('LEAK_CHECK_SECRET'));
        return true;
      },
    );
    assert.deepEqual(states2.at(-1), ['error', '登录过期了，请重新扫码', '过期测试间']);
    for (const [, msg, title] of states2) {
      assert(!msg.includes('LEAK_CHECK_SECRET'));
      assert(!title.includes('LEAK_CHECK_SECRET'));
    }
    assert.equal(env2.clock.pendingCount(), 0);
  });

  it('每 30 秒发心跳，收到任意包续命，60 秒无包当断线', async () => {
    let tokNum = 0;
    const { clock, deps, sockets } = makeEnv((url) => {
      if (url.includes('/Room/get_info')) return jsonResp({ code: 0, data: { room_id: 40001, title: '心跳间' } });
      if (url.includes('/finger/spi')) return jsonResp({ code: 0, data: { b_3: 'B3', b_4: 'B4' } });
      if (url.includes('/web-interface/nav')) {
        return jsonResp({ code: -101, data: { isLogin: false, wbi_img: { img_url: WBI_IMG_1, sub_url: WBI_SUB_1 } } });
      }
      if (url.includes('/getDanmuInfo')) {
        tokNum++;
        return jsonResp({
          code: 0,
          data: {
            token: `TOK_${tokNum}`,
            host_list: [
              { host: 'h0.example', wss_port: 443 },
              { host: 'h1.example', wss_port: 443 },
            ],
          },
        });
      }
      throw new Error('unexpected');
    });

    const states: Array<[string, string, string]> = [];
    const room = createRoomWithDeps({ state: (s, m, t) => states.push([s, m, t]), event() {} }, deps);
    const p = room.connect('40001', '');
    await flushMicrotasks();
    sockets[0].emitOpen();
    sockets[0].emitMessage(makeAuthReply(0));
    await p;

    // 初始已发认证包 + 首个心跳包
    assert.equal(sockets[0].sent.length, 2);

    // 30 秒发出定时心跳
    await clock.advance(30_000);
    assert.equal(sockets[0].sent.length, 3);
    assert.equal(sockets[0].sent[2].readUInt32BE(8), OP_HEARTBEAT);

    // 第 40 秒收到心跳回包，续命 60 秒（到期点移到 100 秒）
    await clock.advance(10_000);
    sockets[0].emitMessage(makeHeartbeatReply(500));

    // 再过 50 秒（总计 90 秒）依然在线，且在第 60 秒和 90 秒各发了一次心跳
    await clock.advance(50_000);
    assert.equal(sockets[0].closed, false);
    assert.equal(sockets[0].sent.length, 5);
    assert.equal(states.at(-1)?.[0], 'on');

    // 再过 10 秒（距上次收包满 60 秒）判定断线，关闭旧连接并进入重试
    await clock.advance(10_000);
    assert.equal(sockets[0].closed, true);
    assert.deepEqual(states.at(-1), ['retry', '连不上，正在重试', '心跳间']);

    // 1 秒后重连到下一个 host，并用新 token
    await clock.advance(1_000);
    assert.equal(sockets.length, 2);
    assert.equal(sockets[1].url, 'wss://h1.example:443/sub');
    sockets[1].emitOpen();
    const auth2 = JSON.parse(sockets[1].sent[0].subarray(16).toString('utf8'));
    assert.equal(auth2.key, 'TOK_2');

    room.disconnect();
  });

  it('断线重连遵循 1/2/4/8/15/15 秒退避、轮换 host、重取 token，连上后重置退避', async () => {
    let tokNum = 0;
    const { clock, deps, sockets } = makeEnv((url) => {
      if (url.includes('/Room/get_info')) return jsonResp({ code: 0, data: { room_id: 50001, title: '重连间' } });
      if (url.includes('/finger/spi')) return jsonResp({ code: 0, data: { b_3: 'B3', b_4: 'B4' } });
      if (url.includes('/web-interface/nav')) {
        return jsonResp({ code: -101, data: { isLogin: false, wbi_img: { img_url: WBI_IMG_1, sub_url: WBI_SUB_1 } } });
      }
      if (url.includes('/getDanmuInfo')) {
        tokNum++;
        return jsonResp({
          code: 0,
          data: {
            token: `TOK_${tokNum}`,
            host_list: [
              { host: 'h0.example', wss_port: 443 },
              { host: 'h1.example', wss_port: 2245 },
              { host: 'h2.example', wss_port: 443 },
            ],
          },
        });
      }
      throw new Error('unexpected');
    });

    const states: Array<[string, string, string]> = [];
    const room = createRoomWithDeps({ state: (s, m, t) => states.push([s, m, t]), event() {} }, deps);
    const p = room.connect('50001', '');
    await flushMicrotasks();

    assert.equal(sockets[0].url, 'wss://h0.example:443/sub');
    sockets[0].emitOpen();
    sockets[0].emitMessage(makeAuthReply(0));
    await p;

    // 触发断线（同时触发 error 和 close，验证不会重复累加退避次数）
    sockets[0].emitError();
    sockets[0].emitClose();
    assert.deepEqual(states.at(-1), ['retry', '连不上，正在重试', '重连间']);

    const expectedDelays = [1_000, 2_000, 4_000, 8_000, 15_000, 15_000];
    const expectedUrls = [
      'wss://h1.example:2245/sub',
      'wss://h2.example:443/sub',
      'wss://h0.example:443/sub',
      'wss://h1.example:2245/sub',
      'wss://h2.example:443/sub',
      'wss://h0.example:443/sub',
    ];

    for (let i = 0; i < expectedDelays.length; i++) {
      const prevCount = sockets.length;
      const delay = expectedDelays[i];
      // 差 1ms 时还不应该重连
      await clock.advance(delay - 1);
      assert.equal(sockets.length, prevCount, `第 ${i + 1} 次重连不应提前触发`);

      await clock.advance(1);
      assert.equal(sockets.length, prevCount + 1, `第 ${i + 1} 次重连应在 ${delay}ms 触发`);

      const ws = sockets[sockets.length - 1];
      assert.equal(ws.url, expectedUrls[i]);
      ws.emitOpen();
      const auth = JSON.parse(ws.sent[0].subarray(16).toString('utf8'));
      assert.equal(auth.key, `TOK_${i + 2}`);

      if (i < expectedDelays.length - 1) {
        // 模拟本次重连失败
        ws.emitClose();
      } else {
        // 最后一次成功连上
        ws.emitMessage(makeAuthReply(0));
      }
    }

    assert.deepEqual(states.at(-1), ['on', '', '重连间']);

    // 连上后再断一次，退避时间应重新从 1 秒开始
    const countBefore = sockets.length;
    sockets[sockets.length - 1].emitClose();
    await clock.advance(999);
    assert.equal(sockets.length, countBefore);
    await clock.advance(1);
    assert.equal(sockets.length, countBefore + 1);

    room.disconnect();
  });

  it('主动 disconnect 后不再重连，旧连接回调不能影响新连接', async () => {
    const { clock, deps, sockets, fetches } = makeEnv((url) => {
      if (url.includes('room_id=60001')) return jsonResp({ code: 0, data: { room_id: 60001, title: '旧房间' } });
      if (url.includes('room_id=60002')) return jsonResp({ code: 0, data: { room_id: 60002, title: '新房间' } });
      if (url.includes('/finger/spi')) return jsonResp({ code: 0, data: { b_3: 'B3', b_4: 'B4' } });
      if (url.includes('/web-interface/nav')) {
        return jsonResp({ code: -101, data: { isLogin: false, wbi_img: { img_url: WBI_IMG_1, sub_url: WBI_SUB_1 } } });
      }
      if (url.includes('/getDanmuInfo')) {
        return jsonResp({ code: 0, data: { token: 'TOK', host_list: [{ host: 'h0.example', wss_port: 443 }] } });
      }
      throw new Error('unexpected');
    });

    const states: Array<[string, string, string]> = [];
    const events: LiveEvent[] = [];
    const room = createRoomWithDeps(
      { state: (s, m, t) => states.push([s, m, t]), event: (e) => events.push(e) },
      deps,
    );

    const p1 = room.connect('60001', '');
    await flushMicrotasks();
    const oldWs = sockets[0];
    oldWs.emitOpen();
    oldWs.emitMessage(makeAuthReply(0));
    await p1;

    // 断线进入等待重连，再主动 disconnect
    oldWs.emitClose();
    assert.equal(states.at(-1)?.[0], 'retry');

    room.disconnect();
    assert.deepEqual(states.at(-1), ['off', '', '']);

    const fetchCountAfterDisconnect = fetches.length;
    const wsCountAfterDisconnect = sockets.length;
    await clock.advance(120_000);
    assert.equal(fetches.length, fetchCountAfterDisconnect);
    assert.equal(sockets.length, wsCountAfterDisconnect);

    // 重新连接新房间
    const p2 = room.connect('60002', '');
    await flushMicrotasks();
    const newWs = sockets[sockets.length - 1];
    newWs.emitOpen();
    newWs.emitMessage(makeAuthReply(0));
    await p2;
    assert.deepEqual(states.at(-1), ['on', '', '新房间']);

    // 旧 WebSocket 延迟触发消息、错误和关闭，均不应影响新连接
    oldWs.emitMessage(makeMsgPacket({ cmd: 'DANMU_MSG', info: [[], '1', [1, '旧观众']] }));
    oldWs.emitError();
    oldWs.emitClose();

    assert.equal(events.length, 0);
    assert.deepEqual(states.at(-1), ['on', '', '新房间']);
    assert.equal(newWs.closed, false);

    // 新连接正常收包
    newWs.emitMessage(makeMsgPacket({ cmd: 'DANMU_MSG', info: [[], '2', [2, '新观众']] }));
    assert.deepEqual(events, [{ kind: 'chat', uid: '2', name: '新观众', text: '2', sim: false }]);

    room.disconnect();
  });

  it('重连期间若登录过期则立即停止重试并报错', async () => {
    let navCount = 0;
    let dmCount = 0;
    const { clock, deps, sockets } = makeEnv((url) => {
      if (url.includes('/Room/get_info')) return jsonResp({ code: 0, data: { room_id: 70001, title: '重连过期间' } });
      if (url.includes('/web-interface/nav')) {
        navCount++;
        if (navCount === 1) {
          return jsonResp({
            code: 0,
            data: { isLogin: true, mid: 100, uname: '测试', wbi_img: { img_url: WBI_IMG_1, sub_url: WBI_SUB_1 } },
          });
        }
        return jsonResp({ code: -101, data: { isLogin: false } });
      }
      if (url.includes('/getDanmuInfo')) {
        dmCount++;
        if (dmCount === 1) {
          return jsonResp({ code: 0, data: { token: 'TOK_1', host_list: [{ host: 'h0.example', wss_port: 443 }] } });
        }
        return jsonResp({ code: -101, message: 'not logged in' });
      }
      throw new Error('unexpected');
    });

    const states: Array<[string, string, string]> = [];
    const room = createRoomWithDeps({ state: (s, m, t) => states.push([s, m, t]), event() {} }, deps);
    const p = room.connect('70001', 'SESSDATA=TEMP; buvid3=B3');
    await flushMicrotasks();
    sockets[0].emitOpen();
    sockets[0].emitMessage(makeAuthReply(0));
    await p;

    sockets[0].emitClose();
    await clock.advance(1_000);

    assert.deepEqual(states.at(-1), ['error', '登录过期了，请重新扫码', '重连过期间']);
    assert.equal(clock.pendingCount(), 0);
  });

  it('认证失败（op 8 非 0）与认证超时会触发重连并拉新 token', async () => {
    let tok = 0;
    const { clock, deps, sockets } = makeEnv((url) => {
      if (url.includes('/Room/get_info')) return jsonResp({ code: 0, data: { room_id: 80001, title: '认证间' } });
      if (url.includes('/finger/spi')) return jsonResp({ code: 0, data: { b_3: 'B3', b_4: 'B4' } });
      if (url.includes('/web-interface/nav')) {
        return jsonResp({ code: -101, data: { isLogin: false, wbi_img: { img_url: WBI_IMG_1, sub_url: WBI_SUB_1 } } });
      }
      if (url.includes('/getDanmuInfo')) {
        tok++;
        return jsonResp({
          code: 0,
          data: {
            token: `TOK_${tok}`,
            host_list: [
              { host: 'h0.example', wss_port: 443 },
              { host: 'h1.example', wss_port: 443 },
            ],
          },
        });
      }
      throw new Error('unexpected');
    });

    const states: Array<[string, string, string]> = [];
    const room = createRoomWithDeps({ state: (s, m, t) => states.push([s, m, t]), event() {} }, deps);
    const p = room.connect('80001', '');
    await flushMicrotasks();

    // 首次 op 8 返回错误码：转入重连，connect 也不应永久挂起
    sockets[0].emitOpen();
    sockets[0].emitMessage(makeAuthReply(-101));
    await p;
    assert.deepEqual(states.at(-1), ['retry', '连不上，正在重试', '认证间']);

    // 1 秒后重连到 h1，模拟长时间不回认证包触发 15 秒认证超时
    await clock.advance(1_000);
    assert.equal(sockets.length, 2);
    assert.equal(sockets[1].url, 'wss://h1.example:443/sub');
    sockets[1].emitOpen();

    await clock.advance(15_000);
    assert.equal(sockets[1].closed, true);

    // 退避 2 秒后再次重连并成功
    await clock.advance(2_000);
    assert.equal(sockets.length, 3);
    sockets[2].emitOpen();
    sockets[2].emitMessage(makeAuthReply(0));
    assert.deepEqual(states.at(-1), ['on', '', '认证间']);

    room.disconnect();
  });

  it('连接中途切换房间或主动 disconnect，旧请求回来后不产生任何副作用', async () => {
    const oldInfo = { resolve: (_r: HttpResponse) => {} };
    const { deps, sockets } = makeEnv((url) => {
      if (url.includes('room_id=90001')) {
        return new Promise<HttpResponse>((resolve) => {
          oldInfo.resolve = resolve;
        });
      }
      if (url.includes('room_id=90002')) return jsonResp({ code: 0, data: { room_id: 90002, title: '目标间' } });
      if (url.includes('/finger/spi')) return jsonResp({ code: 0, data: { b_3: 'B3', b_4: 'B4' } });
      if (url.includes('/web-interface/nav')) {
        return jsonResp({ code: -101, data: { isLogin: false, wbi_img: { img_url: WBI_IMG_1, sub_url: WBI_SUB_1 } } });
      }
      if (url.includes('/getDanmuInfo')) {
        return jsonResp({ code: 0, data: { token: 'TOK_NEW', host_list: [{ host: 'h0.example', wss_port: 443 }] } });
      }
      throw new Error('unexpected');
    });

    const states: Array<[string, string, string]> = [];
    const room = createRoomWithDeps({ state: (s, m, t) => states.push([s, m, t]), event() {} }, deps);

    const pOld = room.connect('90001', '');
    await flushMicrotasks();

    // 旧请求还没回来，立刻切换去连 90002
    const pNew = room.connect('90002', '');
    await pOld;
    await flushMicrotasks();

    // 此时旧请求才返回，应完全被忽略
    oldInfo.resolve(jsonResp({ code: 0, data: { room_id: 90001, title: '过期旧间' } }));
    await flushMicrotasks();

    assert.equal(sockets.length, 1);
    sockets[0].emitOpen();
    sockets[0].emitMessage(makeAuthReply(0));
    await pNew;

    assert.deepEqual(states.at(-1), ['on', '', '目标间']);
    room.disconnect();
    assert.deepEqual(states.at(-1), ['off', '', '']);
  });

  it('请求超时能按注入时钟中止并报简体中文错误', async () => {
    const { clock, deps } = makeEnv(() => new Promise<HttpResponse>(() => {}));
    const states: Array<[string, string, string]> = [];
    const room = createRoomWithDeps({ state: (s, m, t) => states.push([s, m, t]), event() {} }, deps);

    const p = room.connect('12345', 'SESSDATA=NEVER_LEAK');
    await flushMicrotasks();
    const advanceP = clock.advance(10_000);
    await assert.rejects(
      () => p,
      (err: unknown) => {
        assert(err instanceof Error);
        assert.equal(err.message, '连不上直播间，请检查网络');
        assert(!err.message.includes('NEVER_LEAK'));
        return true;
      },
    );
    await advanceP;
    assert.deepEqual(states.at(-1), ['error', '连不上直播间，请检查网络', '']);
  });

  it('重连拉取 token 暂时网络失败时继续按退避重试直至恢复', async () => {
    let dmCalls = 0;
    const { clock, deps, sockets } = makeEnv((url) => {
      if (url.includes('/Room/get_info')) return jsonResp({ code: 0, data: { room_id: 95001, title: '波动间' } });
      if (url.includes('/finger/spi')) return jsonResp({ code: 0, data: { b_3: 'B3', b_4: 'B4' } });
      if (url.includes('/web-interface/nav')) {
        return jsonResp({ code: -101, data: { isLogin: false, wbi_img: { img_url: WBI_IMG_1, sub_url: WBI_SUB_1 } } });
      }
      if (url.includes('/getDanmuInfo')) {
        dmCalls++;
        if (dmCalls === 2) {
          throw new Error('temporary network down');
        }
        return jsonResp({
          code: 0,
          data: {
            token: `TOK_${dmCalls}`,
            host_list: [
              { host: 'h0.example', wss_port: 443 },
              { host: 'h1.example', wss_port: 443 },
              { host: 'h2.example', wss_port: 443 },
            ],
          },
        });
      }
      throw new Error('unexpected');
    });

    const states: Array<[string, string, string]> = [];
    const room = createRoomWithDeps({ state: (s, m, t) => states.push([s, m, t]), event() {} }, deps);
    const p = room.connect('95001', '');
    await flushMicrotasks();
    sockets[0].emitOpen();
    sockets[0].emitMessage(makeAuthReply(0));
    await p;

    // 断线 -> 1 秒后拉 token 网络报错 -> 继续退避 2 秒 -> 拉到 TOK_3 并连上
    sockets[0].emitClose();
    await clock.advance(1_000);
    assert.equal(dmCalls, 2);
    assert.equal(sockets.length, 1);
    assert.deepEqual(states.at(-1), ['retry', '连不上，正在重试', '波动间']);

    await clock.advance(1_999);
    assert.equal(sockets.length, 1);
    await clock.advance(1);
    assert.equal(dmCalls, 3);
    assert.equal(sockets.length, 2);
    assert.equal(sockets[1].url, 'wss://h2.example:443/sub');

    sockets[1].emitOpen();
    sockets[1].emitMessage(makeAuthReply(0));
    assert.deepEqual(states.at(-1), ['on', '', '波动间']);
    room.disconnect();
  });

  it('根据 live_status 透传开播状态，缺失或非数字时不猜测（undefined）', async () => {
    const cases: Array<{ name: string; liveStatus: unknown; expectLive: boolean | undefined }> = [
      { name: '正在播', liveStatus: 1, expectLive: true },
      { name: '未开播', liveStatus: 0, expectLive: false },
      { name: '轮播中', liveStatus: 2, expectLive: false },
      { name: '缺失字段', liveStatus: undefined, expectLive: undefined },
      { name: '非数字', liveStatus: '1', expectLive: undefined },
    ];

    for (const c of cases) {
      const { deps, sockets } = makeEnv((url) => {
        if (url.includes('/Room/get_info')) {
          const data: Record<string, unknown> = { room_id: 96001, title: c.name };
          if (c.liveStatus !== undefined) data.live_status = c.liveStatus;
          return jsonResp({ code: 0, data });
        }
        if (url.includes('/finger/spi')) return jsonResp({ code: 0, data: { b_3: 'B3', b_4: 'B4' } });
        if (url.includes('/web-interface/nav')) {
          return jsonResp({ code: -101, data: { isLogin: false, wbi_img: { img_url: WBI_IMG_1, sub_url: WBI_SUB_1 } } });
        }
        if (url.includes('/getDanmuInfo')) {
          return jsonResp({ code: 0, data: { token: 'TOK_LIVE', host_list: [{ host: 'h0.example', wss_port: 443 }] } });
        }
        throw new Error('unexpected');
      });

      const states: Array<[string, string, string, boolean | undefined]> = [];
      const room = createRoomWithDeps(
        { state: (s, m, t, live) => states.push([s, m, t, live]), event() {} },
        deps,
      );
      const p = room.connect('96001', '');
      await flushMicrotasks();
      sockets[0].emitOpen();
      sockets[0].emitMessage(makeAuthReply(0));
      await p;

      assert.deepEqual(states.at(-1), ['on', '', c.name, c.expectLive]);
      room.disconnect();
      assert.deepEqual(states.at(-1), ['off', '', '', undefined]);
    }
  });

  it('开播、下播消息更新状态且不断线，重复的不再推送；重连后再查一次，查不到沿用旧值', async () => {
    let liveStatus: number | 'fail' = 0;
    const { deps, sockets, clock } = makeEnv((url) => {
      if (url.includes('/Room/get_info')) {
        if (liveStatus === 'fail') throw new Error('net');
        return jsonResp({ code: 0, data: { room_id: 97001, title: '等开播', live_status: liveStatus } });
      }
      if (url.includes('/finger/spi')) return jsonResp({ code: 0, data: { b_3: 'B3', b_4: 'B4' } });
      if (url.includes('/web-interface/nav')) {
        return jsonResp({ code: -101, data: { isLogin: false, wbi_img: { img_url: WBI_IMG_1, sub_url: WBI_SUB_1 } } });
      }
      if (url.includes('/getDanmuInfo')) {
        return jsonResp({ code: 0, data: { token: 'T', host_list: [{ host: 'h0.example', wss_port: 443 }] } });
      }
      throw new Error('unexpected');
    });
    const states: Array<[string, boolean | undefined]> = [];
    const room = createRoomWithDeps({ state: (s, _m, _t, live) => states.push([s, live]), event() {} }, deps);
    const p = room.connect('97001', '');
    await flushMicrotasks();
    sockets[0].emitOpen();
    sockets[0].emitMessage(makeAuthReply(0));
    await p;
    assert.deepEqual(states.at(-1), ['on', false]);

    const n = states.length;
    sockets[0].emitMessage(makeMsgPacket({ cmd: 'LIVE' }));
    sockets[0].emitMessage(makeMsgPacket({ cmd: 'LIVE:1' }));
    assert.deepEqual(states.slice(n), [['on', true]]);
    sockets[0].emitMessage(makeMsgPacket({ cmd: 'PREPARING' }));
    assert.deepEqual(states.slice(n), [['on', true], ['on', false]]);
    assert.equal(sockets.length, 1);

    // 断线期间开播了：重连后查到
    liveStatus = 1;
    sockets[0].emitClose();
    await clock.advance(1000);
    await flushMicrotasks();
    sockets[1].emitOpen();
    sockets[1].emitMessage(makeAuthReply(0));
    await flushMicrotasks();
    assert.deepEqual(states.at(-1), ['on', true]);

    // 再断一次，查询失败：沿用“开播中”，也不影响重连
    liveStatus = 'fail';
    sockets[1].emitClose();
    await clock.advance(1000);
    await flushMicrotasks();
    sockets[2].emitOpen();
    sockets[2].emitMessage(makeAuthReply(0));
    await flushMicrotasks();
    assert.deepEqual(states.at(-1), ['on', true]);
    room.disconnect();
  });
});

// ───────── 6. 对外导出签名检查 ─────────

describe('index.ts 公开导出签名', () => {
  it('统一导出 createRoom、getRoomGifts、getUser 且参数个数与 api.ts 一致', () => {
    assert.equal(typeof biliPublic.createRoom, 'function');
    assert.equal(typeof biliPublic.getRoomGifts, 'function');
    assert.equal(typeof biliPublic.getUser, 'function');
    assert.equal(biliPublic.createRoom.length, 1);
    assert.equal(biliPublic.getRoomGifts.length, 1);
    assert.equal(biliPublic.getUser.length, 1);
    assert.deepEqual(Object.keys(biliPublic).sort(), ['createRoom', 'getRoomGifts', 'getUser']);
  });
});
