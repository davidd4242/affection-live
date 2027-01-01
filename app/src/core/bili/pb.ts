/** 最小 protobuf 二进制读取器，只负责按字段编号遍历，所有异常均安全返回失败 */

export const WIRE_VARINT = 0;
export const WIRE_FIXED64 = 1;
export const WIRE_BYTES = 2;
export const WIRE_FIXED32 = 5;

const MAX_VARINT_BYTES = 10;
const SIGN_BIT_64 = 1n << 63n;
const MOD_64 = 1n << 64n;
const MAX_TAG = 0xffffffffn;
const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;

export type PbFieldHandler = (
  field: number,
  wire: number,
  value: bigint | Uint8Array,
) => boolean | void;

export function toInt64(v: bigint): bigint {
  return v >= SIGN_BIT_64 ? v - MOD_64 : v;
}

export function pbString(bytes: Uint8Array): string {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('utf8');
}

export function decodeBase64Strict(raw: string): Uint8Array | null {
  if (typeof raw !== 'string' || raw.length === 0) return null;
  if (!BASE64_RE.test(raw)) return null;
  const rem = raw.length % 4;
  if (rem === 1) return null;
  if (raw.includes('=') && rem !== 0) return null;
  try {
    const buf = Buffer.from(raw, 'base64');
    return buf.length > 0 ? buf : null;
  } catch {
    return null;
  }
}

function readVarint(
  buf: Uint8Array,
  start: number,
  end: number,
): { value: bigint; next: number } | null {
  let result = 0n;
  let shift = 0n;
  let pos = start;

  for (let i = 0; i < MAX_VARINT_BYTES; i += 1) {
    if (pos >= end) return null;
    const b = buf[pos++];
    // 第 10 字节只能承载 64 位整数的最高 1 位，不能再续字节也不能超过 1
    if (i === MAX_VARINT_BYTES - 1 && b > 1) return null;
    result |= BigInt(b & 0x7f) << shift;
    if ((b & 0x80) === 0) {
      return { value: result, next: pos };
    }
    shift += 7n;
  }
  return null;
}

export function readPbMessage(buf: Uint8Array, onField: PbFieldHandler): boolean {
  try {
    let pos = 0;
    const end = buf.length;

    while (pos < end) {
      const tagRes = readVarint(buf, pos, end);
      if (!tagRes || tagRes.value === 0n || tagRes.value > MAX_TAG) return false;
      pos = tagRes.next;

      const wire = Number(tagRes.value & 7n);
      const field = Number(tagRes.value >> 3n);
      if (field <= 0) return false;

      if (wire === WIRE_VARINT) {
        const valRes = readVarint(buf, pos, end);
        if (!valRes) return false;
        pos = valRes.next;
        if (onField(field, wire, valRes.value) === false) return false;
      } else if (wire === WIRE_FIXED64) {
        if (pos + 8 > end) return false;
        const slice = buf.subarray(pos, pos + 8);
        pos += 8;
        if (onField(field, wire, slice) === false) return false;
      } else if (wire === WIRE_BYTES) {
        const lenRes = readVarint(buf, pos, end);
        if (!lenRes) return false;
        pos = lenRes.next;
        const remaining = BigInt(end - pos);
        if (lenRes.value > remaining) return false;
        const len = Number(lenRes.value);
        const slice = buf.subarray(pos, pos + len);
        pos += len;
        if (onField(field, wire, slice) === false) return false;
      } else if (wire === WIRE_FIXED32) {
        if (pos + 4 > end) return false;
        const slice = buf.subarray(pos, pos + 4);
        pos += 4;
        if (onField(field, wire, slice) === false) return false;
      } else {
        return false;
      }
    }

    return true;
  } catch {
    return false;
  }
}
