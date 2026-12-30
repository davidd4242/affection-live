import { brotliDecompressSync, inflateSync } from 'node:zlib';

export const OP_HEARTBEAT = 2;
export const OP_HEARTBEAT_REPLY = 3;
export const OP_MESSAGE = 5;
export const OP_AUTH = 7;
export const OP_AUTH_REPLY = 8;

const HEADER_LEN = 16;
const MAX_NEST_DEPTH = 8;
// 限制单包解压体积，避免畸形压缩包撑爆内存
const MAX_DECOMPRESS_BYTES = 16 * 1024 * 1024;

export type AuthPayload = {
  uid: number;
  roomid: number;
  buvid: string;
  key: string;
};

export type DecodedPacket =
  | { kind: 'auth'; code: number }
  | { kind: 'heartbeat'; popularity: number }
  | { kind: 'msg'; data: Record<string, unknown> };

export function encodePacket(
  op: number,
  body: string | Buffer,
  protover = 1,
  seq = 1,
): Buffer {
  const payload = typeof body === 'string' ? Buffer.from(body, 'utf8') : body;
  const out = Buffer.allocUnsafe(HEADER_LEN + payload.length);
  out.writeUInt32BE(out.length, 0);
  out.writeUInt16BE(HEADER_LEN, 4);
  out.writeUInt16BE(protover, 6);
  out.writeUInt32BE(op, 8);
  out.writeUInt32BE(seq, 12);
  payload.copy(out, HEADER_LEN);
  return out;
}

export function encodeAuth(payload: AuthPayload): Buffer {
  return encodePacket(
    OP_AUTH,
    JSON.stringify({
      uid: payload.uid,
      roomid: payload.roomid,
      protover: 2,
      platform: 'web',
      type: 2,
      buvid: payload.buvid,
      key: payload.key,
    }),
  );
}

export function encodeHeartbeat(): Buffer {
  return encodePacket(OP_HEARTBEAT, '');
}

function parseJsonObject(buf: Buffer): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(buf.toString('utf8'));
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return null;
  } catch {
    return null;
  }
}

function decodeInto(buf: Buffer, out: DecodedPacket[], depth: number): void {
  if (depth > MAX_NEST_DEPTH) return;

  let offset = 0;
  while (offset + HEADER_LEN <= buf.length) {
    const packetLen = buf.readUInt32BE(offset);
    const headerLen = buf.readUInt16BE(offset + 4);
    const protover = buf.readUInt16BE(offset + 6);
    const op = buf.readUInt32BE(offset + 8);

    // 长度不合法或残缺时停止读取当前缓冲，避免死循环或越界
    if (packetLen < HEADER_LEN || headerLen < HEADER_LEN || headerLen > packetLen) {
      break;
    }
    if (offset + packetLen > buf.length) {
      break;
    }

    const body = buf.subarray(offset + headerLen, offset + packetLen);
    offset += packetLen;

    if (op === OP_AUTH_REPLY) {
      if (body.length === 0) {
        out.push({ kind: 'auth', code: 0 });
      } else {
        const obj = parseJsonObject(body);
        if (obj) {
          const code = typeof obj.code === 'number' ? obj.code : 0;
          out.push({ kind: 'auth', code });
        }
      }
      continue;
    }

    if (op === OP_HEARTBEAT_REPLY) {
      const popularity = body.length >= 4 ? body.readUInt32BE(0) : 0;
      out.push({ kind: 'heartbeat', popularity });
      continue;
    }

    if (op !== OP_MESSAGE) continue;

    if (protover === 2) {
      try {
        const inflated = inflateSync(body, { maxOutputLength: MAX_DECOMPRESS_BYTES });
        decodeInto(inflated, out, depth + 1);
      } catch {
        // 压缩体损坏时跳过该包，不影响后续包
      }
      continue;
    }

    if (protover === 3) {
      try {
        const decompressed = brotliDecompressSync(body, { maxOutputLength: MAX_DECOMPRESS_BYTES });
        decodeInto(decompressed, out, depth + 1);
      } catch {
        // 压缩体损坏时跳过该包，不影响后续包
      }
      continue;
    }

    if (protover === 0 || protover === 1) {
      const obj = parseJsonObject(body);
      if (obj) {
        out.push({ kind: 'msg', data: obj });
      }
    }
  }
}

export function decodePackets(buf: Buffer): DecodedPacket[] {
  const out: DecodedPacket[] = [];
  decodeInto(buf, out, 0);
  return out;
}
