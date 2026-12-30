import { createHash } from 'node:crypto';

const MIXIN_KEY_ENC_TAB = [
  46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35, 27, 43, 5, 49, 33, 9, 42, 19, 29,
  28, 14, 39, 12, 38, 41, 13,
];

function keyPartFromUrl(url: string): string {
  const clean = url.split('?')[0];
  const file = clean.slice(clean.lastIndexOf('/') + 1);
  const dot = file.indexOf('.');
  return dot === -1 ? file : file.slice(0, dot);
}

export function extractWbiKey(imgUrl: string, subUrl: string): string {
  const raw = keyPartFromUrl(imgUrl) + keyPartFromUrl(subUrl);
  if (raw.length < 59) return '';
  return MIXIN_KEY_ENC_TAB.map((i) => raw[i]).join('');
}

export function signWbi(
  params: Record<string, string | number>,
  mixinKey: string,
  nowMs: number,
): string {
  const withTime: Record<string, string | number> = {
    ...params,
    wts: Math.floor(nowMs / 1000),
  };
  const query = Object.keys(withTime)
    .sort()
    .map((k) => {
      const filtered = String(withTime[k]).replace(/[!'()*]/g, '');
      return `${encodeURIComponent(k)}=${encodeURIComponent(filtered)}`;
    })
    .join('&');
  const wRid = createHash('md5')
    .update(query + mixinKey)
    .digest('hex');
  return `${query}&w_rid=${wRid}`;
}

export function sanitizeCookie(cookie: string): string {
  return cookie.replace(/[\r\n]+/g, '').trim().replace(/;+$/, '');
}

export function readCookieField(cookie: string, key: string): string {
  for (const part of cookie.split(';')) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    if (part.slice(0, eq).trim() === key) {
      return part.slice(eq + 1).trim();
    }
  }
  return '';
}
