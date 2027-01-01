export const AFF_SCALE = 1000;

/** 把数值转成“千分之一”整数，避免浮点尾数；-0 归成 0 */
export function toMilli(v: number): number {
  if (!Number.isFinite(v)) return 0;
  const m = Math.round(v * AFF_SCALE);
  return m === 0 ? 0 : m;
}

/** 从“千分之一”整数转回最多三位小数的准确数值 */
export function fromMilli(m: number): number {
  const r = Math.round(m);
  return r === 0 ? 0 : r / AFF_SCALE;
}

/** 归到最多三位小数 */
export function roundAff(v: number): number {
  return fromMilli(toMilli(v));
}

/** 限制在 [min, max] 内并归到最多三位小数 */
export function clampAffRange(v: number, min: number, max: number): number {
  const m = toMilli(v);
  const lo = toMilli(min);
  const hi = toMilli(max);
  return fromMilli(Math.max(lo, Math.min(hi, m)));
}

/** 好感度范围 [0, 100]，保留最多三位小数 */
export function clampAff(v: number): number {
  return clampAffRange(v, 0, 100);
}

/** 用千分之一整数做加减，避免 0.1 + 0.2 出现长尾数 */
export function addAff(a: number, b: number): number {
  return fromMilli(toMilli(a) + toMilli(b));
}

export function subAff(a: number, b: number): number {
  return fromMilli(toMilli(a) - toMilli(b));
}

/** 格式化为最多三位小数、去掉多余的 0 */
export function fmtAff(v: number): string {
  return String(roundAff(v));
}

/** 带正负号的好感数值（例如 +0.005、−0.25、0） */
export function signedAff(v: number): string {
  const n = roundAff(v);
  return (n > 0 ? '+' : n < 0 ? '−' : '') + Math.abs(n);
}

/** 判断礼物表里是否已有同一礼物：编号相同，或去首尾空格后名字相同且价格相同（表里那条不知道价格时只看名字） */
export function matchGiftRule<T extends {id: string; name: string; price: number}>(
  table: readonly T[],
  target: {id: string; name: string; price: number},
): T | undefined {
  const byId = table.find(x => x.id === target.id);
  if (byId) return byId;
  const name = target.name.trim();
  if (!name) return undefined;
  return table.find(x => x.name.trim() === name && (x.price === target.price || x.price === 0));
}
