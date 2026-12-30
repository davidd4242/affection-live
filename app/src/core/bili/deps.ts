import WebSocket from 'ws';
import type { RawData } from 'ws';
import type { Clock } from '../api.ts';

export const USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';

export const HTTP_TIMEOUT_MS = 10_000;

export type HttpResponse = {
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
};

export type HttpFetch = (
  url: string,
  init: { headers: Record<string, string>; signal?: AbortSignal },
) => Promise<HttpResponse>;

export interface WsSocket {
  send(data: Buffer): void;
  close(): void;
  onOpen(fn: () => void): void;
  onMessage(fn: (data: Buffer) => void): void;
  onError(fn: (err: Error) => void): void;
  onClose(fn: (code: number) => void): void;
}

export type WsFactory = (url: string) => WsSocket;

export type BiliDeps = {
  fetch: HttpFetch;
  createWs: WsFactory;
  clock: Clock;
};

export const realClock: Clock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (id) => clearTimeout(id as ReturnType<typeof setTimeout>),
};

export const realFetch: HttpFetch = (url, init) => fetch(url, init);

function rawToBuffer(raw: RawData): Buffer {
  if (Buffer.isBuffer(raw)) return raw;
  if (Array.isArray(raw)) return Buffer.concat(raw);
  return Buffer.from(raw);
}

export const realCreateWs: WsFactory = (url) => {
  const ws = new WebSocket(url, {
    headers: {
      'User-Agent': USER_AGENT,
      Origin: 'https://live.bilibili.com',
    },
  });
  let errHandler: ((err: Error) => void) | null = null;
  // 始终挂一个 error 监听，避免在握手未完成时主动关闭抛出未捕获异常
  ws.on('error', (err) => errHandler?.(err));

  return {
    send(data) {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(data, () => {});
      }
    },
    close() {
      if (ws.readyState === WebSocket.CONNECTING) {
        ws.terminate();
      } else if (ws.readyState === WebSocket.OPEN) {
        ws.close();
      }
    },
    onOpen(fn) {
      ws.on('open', fn);
    },
    onMessage(fn) {
      ws.on('message', (data) => fn(rawToBuffer(data)));
    },
    onError(fn) {
      errHandler = fn;
    },
    onClose(fn) {
      ws.on('close', (code) => fn(code));
    },
  };
};

export const defaultDeps: BiliDeps = {
  fetch: realFetch,
  createWs: realCreateWs,
  clock: realClock,
};
