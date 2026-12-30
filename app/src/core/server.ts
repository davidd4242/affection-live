import { timingSafeEqual } from 'node:crypto';
import { readFile, realpath, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Duplex } from 'node:stream';
import { extname, join, resolve, sep } from 'node:path';
import { WebSocket, WebSocketServer } from 'ws';
import type { RawData } from 'ws';
import type {
  AppInfo,
  ConsolePush,
  Links,
  Log,
  OverlayPush,
  OverlayState,
  Project,
  ProjectInfo,
  Reply,
  Run,
} from '../shared/types.ts';

const MAX_WS_BYTES = 8 * 1024 * 1024;
const DEFAULT_PING_MS = 20_000;

const MIME_MAP: Record<string, string> = {
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
};

export type InitialSnapshot = {
  app: AppInfo;
  list: ProjectInfo[];
  project: Project;
  run: Run;
  links: Links;
  log: Log[];
  overlay: OverlayState;
};

export type LocalServerOptions = {
  port: number;
  webDir: string;
  token: string;
  pingMs?: number;
  getSnapshot(): InitialSnapshot;
  getOverlay(): OverlayState;
  onCommand(
    cmd: string,
    args: Record<string, unknown>,
    clientId: string,
  ): Promise<unknown> | unknown;
  onObsChange(count: number): void;
};

export interface LocalServer {
  readonly port: number;
  broadcastConsole(msg: ConsolePush): void;
  broadcastOverlay(msg: OverlayPush): void;
  close(): Promise<void>;
}

type ParsedUrl =
  | { ok: true; pathname: string; searchParams: URLSearchParams }
  | { ok: false; status: 400 | 403 };

type ConsoleConn = {
  id: string;
  ws: WebSocket;
  alive: boolean;
};

type OverlayConn = {
  ws: WebSocket;
  preview: boolean;
  alive: boolean;
};

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const rawToString = (raw: RawData): string => {
  if (typeof raw === 'string') return raw;
  if (Buffer.isBuffer(raw)) return raw.toString('utf8');
  if (Array.isArray(raw)) return Buffer.concat(raw).toString('utf8');
  return Buffer.from(raw).toString('utf8');
};

const isAllowedHost = (host: string | undefined, port: number): boolean => {
  if (!host) return false;
  const h = host.toLowerCase();
  return h === `127.0.0.1:${port}` || h === `localhost:${port}`;
};

const isAllowedOrigin = (origin: string | undefined, port: number): boolean => {
  if (origin === undefined) return true;
  const o = origin.toLowerCase();
  return o === `http://127.0.0.1:${port}` || o === `http://localhost:${port}`;
};

const tokenMatches = (actual: string, expected: string): boolean => {
  const a = Buffer.from(actual, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
};

// 在 URL 规范化前逐段校验，防止 /assets/../console 这类路径被自动消解
const parseRequestUrl = (rawUrl: string | undefined): ParsedUrl => {
  if (!rawUrl || !rawUrl.startsWith('/')) return { ok: false, status: 400 };
  const qIdx = rawUrl.indexOf('?');
  const rawPath = qIdx === -1 ? rawUrl : rawUrl.slice(0, qIdx);
  const rawQuery = qIdx === -1 ? '' : rawUrl.slice(qIdx + 1);
  if (rawPath.includes('\\') || rawPath.includes('\0')) {
    return { ok: false, status: 403 };
  }

  const parts = rawPath.split('/');
  const decoded: string[] = [];
  for (let i = 1; i < parts.length; i += 1) {
    let seg: string;
    try {
      seg = decodeURIComponent(parts[i]);
    } catch {
      return { ok: false, status: 400 };
    }
    if (
      seg === '.' ||
      seg === '..' ||
      seg.includes('/') ||
      seg.includes('\\') ||
      seg.includes('\0')
    ) {
      return { ok: false, status: 403 };
    }
    decoded.push(seg);
  }

  return {
    ok: true,
    pathname: '/' + decoded.join('/'),
    searchParams: new URLSearchParams(rawQuery),
  };
};

const buildCsp = (port: number): string =>
  [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https:",
    "font-src 'self' data:",
    `connect-src 'self' ws://127.0.0.1:${port} ws://localhost:${port}`,
    "object-src 'none'",
    "base-uri 'none'",
    "frame-ancestors 'none'",
  ].join('; ');

const sendText = (
  res: ServerResponse,
  status: number,
  text: string,
  headOnly: boolean,
): void => {
  const body = Buffer.from(text, 'utf8');
  res.writeHead(status, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Length': body.length,
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(headOnly ? undefined : body);
};

const rejectUpgrade = (socket: Duplex, status: number, label: string): void => {
  if (!socket.destroyed) {
    socket.end(`HTTP/1.1 ${status} ${label}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  }
};

const sendJson = (ws: WebSocket, payload: ConsolePush | OverlayPush | Reply): void => {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload), () => {});
  }
};

export async function startLocalServer(options: LocalServerOptions): Promise<LocalServer> {
  const webRoot = resolve(options.webDir);
  const assetsRoot = resolve(webRoot, 'assets');
  const pingMs = options.pingMs ?? DEFAULT_PING_MS;

  const consoleConns = new Set<ConsoleConn>();
  const overlayConns = new Set<OverlayConn>();
  let clientSeq = 0;
  let obsCount = 0;
  let actualPort = options.port;
  let csp = '';
  let closed = false;

  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_WS_BYTES });
  wss.on('error', () => {});

  const updateObsCount = (delta: number): void => {
    const next = Math.max(0, obsCount + delta);
    if (next !== obsCount) {
      obsCount = next;
      options.onObsChange(obsCount);
    }
  };

  const serveHtml = async (
    res: ServerResponse,
    filename: string,
    headOnly: boolean,
  ): Promise<void> => {
    try {
      const filePath = join(webRoot, filename);
      const body = await readFile(filePath);
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Length': body.length,
        'Cache-Control': 'no-store',
        'Content-Security-Policy': csp,
        'X-Content-Type-Options': 'nosniff',
      });
      res.end(headOnly ? undefined : body);
    } catch {
      sendText(res, 404, '页面不存在', headOnly);
    }
  };

  const serveAsset = async (
    res: ServerResponse,
    pathname: string,
    headOnly: boolean,
  ): Promise<void> => {
    const rel = pathname.slice('/assets/'.length);
    if (!rel) {
      sendText(res, 404, '找不到这个文件', headOnly);
      return;
    }

    const target = resolve(assetsRoot, rel);
    if (!target.startsWith(assetsRoot + sep)) {
      sendText(res, 403, '禁止访问', headOnly);
      return;
    }

    let realRoot: string;
    let realTarget: string;
    try {
      const info = await stat(target);
      if (!info.isFile()) {
        sendText(res, 404, '找不到这个文件', headOnly);
        return;
      }
      [realRoot, realTarget] = await Promise.all([realpath(assetsRoot), realpath(target)]);
    } catch {
      sendText(res, 404, '找不到这个文件', headOnly);
      return;
    }

    if (!realTarget.startsWith(realRoot + sep)) {
      sendText(res, 403, '禁止访问', headOnly);
      return;
    }

    try {
      const body = await readFile(realTarget);
      const mime = MIME_MAP[extname(realTarget).toLowerCase()] ?? 'application/octet-stream';
      res.writeHead(200, {
        'Content-Type': mime,
        'Content-Length': body.length,
        'X-Content-Type-Options': 'nosniff',
      });
      res.end(headOnly ? undefined : body);
    } catch {
      sendText(res, 404, '找不到这个文件', headOnly);
    }
  };

  const handleHttp = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const method = req.method ?? 'GET';
    const headOnly = method === 'HEAD';

    if (!isAllowedHost(req.headers.host, actualPort)) {
      sendText(res, 403, '禁止访问', headOnly);
      return;
    }

    if (method !== 'GET' && method !== 'HEAD') {
      sendText(res, 405, '不支持这种访问方式', headOnly);
      return;
    }

    const parsed = parseRequestUrl(req.url);
    if (!parsed.ok) {
      sendText(res, parsed.status, parsed.status === 403 ? '禁止访问' : '地址不对', headOnly);
      return;
    }

    const { pathname } = parsed;
    if (pathname === '/overlay') {
      await serveHtml(res, 'overlay.html', headOnly);
      return;
    }
    if (pathname === '/console') {
      await serveHtml(res, 'console.html', headOnly);
      return;
    }
    if (pathname.startsWith('/assets/')) {
      await serveAsset(res, pathname, headOnly);
      return;
    }

    sendText(res, 404, '页面不存在', headOnly);
  };

  const attachConsoleSocket = (ws: WebSocket): void => {
    const clientId = `c${++clientSeq}`;
    const conn: ConsoleConn = { id: clientId, ws, alive: true };
    consoleConns.add(conn);

    ws.on('error', () => {});
    ws.on('pong', () => {
      conn.alive = true;
    });
    ws.on('close', () => {
      consoleConns.delete(conn);
    });

    const snap = options.getSnapshot();
    sendJson(ws, { type: 'hello', client: clientId });
    sendJson(ws, { type: 'app', app: snap.app });
    sendJson(ws, { type: 'list', list: snap.list });
    sendJson(ws, { type: 'project', project: snap.project, by: '' });
    sendJson(ws, { type: 'run', run: snap.run });
    sendJson(ws, { type: 'links', links: snap.links });
    sendJson(ws, { type: 'log', items: snap.log, reset: true });
    sendJson(ws, { type: 'overlay', overlay: snap.overlay });

    ws.on('message', (raw) => {
      let parsed: unknown;
      try {
        parsed = JSON.parse(rawToString(raw));
      } catch {
        return;
      }
      if (!isRecord(parsed)) return;
      const reqId = parsed.id;
      if (typeof reqId !== 'number' || !Number.isFinite(reqId)) return;

      if (typeof parsed.cmd !== 'string' || !isRecord(parsed.args)) {
        sendJson(ws, { re: reqId, ok: false, error: '请求格式不对' });
        return;
      }

      const cmd = parsed.cmd;
      const args = parsed.args;

      void Promise.resolve()
        .then(() => options.onCommand(cmd, args, clientId))
        .then(
          (data) => {
            sendJson(ws, { re: reqId, ok: true, data: data === undefined ? null : data });
          },
          (err: unknown) => {
            const msg = err instanceof Error && err.message ? err.message : '操作失败，请重试';
            sendJson(ws, { re: reqId, ok: false, error: msg });
          },
        );
    });
  };

  const attachOverlaySocket = (ws: WebSocket, preview: boolean): void => {
    const conn: OverlayConn = { ws, preview, alive: true };
    overlayConns.add(conn);
    if (!preview) updateObsCount(1);

    ws.on('error', () => {});
    ws.on('pong', () => {
      conn.alive = true;
    });
    // OBS 画面只收推送，忽略客户端发来的任何消息
    ws.on('message', () => {});
    ws.on('close', () => {
      if (overlayConns.delete(conn) && !conn.preview) {
        updateObsCount(-1);
      }
    });

    sendJson(ws, { type: 'overlay', overlay: options.getOverlay() });
  };

  const httpServer: Server = createServer((req, res) => {
    void handleHttp(req, res).catch(() => {
      if (!res.headersSent) {
        sendText(res, 500, '服务出错了', req.method === 'HEAD');
      } else {
        res.end();
      }
    });
  });

  httpServer.on('upgrade', (req, socket, head) => {
    socket.on('error', () => {});

    if (
      !isAllowedHost(req.headers.host, actualPort) ||
      !isAllowedOrigin(req.headers.origin, actualPort)
    ) {
      rejectUpgrade(socket, 403, 'Forbidden');
      return;
    }

    const parsed = parseRequestUrl(req.url);
    if (!parsed.ok) {
      rejectUpgrade(socket, parsed.status, parsed.status === 403 ? 'Forbidden' : 'Bad Request');
      return;
    }

    if (parsed.pathname === '/ws/console') {
      const reqToken = parsed.searchParams.get('token') ?? '';
      if (!reqToken || !tokenMatches(reqToken, options.token)) {
        rejectUpgrade(socket, 403, 'Forbidden');
        return;
      }
      wss.handleUpgrade(req, socket, head, (ws) => {
        attachConsoleSocket(ws);
      });
      return;
    }

    if (parsed.pathname === '/ws/overlay') {
      const preview = parsed.searchParams.get('preview') === '1';
      wss.handleUpgrade(req, socket, head, (ws) => {
        attachOverlaySocket(ws, preview);
      });
      return;
    }

    rejectUpgrade(socket, 404, 'Not Found');
  });

  await new Promise<void>((resolveListen, rejectListen) => {
    const onError = (err: Error) => {
      httpServer.off('listening', onListening);
      rejectListen(err);
    };
    const onListening = () => {
      httpServer.off('error', onError);
      const addr = httpServer.address() as AddressInfo | null;
      actualPort = addr ? addr.port : options.port;
      csp = buildCsp(actualPort);
      resolveListen();
    };
    httpServer.once('error', onError);
    httpServer.once('listening', onListening);
    httpServer.listen(options.port, '127.0.0.1');
  });

  const pingTimer = setInterval(() => {
    for (const conn of consoleConns) {
      if (!conn.alive) {
        conn.ws.terminate();
        continue;
      }
      conn.alive = false;
      if (conn.ws.readyState === WebSocket.OPEN) {
        conn.ws.ping();
      }
    }
    for (const conn of overlayConns) {
      if (!conn.alive) {
        conn.ws.terminate();
        continue;
      }
      conn.alive = false;
      if (conn.ws.readyState === WebSocket.OPEN) {
        conn.ws.ping();
      }
    }
  }, pingMs);

  return {
    get port(): number {
      return actualPort;
    },

    broadcastConsole(msg: ConsolePush): void {
      if (closed) return;
      const text = JSON.stringify(msg);
      for (const conn of consoleConns) {
        if (conn.ws.readyState === WebSocket.OPEN) {
          conn.ws.send(text, () => {});
        }
      }
    },

    broadcastOverlay(msg: OverlayPush): void {
      if (closed) return;
      const text = JSON.stringify(msg);
      for (const conn of overlayConns) {
        if (conn.ws.readyState === WebSocket.OPEN) {
          conn.ws.send(text, () => {});
        }
      }
    },

    async close(): Promise<void> {
      if (closed) return;
      closed = true;
      clearInterval(pingTimer);

      for (const conn of [...consoleConns]) {
        conn.ws.terminate();
      }
      consoleConns.clear();

      for (const conn of [...overlayConns]) {
        conn.ws.terminate();
      }
      overlayConns.clear();
      obsCount = 0;

      wss.close();
      httpServer.closeAllConnections?.();

      await new Promise<void>((resolveClose) => {
        httpServer.close(() => resolveClose());
      });
    },
  };
}
