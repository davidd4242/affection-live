import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import WebSocket from 'ws';
import type {
  Clock,
  Core,
  Engine,
  LiveEvent,
  RoomEvents,
  Shell,
  Store,
} from '../src/core/api.ts';
import { createDevShell } from '../src/core/dev.ts';
import { createEngine } from '../src/core/engine.ts';
import { createCore } from '../src/core/index.ts';
import type { CoreDeps } from '../src/core/index.ts';
import { createSim } from '../src/core/sim.ts';
import { createStore } from '../src/core/store.ts';
import type {
  AppInfo,
  Cmd,
  Commands,
  ConsolePush,
  GiftRule,
  OverlayPush,
  Reply,
  RoomGift,
} from '../src/shared/types.ts';

type TestEnv = {
  rootDir: string;
  dataDir: string;
  webDir: string;
  secretPath: string;
  cleanup(): Promise<void>;
};

async function createTempEnv(): Promise<TestEnv> {
  const rootDir = await mkdtemp(join(tmpdir(), 'aff-server-test-'));
  const dataDir = join(rootDir, 'data');
  const webDir = join(rootDir, 'web');
  const assetsDir = join(webDir, 'assets');
  const secretPath = join(rootDir, 'secret.txt');

  await mkdir(dataDir, { recursive: true });
  await mkdir(assetsDir, { recursive: true });
  await writeFile(join(webDir, 'console.html'), '<!doctype html><html><body>CONSOLE_OK</body></html>');
  await writeFile(join(webDir, 'overlay.html'), '<!doctype html><html><body>OVERLAY_OK</body></html>');
  await writeFile(join(assetsDir, 'console.js'), 'console.log("ok");');
  await writeFile(join(assetsDir, 'style.css'), 'body{margin:0}');
  await writeFile(secretPath, 'TOP_SECRET_DATA');
  await symlink(secretPath, join(assetsDir, 'escape.txt'));

  return {
    rootDir,
    dataDir,
    webDir,
    secretPath,
    async cleanup() {
      await rm(rootDir, { recursive: true, force: true });
    },
  };
}

function makeFakeShell(overrides: Partial<Shell> = {}): Shell & {
  savedCookies: string[];
  greenCalls: { on: boolean; url: string }[];
  logoutCount: number;
} {
  const savedCookies: string[] = [];
  const greenCalls: { on: boolean; url: string }[] = [];
  const shell = {
    desktop: true,
    version: '0.3.0-test',
    savedCookies,
    greenCalls,
    logoutCount: 0,
    async login() {
      return '';
    },
    async logout() {
      shell.logoutCount += 1;
    },
    async loadCookie() {
      return '';
    },
    async saveCookie(c: string) {
      savedCookies.push(c);
    },
    green(on: boolean, url: string) {
      greenCalls.push({ on, url });
    },
    ...overrides,
  };
  return shell;
}

function makeIdleDeps(): CoreDeps {
  return {
    createRoom: () => ({
      async connect() {},
      disconnect() {},
    }),
    getRoomGifts: async () => [],
    getUser: async () => null,
  };
}

type ConsoleClient = {
  ws: WebSocket;
  pushes: ConsolePush[];
  initial: ConsolePush[];
  clientId: string;
  call<C extends Cmd>(cmd: C, args: Commands[C][0]): Promise<Commands[C][1]>;
  callRaw(cmd: string, args: unknown): Promise<Reply>;
  waitPush<T extends ConsolePush['type']>(
    type: T,
    predicate?: (msg: Extract<ConsolePush, { type: T }>) => boolean,
    timeoutMs?: number,
  ): Promise<Extract<ConsolePush, { type: T }>>;
  close(): Promise<void>;
};

async function connectConsole(
  port: number,
  token: string,
  headers?: Record<string, string>,
): Promise<ConsoleClient> {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/console?token=${encodeURIComponent(token)}`, {
    headers,
  });

  const pushes: ConsolePush[] = [];
  const waiters = new Set<(msg: ConsolePush) => void>();
  const pending = new Map<number, (reply: Reply) => void>();
  let seq = 0;

  ws.on('message', (raw) => {
    const msg = JSON.parse(raw.toString('utf8')) as ConsolePush | Reply;
    if ('re' in msg) {
      const fn = pending.get(msg.re);
      pending.delete(msg.re);
      fn?.(msg);
      return;
    }
    pushes.push(msg);
    for (const fn of [...waiters]) fn(msg);
  });

  await new Promise<void>((resolve, reject) => {
    ws.once('open', () => resolve());
    ws.once('error', (err) => reject(err));
  });

  const waitCount = async (n: number, timeoutMs = 3000): Promise<void> => {
    if (pushes.length >= n) return;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        waiters.delete(onMsg);
        reject(new Error(`等待初始推送超时，已收到 ${pushes.length} 条`));
      }, timeoutMs);
      const onMsg = () => {
        if (pushes.length >= n) {
          clearTimeout(timer);
          waiters.delete(onMsg);
          resolve();
        }
      };
      waiters.add(onMsg);
    });
  };

  await waitCount(8);
  const initial = pushes.slice(0, 8);
  const hello = initial[0];
  assert.equal(hello.type, 'hello');
  const clientId = hello.client;

  const callRaw = (cmd: string, args: unknown): Promise<Reply> =>
    new Promise<Reply>((resolve, reject) => {
      const id = ++seq;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`命令超时: ${cmd}`));
      }, 4000);
      pending.set(id, (reply) => {
        clearTimeout(timer);
        resolve(reply);
      });
      ws.send(JSON.stringify({ id, cmd, args }));
    });

  return {
    ws,
    pushes,
    initial,
    clientId,
    callRaw,
    async call<C extends Cmd>(cmd: C, args: Commands[C][0]): Promise<Commands[C][1]> {
      const reply = await callRaw(cmd, args);
      if (!reply.ok) throw new Error(reply.error);
      return reply.data as Commands[C][1];
    },
    waitPush<T extends ConsolePush['type']>(
      type: T,
      predicate?: (msg: Extract<ConsolePush, { type: T }>) => boolean,
      timeoutMs = 5000,
    ): Promise<Extract<ConsolePush, { type: T }>> {
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          waiters.delete(onMsg);
          reject(new Error(`等待推送超时: ${type}`));
        }, timeoutMs);
        const onMsg = (msg: ConsolePush) => {
          if (msg.type !== type) return;
          const typed = msg as Extract<ConsolePush, { type: T }>;
          if (!predicate || predicate(typed)) {
            clearTimeout(timer);
            waiters.delete(onMsg);
            resolve(typed);
          }
        };
        waiters.add(onMsg);
      });
    },
    async close() {
      if (ws.readyState === WebSocket.CLOSED) return;
      await new Promise<void>((resolve) => {
        ws.once('close', () => resolve());
        ws.close();
      });
    },
  };
}

type OverlayClient = {
  ws: WebSocket;
  pushes: OverlayPush[];
  rawTexts: string[];
  close(): Promise<void>;
};

async function connectOverlay(
  port: number,
  query = '',
  headers?: Record<string, string>,
): Promise<OverlayClient> {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/overlay${query}`, { headers });
  const pushes: OverlayPush[] = [];
  const rawTexts: string[] = [];

  ws.on('message', (raw) => {
    const text = raw.toString('utf8');
    rawTexts.push(text);
    pushes.push(JSON.parse(text) as OverlayPush);
  });

  await new Promise<void>((resolve, reject) => {
    ws.once('open', () => resolve());
    ws.once('error', (err) => reject(err));
  });

  // 等首条 overlay 状态送达
  const deadline = Date.now() + 2000;
  while (pushes.length === 0 && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 10));
  }

  return {
    ws,
    pushes,
    rawTexts,
    async close() {
      if (ws.readyState === WebSocket.CLOSED) return;
      await new Promise<void>((resolve) => {
        ws.once('close', () => resolve());
        ws.close();
      });
    },
  };
}

async function expectWsRejected(
  url: string,
  headers?: Record<string, string>,
): Promise<number> {
  return new Promise<number>((resolve, reject) => {
    const ws = new WebSocket(url, { headers });
    let settled = false;
    const finish = (status: number) => {
      if (settled) return;
      settled = true;
      resolve(status);
    };
    ws.once('unexpected-response', (_req, res) => {
      const status = res.statusCode ?? 0;
      res.resume();
      ws.terminate();
      finish(status);
    });
    ws.once('open', () => {
      if (settled) return;
      settled = true;
      ws.close();
      reject(new Error(`预期连接被拒绝，但连上了: ${url}`));
    });
    ws.once('error', () => {
      finish(0);
    });
  });
}

async function httpGet(
  port: number,
  path: string,
  headers: Record<string, string> = {},
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        path,
        method: 'GET',
        headers,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c) => chunks.push(Buffer.from(c)));
        res.on('end', () => {
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          });
        });
      },
    );
    req.on('error', reject);
    req.end();
  });
}

// 用裸 TCP 发原始请求行，避免 HTTP 客户端在发送前替我们规范化 ..
async function rawHttpStatus(port: number, rawTarget: string, host?: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, '127.0.0.1');
    let data = '';
    socket.on('connect', () => {
      const h = host ?? `127.0.0.1:${port}`;
      socket.write(`GET ${rawTarget} HTTP/1.1\r\nHost: ${h}\r\nConnection: close\r\n\r\n`);
    });
    socket.on('data', (chunk) => {
      data += chunk.toString('utf8');
    });
    socket.on('end', () => {
      const match = /^HTTP\/1\.\d\s+(\d{3})/.exec(data);
      resolve(match ? Number(match[1]) : 0);
    });
    socket.on('error', reject);
  });
}

function createFakeClock(start = 1_700_000_000_000): Clock & { advance(ms: number): void } {
  let now = start;
  let seq = 0;
  const tasks = new Map<number, { at: number; fn: () => void }>();

  return {
    now: () => now,
    setTimeout(fn, ms) {
      const id = ++seq;
      tasks.set(id, { at: now + Math.max(0, ms), fn });
      return id;
    },
    clearTimeout(id) {
      tasks.delete(id as number);
    },
    advance(ms) {
      const target = now + ms;
      while (true) {
        let nextId = -1;
        let nextAt = Infinity;
        for (const [id, task] of tasks) {
          if (task.at <= target && task.at < nextAt) {
            nextAt = task.at;
            nextId = id;
          }
        }
        if (nextId === -1) break;
        const task = tasks.get(nextId)!;
        tasks.delete(nextId);
        now = task.at;
        task.fn();
      }
      now = target;
    },
  };
}

describe('本机服务与总装', () => {
  test('完整流程：建工程 → 改卡片 → 开播 → 加好感弹出 → 模拟投票 → 出结果', async () => {
    const env = await createTempEnv();
    const shell = makeFakeShell();
    let core: Core | null = null;
    let c1: ConsoleClient | null = null;
    let c2: ConsoleClient | null = null;
    let obs: OverlayClient | null = null;
    let preview: OverlayClient | null = null;

    try {
      core = await createCore(
        { dataDir: env.dataDir, webDir: env.webDir, shell, port: 0 },
        makeIdleDeps(),
      );

      c1 = await connectConsole(core.port, core.token);
      assert.deepEqual(
        c1.initial.map((m) => m.type),
        ['hello', 'app', 'list', 'project', 'run', 'links', 'log', 'overlay'],
      );
      const initLog = c1.initial[6];
      assert.equal(initLog.type, 'log');
      assert.equal(initLog.reset, true);
      const initProj = c1.initial[3];
      assert.equal(initProj.type, 'project');
      assert.equal(initProj.by, '');

      // OBS 正式连接计入 links.obs，预览连接不计入
      const obsLinksWait = c1.waitPush('links', (m) => m.links.obs === 1);
      obs = await connectOverlay(core.port);
      const links1 = await obsLinksWait;
      assert.equal(links1.links.obs, 1);

      preview = await connectOverlay(core.port, '?preview=1');
      // 往 OBS 连接发消息必须忽略，不崩也不影响状态
      obs.ws.send('{"id":1,"cmd":"run.start","args":{}}');
      obs.ws.send('not json');

      c2 = await connectConsole(core.port, core.token);
      const c2InitLinks = c2.initial[5];
      assert.equal(c2InitLinks.type, 'links');
      assert.equal(c2InitLinks.links.obs, 1);

      // 建工程并打开
      const created = await c1.call('project.new', { title: '测试剧本' });
      assert.ok(created.id);
      const openWait = c1.waitPush('project', (m) => m.project.id === created.id);
      await c1.call('project.open', { id: created.id });
      const opened = await openWait;
      assert.equal(opened.by, '');
      assert.equal(opened.project.title, '测试剧本');

      // 改卡片（保留卡片 id，过滤非法连线，缩短投票秒数方便实测）
      const c2PatchWait = c2.waitPush('project', (m) => m.project.id === created.id);
      await c1.call('project.patch', {
        story: {
          start: 5,
          cards: [
            {
              id: 'card-custom-1',
              kind: 'ask',
              when: 'rise',
              value: 20,
              x: 0,
              y: 80,
              title: '要不要出门散步？',
              note: '仅主播可见提醒',
              options: [
                { text: '去海边', delta: 10 },
                { text: '在家休息', delta: -5 },
              ],
              again: false,
              seconds: 1,
            },
            {
              id: 'end-custom-1',
              kind: 'end',
              when: 'now',
              value: 0,
              x: 900,
              y: 80,
              title: '完美收官',
              note: '',
              options: [],
              again: false,
              seconds: 0,
            },
          ],
          wires: [
            { id: 'w-keep', from: 'card-custom-1', option: 0, to: 'end-custom-1' },
            // 自己连自己和指向不存在的线都应该被清理掉
            { id: 'w-self', from: 'card-custom-1', option: 1, to: 'card-custom-1' },
            { id: 'w-bad', from: 'card-custom-1', option: 1, to: 'missing-card' },
          ],
        },
        vote: { danmaku: true, seconds: 1, once: true, grace: 0, tie: 0, floor: 10, mini: 'button', miniAfter: 3 },
        gift: {
          votes: true,
          aff: true,
          table: [
            {
              id: 'g1',
              name: '小红花',
              icon: 'https://example.com/flower.png',
              price: 10,
              votes: 5,
              aff: 0,
            },
          ],
          other: {aff: 0},
          pick: [['g1'], []],
        },
      });

      const patchedOnC2 = await c2PatchWait;
      assert.equal(patchedOnC2.by, c1.clientId);
      assert.equal(patchedOnC2.project.story.cards[0].id, 'card-custom-1');
      assert.equal(patchedOnC2.project.story.wires.length, 1);
      assert.equal(patchedOnC2.project.story.wires[0].id, 'w-keep');

      // 开播
      const onWait = c1.waitPush('run', (m) => m.run.on === true);
      await c1.call('run.start', {});
      await onWait;

      // 加好感触发卡片弹出（ask → vote）
      const askWait = c1.waitPush('run', (m) => m.run.vote?.phase === 'ask');
      const voteWait = c1.waitPush('run', (m) => m.run.vote?.phase === 'vote');
      await c1.call('run.aff', { set: 20 });
      const askRun = await askWait;
      assert.equal(askRun.run.vote?.card, 'card-custom-1');
      await voteWait;

      // 开启模拟观众并补一朵礼物票，保证出明确胜负且日志标记 sim: true
      const simOnWait = c1.waitPush('links', (m) => m.links.sim === true);
      const resultWait = c1.waitPush(
        'run',
        (m) => m.run.vote?.phase === 'result' && (m.run.vote.winner === 1 || m.run.vote.winner === 2),
        6000,
      );
      await c1.call('sim.start', { speed: 25 });
      await simOnWait;
      await c1.call('sim.gift', { gift: 'g1', count: 10 });

      const resultMsg = await resultWait;
      assert.equal(resultMsg.run.vote?.winner, 1);
      assert.ok((resultMsg.run.vote?.votes[0] ?? 0) >= 51);

      // 停模拟，确认 links.sim 变回 false
      const simOffWait = c1.waitPush('links', (m) => m.links.sim === false);
      await c1.call('sim.stop', {});
      await simOffWait;

      // 关闭 OBS 正式连接，确认 links.obs 变回 0
      const obsZeroWait = c1.waitPush('links', (m) => m.links.obs === 0);
      await obs.close();
      await obsZeroWait;
      await preview.close();

      // 验证模拟日志全部带有 sim: true
      const simLogs = c1.pushes
        .filter((m): m is Extract<ConsolePush, { type: 'log' }> => m.type === 'log')
        .flatMap((m) => m.items)
        .filter((item) => item.kind !== 'sys');
      assert.ok(simLogs.length > 0);
      assert.ok(simLogs.every((item) => item.sim === true));
    } finally {
      await c1?.close();
      await c2?.close();
      await obs?.close();
      await preview?.close();
      await core?.close();
      await env.cleanup();
    }
  });

  test('安全校验：Host、Origin、token、目录穿越均被拒绝，合法页面与静态资源正常返回', async () => {
    const env = await createTempEnv();
    const shell = makeFakeShell();
    let core: Core | null = null;

    try {
      core = await createCore(
        { dataDir: env.dataDir, webDir: env.webDir, shell, port: 0, token: 'good-token-123' },
        makeIdleDeps(),
      );

      // 合法 HTTP 路由与响应头
      const consoleRes = await httpGet(core.port, '/console', {
        Host: `127.0.0.1:${core.port}`,
      });
      assert.equal(consoleRes.status, 200);
      assert.match(String(consoleRes.headers['content-type']), /text\/html/);
      assert.equal(consoleRes.headers['cache-control'], 'no-store');
      const csp = String(consoleRes.headers['content-security-policy'] ?? '');
      assert.ok(csp.includes("default-src 'self'"));
      assert.ok(csp.includes("script-src 'self'"));
      assert.ok(csp.includes("style-src 'self' 'unsafe-inline'"));
      assert.ok(csp.includes("img-src 'self' data: blob: https:"));
      assert.ok(csp.includes("font-src 'self' data:"));
      assert.ok(csp.includes(`ws://127.0.0.1:${core.port}`));
      assert.ok(csp.includes(`ws://localhost:${core.port}`));
      assert.ok(csp.includes("object-src 'none'"));
      assert.ok(csp.includes("base-uri 'none'"));
      assert.ok(csp.includes("frame-ancestors 'none'"));
      assert.ok(consoleRes.body.includes('CONSOLE_OK'));

      const overlayRes = await httpGet(core.port, '/overlay?bg=green', {
        Host: `localhost:${core.port}`,
      });
      assert.equal(overlayRes.status, 200);
      assert.equal(overlayRes.headers['cache-control'], 'no-store');
      assert.ok(overlayRes.body.includes('OVERLAY_OK'));

      const jsRes = await httpGet(core.port, '/assets/console.js', {
        Host: `127.0.0.1:${core.port}`,
      });
      assert.equal(jsRes.status, 200);
      assert.match(String(jsRes.headers['content-type']), /javascript/);
      assert.equal(jsRes.body, 'console.log("ok");');

      const missingRes = await httpGet(core.port, '/does-not-exist', {
        Host: `127.0.0.1:${core.port}`,
      });
      assert.equal(missingRes.status, 404);

      const missingAsset = await httpGet(core.port, '/assets/no-such-file.js', {
        Host: `127.0.0.1:${core.port}`,
      });
      assert.equal(missingAsset.status, 404);

      // Host 错误 → 403
      assert.equal(
        (await httpGet(core.port, '/console', { Host: `evil.example:${core.port}` })).status,
        403,
      );
      assert.equal(
        (await httpGet(core.port, '/overlay', { Host: '127.0.0.1:9999' })).status,
        403,
      );

      // 目录穿越（裸路径、编码、反斜杠、符号链接）→ 403
      assert.equal(await rawHttpStatus(core.port, '/assets/../secret.txt'), 403);
      assert.equal(await rawHttpStatus(core.port, '/assets/../console.html'), 403);
      assert.equal(await rawHttpStatus(core.port, '/assets/../console'), 403);
      assert.equal(await rawHttpStatus(core.port, '/assets/%2e%2e/secret.txt'), 403);
      assert.equal(await rawHttpStatus(core.port, '/assets/%2e%2e%2fsecret.txt'), 403);
      assert.equal(await rawHttpStatus(core.port, '/assets/..%5csecret.txt'), 403);
      assert.equal(
        (await httpGet(core.port, '/assets/escape.txt', { Host: `127.0.0.1:${core.port}` })).status,
        403,
      );

      // WebSocket token 错误 / 缺失 → 拒绝
      assert.equal(
        await expectWsRejected(`ws://127.0.0.1:${core.port}/ws/console?token=wrong-token`),
        403,
      );
      assert.equal(await expectWsRejected(`ws://127.0.0.1:${core.port}/ws/console`), 403);

      // WebSocket Host / Origin 错误 → 拒绝
      assert.equal(
        await expectWsRejected(`ws://127.0.0.1:${core.port}/ws/console?token=good-token-123`, {
          Host: `evil.example:${core.port}`,
        }),
        403,
      );
      assert.equal(
        await expectWsRejected(`ws://127.0.0.1:${core.port}/ws/console?token=good-token-123`, {
          Origin: 'http://evil.example',
        }),
        403,
      );
      assert.equal(
        await expectWsRejected(`ws://127.0.0.1:${core.port}/ws/console?token=good-token-123`, {
          Origin: 'null',
        }),
        403,
      );
      assert.equal(
        await expectWsRejected(`ws://127.0.0.1:${core.port}/ws/overlay`, {
          Origin: 'http://evil.example',
        }),
        403,
      );

      // 合法 Origin 允许连上
      const okConsole = await connectConsole(core.port, 'good-token-123', {
        Origin: `http://localhost:${core.port}`,
      });
      await okConsole.close();
      const okOverlay = await connectOverlay(core.port, '', {
        Origin: `http://127.0.0.1:${core.port}`,
      });
      await okOverlay.close();
    } finally {
      await core?.close();
      await env.cleanup();
    }
  });

  test('导出再导入一致、导出不含直播间号和登录信息、OBS 推送不含观众名和提醒', async () => {
    const env = await createTempEnv();
    const secretCookie = 'SESSDATA=mySecretCookieValue999; bili_jct=csrfSecret888';
    const roomNumber = '88776655';
    const secretNote = '主播专用提醒七七七';
    const viewerA = '观众保密昵称甲';
    const viewerB = '观众保密昵称乙';

    let roomEvents: RoomEvents | null = null;
    const shell = makeFakeShell({
      async loadCookie() {
        return secretCookie;
      },
    });

    let core: Core | null = null;
    let consoleClient: ConsoleClient | null = null;
    let obs: OverlayClient | null = null;

    try {
      core = await createCore(
        { dataDir: env.dataDir, webDir: env.webDir, shell, port: 0 },
        {
          createRoom(ev) {
            roomEvents = ev;
            return {
              async connect() {
                ev.state('on', '', '测试房间');
              },
              disconnect() {
                ev.state('off', '', '');
              },
            };
          },
          getRoomGifts: async () => [],
          getUser: async (c) => (c === secretCookie ? { uid: '7', name: '测试小号' } : null),
        },
      );

      consoleClient = await connectConsole(core.port, core.token);
      obs = await connectOverlay(core.port);

      // 确认启动时已按登录态启动且没有自动连直播间，后台检查后填入名字
      const initLinks = consoleClient.initial[5];
      assert.equal(initLinks.type, 'links');
      assert.equal(initLinks.links.room.login, true);
      assert.equal(initLinks.links.room.state, 'off');
      if (initLinks.links.room.user !== '测试小号') {
        const namedLinks = await consoleClient.waitPush(
          'links',
          (m) => m.links.room.user === '测试小号',
        );
        assert.equal(namedLinks.links.room.login, true);
      }

      // 连接假直播间
      await consoleClient.call('room.connect', { room: roomNumber });

      // 写入带有提醒、自定义外观、礼物的工程
      const curProj = (consoleClient.initial[3] as Extract<ConsolePush, { type: 'project' }>).project;
      await consoleClient.call('project.patch', {
        title: '完整搬家测试',
        story: {
          start: 15,
          cards: [
            {
              id: 'q1',
              kind: 'ask',
              when: 'rise',
              value: 25,
              x: 0,
              y: 100,
              title: '选左边还是右边？',
              note: secretNote,
              options: [
                { text: '选左边', delta: 8 },
                { text: '选右边', delta: -4 },
              ],
              again: true,
              seconds: 30,
            },
            {
              id: 'e1',
              kind: 'end',
              when: 'now',
              value: 0,
              x: 960,
              y: 120,
              title: '终点结局',
              note: '结局秘密提醒',
              options: [],
              again: false,
              seconds: 0,
            },
          ],
          wires: [{ id: 'w1', from: 'q1', option: 0, to: 'e1' }],
        },
        vote: { danmaku: true, seconds: 45, once: true, grace: 5, tie: 10, floor: 15, mini: 'after', miniAfter: 6 },
        gift: {
          votes: true,
          aff: true,
          table: [
            {
              id: '101',
              name: '小星星',
              icon: 'https://example.com/star.png',
              price: 10,
              votes: 3,
              aff: 2,
            },
          ],
          other: {aff: 0},
          pick: [['101'], []],
        },
        look: {
          ...curProj.look,
          name: '角色甲',
          c1: '#112233',
          c2: '#445566',
          side: 'left',
          scale: 110,
        },
      });

      // 开播、弹卡片并注入真直播间弹幕与礼物
      await consoleClient.call('run.start', {});
      const voteReady = consoleClient.waitPush('run', (m) => m.run.vote?.phase === 'vote');
      await consoleClient.call('run.pop', { card: 'q1' });
      await voteReady;

      roomEvents!.event({
        kind: 'chat',
        uid: 'u1',
        name: viewerA,
        text: '1',
        sim: false,
      });
      roomEvents!.event({
        kind: 'gift',
        uid: 'u1',
        name: viewerA,
        tid: 'tid-1',
        gift: '101',
        giftName: '小星星',
        count: 2,
        box: '',
        sim: false,
      });
      roomEvents!.event({
        kind: 'chat',
        uid: 'u2',
        name: viewerB,
        text: '2',
        sim: false,
      });

      // 等 OBS 收到更新与礼物特效
      const deadline = Date.now() + 2000;
      while (
        !obs.pushes.some((p) => p.type === 'fx' && p.fx.type === 'gift') &&
        Date.now() < deadline
      ) {
        await new Promise((r) => setTimeout(r, 20));
      }
      assert.ok(obs.pushes.some((p) => p.type === 'fx' && p.fx.type === 'gift'));

      // 检查 OBS 全部推送：绝不能出现观众名字、提醒、直播间号、cookie
      const allObsRaw = obs.rawTexts.join('\n');
      assert.equal(allObsRaw.includes(viewerA), false);
      assert.equal(allObsRaw.includes(viewerB), false);
      assert.equal(allObsRaw.includes(secretNote), false);
      assert.equal(allObsRaw.includes('结局秘密提醒'), false);
      assert.equal(allObsRaw.includes(roomNumber), false);
      assert.equal(allObsRaw.includes('mySecretCookieValue999'), false);
      assert.equal(allObsRaw.includes('SESSDATA'), false);

      // 导出整个工程 & 模板
      const exportedProject = await consoleClient.call('project.export', {
        id: curProj.id,
        kind: 'project',
      });
      const exportedTemplate = await consoleClient.call('project.export', {
        id: curProj.id,
        kind: 'template',
      });

      for (const text of [exportedProject.text, exportedTemplate.text]) {
        assert.equal(text.includes(roomNumber), false);
        assert.equal(text.includes('mySecretCookieValue999'), false);
        assert.equal(text.includes('csrfSecret888'), false);
        assert.equal(text.includes('SESSDATA'), false);
      }

      // 模板必须清空提醒且不含 vote/gift/look/progress
      const tplJson = JSON.parse(exportedTemplate.text) as Record<string, unknown>;
      assert.equal('vote' in tplJson, false);
      assert.equal('gift' in tplJson, false);
      assert.equal('look' in tplJson, false);
      assert.equal('progress' in tplJson, false);
      assert.equal(exportedTemplate.text.includes(secretNote), false);

      // project.check 检查导出内容
      const checked = await consoleClient.call('project.check', { text: exportedProject.text });
      assert.equal(checked.title, '完整搬家测试');
      assert.equal(checked.kind, 'project');
      assert.equal(checked.asks, 1);
      assert.equal(checked.ends, 1);

      // 导出后再导入并比对内容一致
      const importWait = consoleClient.waitPush(
        'project',
        (m) => m.project.id !== curProj.id && m.project.title.startsWith('完整搬家测试'),
      );
      const imported = await consoleClient.call('project.import', { text: exportedProject.text });
      const importedPush = await importWait;
      assert.equal(imported.id, importedPush.project.id);

      const p2 = importedPush.project;
      assert.equal(p2.story.start, 15);
      assert.equal(p2.story.cards.length, 2);
      assert.equal(p2.story.cards[0].title, '选左边还是右边？');
      assert.equal(p2.story.cards[0].note, secretNote);
      assert.deepEqual(p2.story.cards[0].options, [
        { text: '选左边', delta: 8 },
        { text: '选右边', delta: -4 },
      ]);
      assert.equal(p2.story.wires.length, 1);
      assert.equal(p2.story.wires[0].from, p2.story.cards[0].id);
      assert.equal(p2.story.wires[0].to, p2.story.cards[1].id);
      assert.deepEqual(p2.vote, {
        danmaku: true,
        seconds: 45,
        once: true,
        grace: 5,
        tie: 10,
        floor: 15,
        mini: 'after',
        miniAfter: 6,
      });
      assert.equal(p2.gift.table[0].name, '小星星');
      assert.deepEqual(p2.gift.pick, [['101'], []]);
      assert.equal(p2.look.name, '角色甲');
      assert.equal(p2.look.c1, '#112233');
      assert.equal(p2.look.side, 'left');
    } finally {
      await consoleClient?.close();
      await obs?.close();
      await core?.close();
      await env.cleanup();
    }
  });

  test('直播间断线 online 规则、坏数据容错、切工程不断线、cookie 不进报错和推送', async () => {
    const env = await createTempEnv();
    const secretCookie = 'SESSDATA=secretTokenXYZ123; bili_jct=secretCsrf456';
    const onlineCalls: boolean[] = [];
    let roomEvents: RoomEvents | null = null;
    let connectBehavior: 'ok' | 'fail' | 'leak' = 'fail';

    const shell = makeFakeShell({
      async login() {
        return secretCookie;
      },
    });

    let core: Core | null = null;
    let consoleClient: ConsoleClient | null = null;

    try {
      core = await createCore(
        { dataDir: env.dataDir, webDir: env.webDir, shell, port: 0 },
        {
          createEngine(ev, clock) {
            const real = createEngine(ev, clock);
            const wrapped: Engine = {
              ...real,
              online(on: boolean) {
                onlineCalls.push(on);
                real.online(on);
              },
            };
            return wrapped;
          },
          createRoom(ev) {
            roomEvents = ev;
            return {
              async connect() {
                if (connectBehavior === 'fail') {
                  ev.state('error', '没有这个直播间', '');
                  throw new Error('没有这个直播间');
                }
                if (connectBehavior === 'leak') {
                  ev.state('error', `请求出错 SESSDATA=secretTokenXYZ123`, '');
                  throw new Error(`底层失败 SESSDATA=secretTokenXYZ123`);
                }
                ev.state('on', '', '示例直播间');
              },
              disconnect() {
                ev.state('off', '', '');
              },
            };
          },
          getRoomGifts: async (): Promise<RoomGift[]> => [
            { id: '1', name: '小花', icon: '', price: 10 },
          ],
          getUser: async (c) => (c === secretCookie ? { uid: '9', name: '主播小号' } : null),
        },
      );

      consoleClient = await connectConsole(core.port, core.token);

      // 首次连接失败（从未连上过）：不能调 engine.online(false)
      const failReply = await consoleClient.callRaw('room.connect', { room: '10001' });
      assert.equal(failReply.ok, false);
      assert.equal(failReply.error, '没有这个直播间');
      assert.equal(onlineCalls.includes(false), false);

      // 扫码登录成功后，若报错里带 cookie，必须被挡住不泄露
      await consoleClient.call('room.login', {});
      connectBehavior = 'leak';
      const leakReply = await consoleClient.callRaw('room.connect', { room: '10002' });
      assert.equal(leakReply.ok, false);
      assert.equal(leakReply.error.includes('secretTokenXYZ123'), false);
      assert.equal(leakReply.error.includes('SESSDATA'), false);
      assert.match(leakReply.error, /[\u4e00-\u9fff]/);
      const allConsoleRaw = JSON.stringify(consoleClient.pushes);
      assert.equal(allConsoleRaw.includes('secretTokenXYZ123'), false);
      assert.equal(allConsoleRaw.includes('secretCsrf456'), false);

      // 正常连上直播间，房间号写入 settings
      connectBehavior = 'ok';
      onlineCalls.length = 0;
      const appSavedWait = consoleClient.waitPush('app', (m) => m.app.set.room === '20001');
      await consoleClient.call('room.connect', { room: '20001' });
      await appSavedWait;

      // 注入单条坏数据：不能崩溃，也不能断开直播间
      roomEvents!.event(null as unknown as LiveEvent);
      roomEvents!.event({ kind: 'chat', uid: 123, name: null, text: undefined } as unknown as LiveEvent);

      // 切工程时停止模拟，但直播间保持连接不断
      await consoleClient.call('sim.start', { speed: 5 });
      const second = await consoleClient.call('project.new', { title: '另一个剧本' });
      const afterOpenLinks = consoleClient.waitPush('links', (m) => m.links.sim === false);
      await consoleClient.call('project.open', { id: second.id });
      const l = await afterOpenLinks;
      assert.equal(l.links.room.state, 'on');
      assert.equal(l.links.room.id, '20001');

      // 曾经连上后意外断开（retry）→ online(false)；恢复（on）→ online(true)
      onlineCalls.length = 0;
      roomEvents!.state('retry', '连不上，正在重试', '示例直播间');
      assert.deepEqual(onlineCalls, [false]);
      roomEvents!.state('on', '', '示例直播间');
      assert.deepEqual(onlineCalls, [false, true]);

      // 断线中主动断开 → online(true)
      onlineCalls.length = 0;
      roomEvents!.state('retry', '连不上，正在重试', '示例直播间');
      assert.deepEqual(onlineCalls, [false]);
      await consoleClient.call('room.disconnect', {});
      assert.deepEqual(onlineCalls, [false, true]);

      // 再次连上后断线，收到登录过期报错 → online(true) 且清除登录态
      await consoleClient.call('room.connect', { room: '20001' });
      onlineCalls.length = 0;
      roomEvents!.state('retry', '连不上，正在重试', '示例直播间');
      const expiredLinks = consoleClient.waitPush(
        'links',
        (m) => m.links.room.state === 'error' && m.links.room.login === false,
      );
      roomEvents!.state('error', '登录过期了，请重新扫码', '示例直播间');
      await expiredLinks;
      assert.deepEqual(onlineCalls, [false, true]);

      // 再次连上后断线，换房间 → online(true)
      await consoleClient.call('room.connect', { room: '20001' });
      onlineCalls.length = 0;
      roomEvents!.state('retry', '连不上，正在重试', '示例直播间');
      await consoleClient.call('room.connect', { room: '20002' });
      assert.deepEqual(onlineCalls, [false, true]);

      // 查房间礼物列表
      const gifts = await consoleClient.call('room.gifts', { room: '20002' });
      assert.equal(gifts.length, 1);
      assert.equal(gifts[0].name, '小花');
    } finally {
      await consoleClient?.close();
      await core?.close();
      await env.cleanup();
    }
  });

  test('端口被占用自动顺延并提示，onSave 存盘失败提示优先于端口提示', async () => {
    const env = await createTempEnv();
    const shell = makeFakeShell();

    // 先占住一个随机本机端口
    const blocker = net.createServer();
    await new Promise<void>((resolve) => blocker.listen(0, '127.0.0.1', () => resolve()));
    const busyPort = (blocker.address() as AddressInfo).port;

    let capturedOnSave: ((error: string) => void) | undefined;
    let core: Core | null = null;
    let consoleClient: ConsoleClient | null = null;

    try {
      core = await createCore(
        { dataDir: env.dataDir, webDir: env.webDir, shell, port: busyPort },
        {
          ...makeIdleDeps(),
          createStore(dataDir, now, onSave): Store {
            capturedOnSave = onSave;
            return createStore(dataDir, now, onSave);
          },
        },
      );

      assert.ok(core.port > busyPort && core.port <= busyPort + 20);
      assert.equal(typeof capturedOnSave, 'function');

      consoleClient = await connectConsole(core.port, core.token);
      const initApp = consoleClient.initial[1] as Extract<ConsolePush, { type: 'app' }>;
      assert.equal(initApp.app.set.port, core.port);
      assert.equal(initApp.app.notice, '端口换了，请重新复制 OBS 地址');

      // 存盘失败时，先显示存盘提示
      const errNoticeWait = consoleClient.waitPush(
        'app',
        (m) => m.app.notice === '存不进去，可能是磁盘满了',
      );
      capturedOnSave!('存不进去，可能是磁盘满了');
      const errApp = await errNoticeWait;
      assert.equal(errApp.app.notice, '存不进去，可能是磁盘满了');

      // 存盘恢复后去掉存盘提示，回到端口提示
      const backNoticeWait = consoleClient.waitPush(
        'app',
        (m) => m.app.notice === '端口换了，请重新复制 OBS 地址',
      );
      capturedOnSave!('');
      const backApp: AppInfo = (await backNoticeWait).app;
      assert.equal(backApp.notice, '端口换了，请重新复制 OBS 地址');
    } finally {
      await consoleClient?.close();
      await core?.close();
      await new Promise<void>((resolve) => blocker.close(() => resolve()));
      await env.cleanup();
    }
  });

  test('命令校验、绿底窗口、工程复制改名删除、心跳踢掉死连接与命令行壳', async () => {
    const env = await createTempEnv();
    const shell = makeFakeShell();
    let core: Core | null = null;
    let consoleClient: ConsoleClient | null = null;

    try {
      core = await createCore(
        { dataDir: env.dataDir, webDir: env.webDir, shell, port: 0 },
        { ...makeIdleDeps(), pingMs: 60 },
      );

      consoleClient = await connectConsole(core.port, core.token);

      // 参数校验均返回简体中文错误，不崩溃
      const badCases: [string, unknown][] = [
        ['unknown.cmd', {}],
        ['app.set', { theme: 'neon' }],
        ['app.set', { room: 'abc' }],
        ['run.aff', {}],
        ['run.pick', { side: 3 }],
        ['run.extend', { seconds: 0 }],
        ['run.pause', { on: 'yes' }],
        ['run.small', { on: 'yes' }],
        ['run.small', {}],
        ['sim.start', { speed: -5 }],
        ['sim.say', { side: 0 }],
        ['sim.gift', { gift: '', count: 1 }],
        ['room.connect', { room: 'not-a-num' }],
        ['project.export', { id: 'missing', kind: 'zip' }],
        ['window.green', { on: 1 }],
      ];
      for (const [cmd, args] of badCases) {
        const res: Reply = await consoleClient.callRaw(cmd, args);
        assert.equal(res.ok, false, `预期失败: ${cmd}`);
        assert.match(res.error, /[\u4e00-\u9fff]/);
      }

      // 绿底窗口命令调用 shell.green 并附带 bg=green
      await consoleClient.call('window.green', { on: true });
      assert.equal(shell.greenCalls.length, 1);
      assert.equal(shell.greenCalls[0].on, true);
      assert.equal(shell.greenCalls[0].url, `${core.overlayUrl}?bg=green`);

      // run.small 正常调用推送 run 与 overlay，且 project.patch 校验 pick 指向已删除礼物
      const pInit = (consoleClient.initial[3] as Extract<ConsolePush, { type: 'project' }>).project;
      const patchWait = consoleClient.waitPush('project', (m) => m.project.id === pInit.id);
      await consoleClient.call('project.patch', {
        gift: {
          votes: true,
          aff: true,
          table: [
            { id: 'keep1', name: '保留礼', icon: 'https://example.com/k.png', price: 10, votes: 5, aff: 0 },
          ],
          other: {aff: 0},
          pick: [['keep1'], ['deleted-gift']],
        },
        vote: { ...pInit.vote, mini: 'button', miniAfter: 5 },
        look: { ...pInit.look, side: 'left' },
      });
      const patchedMsg = await patchWait;
      assert.deepStrictEqual(patchedMsg.project.gift.pick, [['keep1'], []]);
      assert.equal(patchedMsg.project.look.side, 'left');

      const askCardId = pInit.story.cards.find((c) => c.kind === 'ask')!.id;
      const popWait = consoleClient.waitPush('run', (m) => m.run.vote?.card === askCardId);
      await consoleClient.call('run.pop', { card: askCardId });
      const popped = await popWait;
      assert.equal(popped.run.vote?.small, false);

      const smallRunWait = consoleClient.waitPush('run', (m) => m.run.vote?.small === true);
      const smallOvWait = consoleClient.waitPush('overlay', (m) => m.overlay.vote?.small === true);
      await consoleClient.call('run.small', { on: true });
      const smallRun = await smallRunWait;
      const smallOv = await smallOvWait;
      assert.equal(smallRun.run.vote?.small, true);
      assert.equal(smallOv.overlay.vote?.small, true);
      assert.deepStrictEqual(smallOv.overlay.vote?.gifts, [
        { list: [{ name: '保留礼', icon: 'https://example.com/k.png' }], more: 0 },
        { list: [], more: 0 },
      ]);
      assert.equal(smallOv.overlay.vote?.chat, true);
      await consoleClient.call('run.hide', {});

      // 工程复制、改名、删除
      const p1 = (consoleClient.initial[3] as Extract<ConsolePush, { type: 'project' }>).project;
      const copyRes = await consoleClient.call('project.copy', { id: p1.id });
      await consoleClient.call('project.rename', { id: p1.id, title: '改过名字' });
      const renamedPush = consoleClient.pushes
        .filter((m): m is Extract<ConsolePush, { type: 'project' }> => m.type === 'project')
        .at(-1);
      assert.equal(renamedPush?.project.title, '改过名字');
      assert.equal(renamedPush?.by, '');

      await consoleClient.call('project.remove', { id: copyRes.id });

      // 删除最后一个（也是当前打开的）工程，自动补示例剧情并切过去
      const fallbackProjWait = consoleClient.waitPush(
        'project',
        (m) => m.project.id !== p1.id && m.by === '',
      );
      await consoleClient.call('project.remove', { id: p1.id });
      const fallbackProj = await fallbackProjWait;
      assert.equal(fallbackProj.project.title, '示例剧情');

      // 单条超过 8 MB 的 WebSocket 消息被断开，但服务不崩溃
      const hugeWs = new WebSocket(
        `ws://127.0.0.1:${core.port}/ws/console?token=${encodeURIComponent(core.token)}`,
      );
      await new Promise<void>((resolve, reject) => {
        hugeWs.once('open', () => resolve());
        hugeWs.once('error', reject);
      });
      const hugeClosed = new Promise<number>((resolve) => {
        hugeWs.once('close', (code) => resolve(code));
      });
      hugeWs.send('x'.repeat(8 * 1024 * 1024 + 1024));
      const closeCode = await hugeClosed;
      assert.equal(closeCode, 1009);
      // 服务依然正常响应
      await consoleClient.call('app.set', { theme: 'dark' });

      // 心跳：不回 pong 的死连接会被自动断开并减掉 obs 计数
      const deadWs = new WebSocket(`ws://127.0.0.1:${core.port}/ws/overlay`, {
        autoPong: false,
      });
      await new Promise<void>((resolve, reject) => {
        deadWs.once('open', () => resolve());
        deadWs.once('error', reject);
      });
      const closedPromise = new Promise<void>((resolve) => {
        deadWs.once('close', () => resolve());
      });
      await Promise.race([
        closedPromise,
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('无回应的死连接未按心跳断开')), 1000),
        ),
      ]);

      // 命令行壳行为：登录/退出都报“请在软件里登录”，cookie 不落盘
      const devShell = createDevShell('0.3.0');
      assert.equal(devShell.desktop, false);
      await assert.rejects(() => devShell.login(), { message: '请在软件里登录' });
      await assert.rejects(() => devShell.logout(), { message: '请在软件里登录' });
      await devShell.saveCookie('SESSDATA=neverSave');
      assert.equal(await devShell.loadCookie(), '');
    } finally {
      await consoleClient?.close();
      await core?.close();
      await env.cleanup();
    }
  });

  test('模拟观众：200 名观众池、约六成投票、约每 40 条送礼、手动试一条换新观众', () => {
    const clock = createFakeClock();
    // 固定种子的线性同余随机，保证测试稳定可复现
    let seed = 42;
    const random = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 0x1_0000_0000;
    };

    const events: LiveEvent[] = [];
    let gifts: GiftRule[] = [];
    const sim = createSim({
      onEvent: (e) => events.push(e),
      getGifts: () => gifts,
      clock,
      random,
    });

    // 礼物表为空时不送礼
    sim.start(20);
    assert.equal(sim.running, true);
    clock.advance(10_000);
    assert.equal(events.filter((e) => e.kind === 'gift').length, 0);
    assert.ok(events.length > 100);

    // 填入礼物表后，推进约 40 秒（约 800 条弹幕）
    events.length = 0;
    gifts = [
      { id: 'g1', name: '花束', icon: '', price: 10, votes: 2, aff: 1 },
      { id: 'g2', name: '糖果', icon: '', price: 5, votes: 1, aff: 0 },
    ];
    clock.advance(40_000);
    sim.stop();
    assert.equal(sim.running, false);

    const chats = events.filter((e): e is Extract<LiveEvent, { kind: 'chat' }> => e.kind === 'chat');
    const giftEvents = events.filter(
      (e): e is Extract<LiveEvent, { kind: 'gift' }> => e.kind === 'gift',
    );
    const votes = chats.filter((c) => c.text === '1' || c.text === '2');

    assert.ok(chats.every((c) => c.sim === true && /^观众 \d{3}$/.test(c.name)));
    assert.ok(giftEvents.every((g) => g.sim === true));

    const voteRatio = votes.length / chats.length;
    assert.ok(voteRatio > 0.5 && voteRatio < 0.7, `投票占比异常: ${voteRatio}`);

    const chatPerGift = chats.length / giftEvents.length;
    assert.ok(chatPerGift > 25 && chatPerGift < 60, `送礼间隔异常: ${chatPerGift}`);

    const uniqueViewers = new Set(chats.map((c) => c.uid));
    assert.ok(uniqueViewers.size > 150 && uniqueViewers.size <= 200);

    // 手动试一条：每次换新观众；手动送礼只送礼，不替人投票
    events.length = 0;
    sim.say(1);
    sim.say(2);
    sim.gift('g1', 3);

    assert.equal(events.length, 3);
    assert.equal(events[0].kind, 'chat');
    assert.equal(events[1].kind, 'chat');
    assert.notEqual(events[0].uid, events[1].uid);

    assert.equal(events[2].kind, 'gift');
    assert.equal(events[2].gift, 'g1');
    assert.equal(events[2].giftName, '花束');
    assert.equal(events[2].count, 3);
    assert.notEqual(events[2].uid, events[0].uid);
    assert.notEqual(events[2].uid, events[1].uid);

    sim.dispose();
  });

  test('后台登录检查不阻塞启动：getUser 一直不返回时 createCore 很快返回，中控台可连上且连直播间带 cookie', async () => {
    const env = await createTempEnv();
    const savedCookie = 'SESSDATA=hangCookieValue12345; bili_jct=hangCsrf999';
    const seenCookies: string[] = [];
    let getUserCalls = 0;
    const shell = makeFakeShell({
      async loadCookie() {
        return savedCookie;
      },
    });

    let core: Core | null = null;
    let consoleClient: ConsoleClient | null = null;

    try {
      const startAt = Date.now();
      core = await createCore(
        { dataDir: env.dataDir, webDir: env.webDir, shell, port: 0 },
        {
          createRoom(ev) {
            return {
              async connect(_room, c) {
                seenCookies.push(c);
                ev.state('on', '', '挂起测试房间');
              },
              disconnect() {
                ev.state('off', '', '');
              },
            };
          },
          getRoomGifts: async () => [],
          getUser: () => {
            getUserCalls += 1;
            return new Promise(() => {});
          },
        },
      );
      const elapsed = Date.now() - startAt;
      assert.ok(elapsed < 1000, `createCore 耗时过长: ${elapsed}ms`);

      consoleClient = await connectConsole(core.port, core.token);
      const initLinks = consoleClient.initial[5];
      assert.equal(initLinks.type, 'links');
      assert.equal(initLinks.links.room.login, true);
      assert.equal(initLinks.links.room.user, '');
      assert.equal(initLinks.links.room.state, 'off');
      assert.equal(getUserCalls, 1);

      await consoleClient.call('room.connect', { room: '50001' });
      assert.deepEqual(seenCookies, [savedCookie]);
      assert.equal(shell.savedCookies.length, 0);

      const allRaw = JSON.stringify(consoleClient.pushes);
      assert.equal(allRaw.includes('hangCookieValue12345'), false);
      assert.equal(allRaw.includes('hangCsrf999'), false);
      assert.equal(allRaw.includes('SESSDATA'), false);
    } finally {
      await consoleClient?.close();
      await core?.close();
      await env.cleanup();
    }
  });

  test('后台登录检查网络失败：保留登录并按 30 秒最多重查 5 次，重查成功推名字，耗尽后 room.connect 补查', async () => {
    const flushAsync = () => new Promise<void>((r) => setImmediate(r));

    // 子场景 A：前 2 次网络报错，第 3 次（第 2 次重查）成功并推送名字
    {
      const env = await createTempEnv();
      const clock = createFakeClock();
      const savedCookie = 'SESSDATA=retrySecretAAA111; bili_jct=retryCsrfBBB222';
      let calls = 0;
      const shell = makeFakeShell({
        async loadCookie() {
          return savedCookie;
        },
      });
      let core: Core | null = null;
      let consoleClient: ConsoleClient | null = null;

      try {
        core = await createCore(
          { dataDir: env.dataDir, webDir: env.webDir, shell, port: 0 },
          {
            ...makeIdleDeps(),
            clock,
            getUser: async () => {
              calls += 1;
              if (calls <= 2) {
                throw new Error(`网络超时 ${savedCookie}`);
              }
              return { uid: '10', name: '重查恢复小号' };
            },
          },
        );

        consoleClient = await connectConsole(core.port, core.token);
        await flushAsync();
        const initLinks = consoleClient.initial[5];
        assert.equal(initLinks.type, 'links');
        assert.equal(initLinks.links.room.login, true);
        assert.equal(initLinks.links.room.user, '');
        assert.equal(calls, 1);
        assert.equal(shell.savedCookies.length, 0);

        // 不到 30 秒不会触发重查
        clock.advance(29_999);
        await flushAsync();
        assert.equal(calls, 1);

        // 满 30 秒触发第 1 次重查（仍失败），登录状态保留
        clock.advance(1);
        await flushAsync();
        assert.equal(calls, 2);
        assert.equal(shell.savedCookies.length, 0);

        // 再过 30 秒触发第 2 次重查成功，推送带名字的 links
        const namedWait = consoleClient.waitPush(
          'links',
          (m) => m.links.room.login === true && m.links.room.user === '重查恢复小号',
        );
        clock.advance(30_000);
        const named = await namedWait;
        assert.equal(calls, 3);
        assert.equal(named.links.room.user, '重查恢复小号');

        // 成功后不再重查
        clock.advance(120_000);
        await flushAsync();
        assert.equal(calls, 3);

        const allRaw = JSON.stringify(consoleClient.pushes);
        assert.equal(allRaw.includes('retrySecretAAA111'), false);
        assert.equal(allRaw.includes('SESSDATA'), false);
      } finally {
        await consoleClient?.close();
        await core?.close();
        await env.cleanup();
      }
    }

    // 子场景 B：初始 + 5 次重查全失败后停止定时重查，随后 room.connect 成功时补查一次名字
    {
      const env = await createTempEnv();
      const clock = createFakeClock();
      const savedCookie = 'SESSDATA=exhaustSecretCCC333';
      const connectCookies: string[] = [];
      let calls = 0;
      const shell = makeFakeShell({
        async loadCookie() {
          return savedCookie;
        },
      });
      let core: Core | null = null;
      let consoleClient: ConsoleClient | null = null;

      try {
        core = await createCore(
          { dataDir: env.dataDir, webDir: env.webDir, shell, port: 0 },
          {
            clock,
            createRoom(ev) {
              return {
                async connect(_room, c) {
                  connectCookies.push(c);
                  ev.state('on', '', '补查房间');
                },
                disconnect() {
                  ev.state('off', '', '');
                },
              };
            },
            getRoomGifts: async () => [],
            getUser: async () => {
              calls += 1;
              if (calls <= 6) throw new Error('网络断开了');
              return { uid: '11', name: '开播补查小号' };
            },
          },
        );

        consoleClient = await connectConsole(core.port, core.token);
        await flushAsync();
        assert.equal(calls, 1);

        // 连续推进 5 次 30 秒：共查 1 + 5 = 6 次
        for (let i = 0; i < 5; i += 1) {
          clock.advance(30_000);
          await flushAsync();
        }
        assert.equal(calls, 6);

        // 超过 5 次后不再自动重查，且登录态和 cookie 依然保留
        clock.advance(120_000);
        await flushAsync();
        assert.equal(calls, 6);
        assert.equal(shell.savedCookies.length, 0);

        // 用户 room.connect 成功后补查一次名字并推送
        const supplementWait = consoleClient.waitPush(
          'links',
          (m) => m.links.room.login === true && m.links.room.user === '开播补查小号',
        );
        await consoleClient.call('room.connect', { room: '50002' });
        await supplementWait;
        assert.equal(calls, 7);
        assert.deepEqual(connectCookies, [savedCookie]);

        // 已经拿到名字后，再换房间不再重复查
        await consoleClient.call('room.connect', { room: '50003' });
        await flushAsync();
        assert.equal(calls, 7);
      } finally {
        await consoleClient?.close();
        await core?.close();
        await env.cleanup();
      }
    }
  });

  test('后台登录检查返回 null：清掉登录状态与已存 cookie 并推送 links，不打断正在连着的直播间', async () => {
    const env = await createTempEnv();
    const savedCookie = 'SESSDATA=expiredSecretDDD444';
    let resolveUser!: (v: { uid: string; name: string } | null) => void;
    let disconnectCalls = 0;

    const shell = makeFakeShell({
      async loadCookie() {
        return savedCookie;
      },
    });
    let core: Core | null = null;
    let consoleClient: ConsoleClient | null = null;

    try {
      core = await createCore(
        { dataDir: env.dataDir, webDir: env.webDir, shell, port: 0 },
        {
          createRoom(ev) {
            return {
              async connect() {
                ev.state('on', '', '连着的房间');
              },
              disconnect() {
                disconnectCalls += 1;
                ev.state('off', '', '');
              },
            };
          },
          getRoomGifts: async () => [],
          getUser: () =>
            new Promise((resolve) => {
              resolveUser = resolve;
            }),
        },
      );

      consoleClient = await connectConsole(core.port, core.token);
      await consoleClient.call('room.connect', { room: '50004' });

      const clearedWait = consoleClient.waitPush(
        'links',
        (m) => m.links.room.login === false && m.links.room.user === '',
      );
      resolveUser(null);
      const cleared = await clearedWait;

      // 登录态与本地 cookie 已清掉，但没有打断直播间连接
      assert.equal(cleared.links.room.login, false);
      assert.equal(cleared.links.room.user, '');
      assert.equal(cleared.links.room.state, 'on');
      assert.equal(disconnectCalls, 0);
      assert.equal(shell.savedCookies.at(-1), '');
    } finally {
      await consoleClient?.close();
      await core?.close();
      await env.cleanup();
    }
  });

  test('检查期间用户重新扫码或退出登录，旧检查结果作废不覆盖新状态', async () => {
    const flushAsync = () => new Promise<void>((r) => setImmediate(r));

    // 子场景 A：重新扫码登录后，旧检查无论返回旧名字还是返回 null 都作废
    for (const staleResult of [{ uid: '1', name: '旧账号' }, null] as const) {
      const env = await createTempEnv();
      const oldCookie = 'SESSDATA=oldCookieEEE555';
      const newCookie = 'SESSDATA=newCookieFFF666';
      let resolveOld!: (v: { uid: string; name: string } | null) => void;

      const shell = makeFakeShell({
        async loadCookie() {
          return oldCookie;
        },
        async login() {
          return newCookie;
        },
      });
      let core: Core | null = null;
      let c1: ConsoleClient | null = null;
      let c2: ConsoleClient | null = null;

      try {
        core = await createCore(
          { dataDir: env.dataDir, webDir: env.webDir, shell, port: 0 },
          {
            ...makeIdleDeps(),
            getUser: (c) => {
              if (c === oldCookie) {
                return new Promise((resolve) => {
                  resolveOld = resolve;
                });
              }
              return Promise.resolve({ uid: '2', name: '新扫码账号' });
            },
          },
        );

        c1 = await connectConsole(core.port, core.token);
        const reloginWait = c1.waitPush(
          'links',
          (m) => m.links.room.login === true && m.links.room.user === '新扫码账号',
        );
        await c1.call('room.login', {});
        await reloginWait;

        // 旧请求此时才返回：必须完全作废
        resolveOld(staleResult);
        await flushAsync();

        c2 = await connectConsole(core.port, core.token);
        const curLinks = c2.initial[5];
        assert.equal(curLinks.type, 'links');
        assert.equal(curLinks.links.room.login, true);
        assert.equal(curLinks.links.room.user, '新扫码账号');
        assert.deepEqual(shell.savedCookies, [newCookie]);
      } finally {
        await c1?.close();
        await c2?.close();
        await core?.close();
        await env.cleanup();
      }
    }

    // 子场景 B：退出登录后，旧检查返回用户信息也必须作废
    {
      const env = await createTempEnv();
      const oldCookie = 'SESSDATA=logoutOldGGG777';
      let resolveOld!: (v: { uid: string; name: string } | null) => void;

      const shell = makeFakeShell({
        async loadCookie() {
          return oldCookie;
        },
      });
      let core: Core | null = null;
      let c1: ConsoleClient | null = null;
      let c2: ConsoleClient | null = null;

      try {
        core = await createCore(
          { dataDir: env.dataDir, webDir: env.webDir, shell, port: 0 },
          {
            ...makeIdleDeps(),
            getUser: () =>
              new Promise((resolve) => {
                resolveOld = resolve;
              }),
          },
        );

        c1 = await connectConsole(core.port, core.token);
        await c1.call('room.logout', {});

        resolveOld({ uid: '1', name: '旧账号' });
        await flushAsync();

        c2 = await connectConsole(core.port, core.token);
        const curLinks = c2.initial[5];
        assert.equal(curLinks.type, 'links');
        assert.equal(curLinks.links.room.login, false);
        assert.equal(curLinks.links.room.user, '');
      } finally {
        await c1?.close();
        await c2?.close();
        await core?.close();
        await env.cleanup();
      }
    }
  });

  test('close() 后清掉重查定时器不再重查，进行中的旧检查结果也作废', async () => {
    const flushAsync = () => new Promise<void>((r) => setImmediate(r));

    // 子场景 A：已有等待中的 30 秒重查定时器，close() 后不再触发
    {
      const env = await createTempEnv();
      const clock = createFakeClock();
      let calls = 0;
      const shell = makeFakeShell({
        async loadCookie() {
          return 'SESSDATA=closeTimerHHH888';
        },
      });

      try {
        const core = await createCore(
          { dataDir: env.dataDir, webDir: env.webDir, shell, port: 0 },
          {
            ...makeIdleDeps(),
            clock,
            getUser: async () => {
              calls += 1;
              throw new Error('网络失败');
            },
          },
        );
        await flushAsync();
        assert.equal(calls, 1);

        await core.close();
        clock.advance(300_000);
        await flushAsync();
        assert.equal(calls, 1);
      } finally {
        await env.cleanup();
      }
    }

    // 子场景 B：getUser 进行中调用 close()，随后返回 null 或抛错都不再写 cookie 也不再定时重查
    {
      const env = await createTempEnv();
      const clock = createFakeClock();
      let calls = 0;
      let resolvePending!: (v: { uid: string; name: string } | null) => void;
      const shell = makeFakeShell({
        async loadCookie() {
          return 'SESSDATA=closePendingIII999';
        },
      });

      try {
        const core = await createCore(
          { dataDir: env.dataDir, webDir: env.webDir, shell, port: 0 },
          {
            ...makeIdleDeps(),
            clock,
            getUser: () => {
              calls += 1;
              return new Promise((resolve) => {
                resolvePending = resolve;
              });
            },
          },
        );
        assert.equal(calls, 1);

        await core.close();
        resolvePending(null);
        await flushAsync();
        clock.advance(60_000);
        await flushAsync();

        assert.equal(calls, 1);
        assert.equal(shell.savedCookies.length, 0);
      } finally {
        await env.cleanup();
      }
    }
  });

  test('新手教程：独立练习工程、开播拒绝、重复 start、没练习时 end、原工程与设置逐字不变', async () => {
    const env = await createTempEnv();
    const clock = createFakeClock();
    const shell = makeFakeShell();
    let core: Core | null = null;
    let c1: ConsoleClient | null = null;

    try {
      core = await createCore(
        { dataDir: env.dataDir, webDir: env.webDir, shell, port: 0 },
        { ...makeIdleDeps(), clock },
      );

      c1 = await connectConsole(core.port, core.token);
      const initApp = c1.initial[1] as Extract<ConsolePush, { type: 'app' }>;
      const initProj = (c1.initial[3] as Extract<ConsolePush, { type: 'project' }>).project;
      assert.equal(initApp.app.set.guided, false);
      assert.equal(initApp.app.guiding, false);

      // 1. 没在练习时调 guide.end：不报错，只记下 guided=true
      const guidedWait = c1.waitPush('app', (m) => m.app.set.guided === true);
      await c1.call('guide.end', {});
      const afterSkipApp = await guidedWait;
      assert.equal(afterSkipApp.app.set.guided, true);
      assert.equal(afterSkipApp.app.guiding, false);

      // 给原工程写入自定义设置、外观和进度，并落盘
      await c1.call('app.set', { theme: 'dark', room: '88888' });
      await c1.call('project.patch', {
        title: '主播正式剧情',
        look: { ...initProj.look, name: '正式角色', barColor: '#123456' },
      });
      await c1.call('run.start', {});
      await c1.call('run.aff', { set: 42 });
      // 开播中调用 guide.start 必须拒绝
      const blocked: Reply = await c1.callRaw('guide.start', {});
      assert.equal(blocked.ok, false);
      assert.equal(blocked.error, '先停止直播，再开始练习');

      // 弹一次卡片走完一步进度，让 path / done 非空，再停止直播并等 300ms 合并落盘
      await c1.call('run.pop', { card: 'a' });
      await c1.call('run.pick', { side: 1 });
      clock.advance(5000);
      await c1.call('run.stop', {});
      // 让 store 的 300ms 真实定时器落盘
      await new Promise<void>((r) => setTimeout(r, 400));

      const origFilePath = join(env.dataDir, 'projects', `${initProj.id}.json`);
      const settingsFilePath = join(env.dataDir, 'settings.json');
      const origProjDiskBefore = await readFile(origFilePath, 'utf8');
      const settingsDiskBefore = await readFile(settingsFilePath, 'utf8');

      const cSnapBefore = await connectConsole(core.port, core.token);
      const runBefore = (cSnapBefore.initial[4] as Extract<ConsolePush, { type: 'run' }>).run;
      await cSnapBefore.close();
      assert.equal(runBefore.aff, 47);
      assert.deepStrictEqual(runBefore.path, [{ card: 'a', option: 0 }]);

      // 先开模拟观众，确认 guide.start 会先把它停掉
      await c1.call('sim.start', { speed: 5 });

      // 2. guide.start 进入练习
      const guideAppWait = c1.waitPush('app', (m) => m.app.guiding === true);
      const guideProjWait = c1.waitPush('project', (m) => m.project.title === '新手练习');
      await c1.call('guide.start', {});
      const guideApp = await guideAppWait;
      const guideProj = (await guideProjWait).project;
      assert.equal(guideApp.app.guiding, true);
      assert.equal(guideProj.title, '新手练习');
      assert.equal(guideProj.vote.seconds, 20);
      assert.equal(guideProj.gift.table.length, 2);

      // 模拟观众被先停掉，且工程列表不含练习工程
      const cCheck = await connectConsole(core.port, core.token);
      const listDuringGuide = (cCheck.initial[2] as Extract<ConsolePush, { type: 'list' }>).list;
      const linksDuringGuide = (cCheck.initial[5] as Extract<ConsolePush, { type: 'links' }>).links;
      await cCheck.close();
      assert.equal(linksDuringGuide.sim, false);
      assert.equal(listDuringGuide.some((p) => p.id === guideProj.id || p.title === '新手练习'), false);

      // 练习工程不能被导出
      const expRes: Reply = await c1.callRaw('project.export', { id: guideProj.id, kind: 'project' });
      assert.equal(expRes.ok, false);

      // 在练习工程里做各种修改与操作
      await c1.call('project.patch', {
        title: '被改过的练习',
        look: { ...guideProj.look, name: '练习角色' },
      });
      await c1.call('run.start', {});
      await c1.call('run.aff', { set: 80 });
      await c1.call('sim.start', { speed: 5 });

      // 3. 重复 guide.start：从头来一份全新练习工程，且仍记住原工程
      const restartGuideWait = c1.waitPush(
        'project',
        (m) => m.project.title === '新手练习' && m.project.id !== guideProj.id,
      );
      await c1.call('guide.start', {});
      const guideProj2 = (await restartGuideWait).project;
      assert.equal(guideProj2.title, '新手练习');
      assert.equal(guideProj2.progress.aff, 10);
      await c1.call('sim.start', { speed: 5 });
      await c1.call('run.pop', { card: 'a' });

      // 4. guide.end 结束练习：停投票和模拟观众、删练习工程、打开原工程
      const endAppWait = c1.waitPush('app', (m) => m.app.guiding === false);
      const backProjWait = c1.waitPush('project', (m) => m.project.id === initProj.id);
      const backRunWait = c1.waitPush('run', (m) => m.run.aff === 47 && m.run.vote === null);
      await c1.call('guide.end', {});
      await endAppWait;
      const backProj = (await backProjWait).project;
      const backRun = (await backRunWait).run;

      assert.equal(backProj.id, initProj.id);
      assert.equal(backProj.title, '主播正式剧情');
      assert.equal(backRun.on, false);
      assert.equal(backRun.vote, null);
      assert.equal(backRun.aff, 47);
      assert.deepStrictEqual(backRun.path, [{ card: 'a', option: 0 }]);

      // 模拟观众已停、工程列表仍无练习工程
      const cAfter = await connectConsole(core.port, core.token);
      assert.equal((cAfter.initial[5] as Extract<ConsolePush, { type: 'links' }>).links.sim, false);
      assert.equal(
        (cAfter.initial[2] as Extract<ConsolePush, { type: 'list' }>).list.some(
          (p) => p.title === '新手练习',
        ),
        false,
      );
      await cAfter.close();

      // 练习前后磁盘上的用户工程文件与设置文件逐字相同
      await new Promise<void>((r) => setTimeout(r, 400));
      const origProjDiskAfter = await readFile(origFilePath, 'utf8');
      const settingsDiskAfter = await readFile(settingsFilePath, 'utf8');
      assert.equal(origProjDiskAfter, origProjDiskBefore);
      assert.equal(settingsDiskAfter, settingsDiskBefore);
    } finally {
      await c1?.close();
      await core?.close();
      await env.cleanup();
    }
  });

  test('新手教程：真实弹幕礼物不进练习，直播间不断开，外部 OBS 保持原工程空闲而中控台预览照常更新', async () => {
    const env = await createTempEnv();
    const clock = createFakeClock();
    const shell = makeFakeShell();
    let roomEvents: RoomEvents | null = null;
    let disconnectCount = 0;
    let core: Core | null = null;
    let c1: ConsoleClient | null = null;
    let obs: OverlayClient | null = null;
    let obsLate: OverlayClient | null = null;

    try {
      core = await createCore(
        { dataDir: env.dataDir, webDir: env.webDir, shell, port: 0 },
        {
          ...makeIdleDeps(),
          clock,
          createRoom: (events) => {
            roomEvents = events;
            return {
              async connect(roomId) {
                events.state('on', '', `直播间 ${roomId}`);
              },
              disconnect() {
                disconnectCount += 1;
              },
            };
          },
        },
      );

      c1 = await connectConsole(core.port, core.token);
      const origProj = (c1.initial[3] as Extract<ConsolePush, { type: 'project' }>).project;
      await c1.call('project.patch', {
        look: { ...origProj.look, name: '原角色名' },
      });
      await c1.call('run.aff', { set: 33 });
      await c1.call('room.connect', { room: '66666' });

      obs = await connectOverlay(core.port);
      const obsInit = obs.pushes[0];
      assert.equal(obsInit?.type, 'overlay');
      assert.equal(obsInit.overlay.look.name, '原角色名');
      assert.equal(obsInit.overlay.aff, 33);
      assert.equal(obsInit.overlay.vote, null);
      const obsCountBefore = obs.pushes.length;

      // 进入练习
      await c1.call('guide.start', {});
      assert.equal(disconnectCount, 0);

      // 练习期间新连进来的外部 OBS 也看到原工程空闲状态
      obsLate = await connectOverlay(core.port);
      const obsLateInit = obsLate.pushes[0];
      assert.equal(obsLateInit?.type, 'overlay');
      assert.equal(obsLateInit.overlay.look.name, '原角色名');
      assert.equal(obsLateInit.overlay.aff, 33);
      assert.equal(obsLateInit.overlay.vote, null);

      // 练习里改外观、开播、弹投票进入 vote 阶段
      const practiceProj = (
        await connectConsole(core.port, core.token).then(async (tmp) => {
          const p = (tmp.initial[3] as Extract<ConsolePush, { type: 'project' }>).project;
          await tmp.close();
          return p;
        })
      );
      const consoleOvWait = c1.waitPush(
        'overlay',
        (m) => m.overlay.look.name === '练习临时名',
      );
      await c1.call('project.patch', {
        look: { ...practiceProj.look, name: '练习临时名' },
      });
      // 中控台小预览照常显示练习内容
      await consoleOvWait;

      const voteWait = c1.waitPush('run', (m) => m.run.vote?.phase === 'vote');
      await c1.call('run.pop', { card: 'a' });
      clock.advance(1000);
      await voteWait;

      // 直播间收到真实弹幕和真实礼物 -> 不能进练习投票
      roomEvents!.event({ kind: 'chat', uid: 'real-1', name: '真观众', text: '1', sim: false });
      roomEvents!.event({
        kind: 'gift',
        uid: 'real-1',
        name: '真观众',
        tid: 'rt-1',
        gift: 'guide-g1',
        giftName: '小花花',
        count: 2,
        box: '',
        sim: false,
      });
      clock.advance(200);

      // 模拟观众发 1 -> 练习投票正常计票
      const simVoteWait = c1.waitPush('run', (m) => m.run.vote?.votes[0] === 1);
      await c1.call('sim.say', { side: 1 });
      clock.advance(200);
      const afterSim = await simVoteWait;
      assert.deepStrictEqual(afterSim.run.vote?.votes, [1, 0]);
      assert.equal(afterSim.run.vote?.people, 1);

      // 整个练习期间，外部 OBS 绝不出现练习内容（无投票、无练习名字、无练习 fx）
      for (const msg of [...obs.pushes.slice(obsCountBefore), ...obsLate.pushes]) {
        assert.notEqual(msg.type, 'fx');
        if (msg.type === 'overlay') {
          assert.equal(msg.overlay.vote, null);
          assert.equal(msg.overlay.look.name, '原角色名');
          assert.equal(msg.overlay.aff, 33);
        }
      }

      // 结束练习后直播间依然连着且没断过，外部 OBS 恢复推送原工程状态
      const obsBeforeEnd = obs.pushes.length;
      await c1.call('guide.end', {});
      const deadline = Date.now() + 2000;
      while (obs.pushes.length <= obsBeforeEnd && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 10));
      }
      const restored = obs.pushes.at(-1);
      assert.equal(restored?.type, 'overlay');
      assert.equal(restored.overlay.look.name, '原角色名');
      assert.equal(restored.overlay.aff, 33);
      assert.equal(disconnectCount, 0);
    } finally {
      await obsLate?.close();
      await obs?.close();
      await c1?.close();
      await core?.close();
      await env.cleanup();
    }
  });

  test('新手教程：练习中途关掉软件/崩溃后重启自动清理，回到原工程且不丢内容', async () => {
    const env = await createTempEnv();
    const shell = makeFakeShell();
    let core1: Core | null = null;
    let core2: Core | null = null;
    let c1: ConsoleClient | null = null;
    let c2: ConsoleClient | null = null;

    try {
      core1 = await createCore(
        { dataDir: env.dataDir, webDir: env.webDir, shell, port: 0 },
        makeIdleDeps(),
      );
      c1 = await connectConsole(core1.port, core1.token);
      const origProj = (c1.initial[3] as Extract<ConsolePush, { type: 'project' }>).project;
      await c1.call('project.patch', {
        title: '重要原工程',
        look: { ...origProj.look, name: '原角色' },
      });
      await c1.call('run.aff', { set: 28 });
      await new Promise<void>((r) => setTimeout(r, 400));

      const origFile = join(env.dataDir, 'projects', `${origProj.id}.json`);
      const settingsFile = join(env.dataDir, 'settings.json');
      const origBefore = await readFile(origFile, 'utf8');
      const setBefore = await readFile(settingsFile, 'utf8');

      // 开始练习并在练习里大改一通，但不调用 guide.end，直接关闭模拟崩溃
      await c1.call('guide.start', {});
      await c1.call('run.start', {});
      await c1.call('run.aff', { set: 99 });
      await c1.close();
      c1 = null;
      await core1.close();
      core1 = null;

      // 重新启动
      core2 = await createCore(
        { dataDir: env.dataDir, webDir: env.webDir, shell, port: 0 },
        makeIdleDeps(),
      );
      c2 = await connectConsole(core2.port, core2.token);
      const app2 = (c2.initial[1] as Extract<ConsolePush, { type: 'app' }>).app;
      const list2 = (c2.initial[2] as Extract<ConsolePush, { type: 'list' }>).list;
      const proj2 = (c2.initial[3] as Extract<ConsolePush, { type: 'project' }>).project;
      const run2 = (c2.initial[4] as Extract<ConsolePush, { type: 'run' }>).run;

      assert.equal(app2.guiding, false);
      assert.equal(app2.set.guided, false);
      assert.equal(proj2.id, origProj.id);
      assert.equal(proj2.title, '重要原工程');
      assert.equal(proj2.look.name, '原角色');
      assert.equal(run2.aff, 28);
      assert.equal(list2.length, 1);
      assert.equal(list2[0].id, origProj.id);

      const diskFiles = (await readdir(join(env.dataDir, 'projects'))).filter((f) => f.endsWith('.json'));
      assert.deepStrictEqual(diskFiles, [`${origProj.id}.json`]);
      assert.equal(await readFile(origFile, 'utf8'), origBefore);
      assert.equal(await readFile(settingsFile, 'utf8'), setBefore);
    } finally {
      await c1?.close();
      await c2?.close();
      await core1?.close();
      await core2?.close();
      await env.cleanup();
    }
  });

  test('日志系统事件、坏礼物消息每分钟限频且不含内容、log.clear、导出与存档不含日志、新手练习前后日志恢复', async () => {
    const env = await createTempEnv();
    let clockNow = 1_700_000_000_000;
    const clock = {
      now: () => clockNow,
      setTimeout: (f: () => void, ms: number) => setTimeout(f, ms),
      clearTimeout: (id: unknown) => clearTimeout(id as ReturnType<typeof setTimeout>),
    };
    const secretCookie = 'SESSDATA=secretLogCookie888; bili_jct=secretJct888';
    const shell = makeFakeShell({
      async login() {
        return secretCookie;
      },
    });
    let roomEvents: RoomEvents | null = null;
    let core: Core | null = null;
    let client: ConsoleClient | null = null;

    try {
      core = await createCore(
        { dataDir: env.dataDir, webDir: env.webDir, shell, port: 0 },
        {
          clock,
          createRoom: (ev) => {
            roomEvents = ev;
            return {
              async connect() {
                ev.state('on', '', '测试房间');
              },
              disconnect() {
                ev.state('off', '', '');
              },
            };
          },
          getRoomGifts: async () => [],
          getUser: async () => ({ uid: '100', name: '测试小号' }),
        },
      );

      client = await connectConsole(core.port, core.token);
      const initProject = (client.initial[3] as Extract<ConsolePush, { type: 'project' }>).project;

      // 登录、连直播间、重连、恢复、退出登录 -> 都有 sys 日志且绝不泄露 cookie
      await client.call('room.login', {});
      await client.call('room.connect', { room: '123456' });
      roomEvents!.state('retry', '连不上，正在重试', '测试房间');
      roomEvents!.state('on', '', '测试房间');
      await client.call('room.disconnect', {});
      await client.call('room.logout', {});

      // 坏礼物消息：每分钟最多记一条，只写消息名不写内容
      roomEvents!.badGift?.('SEND_GIFT_V2');
      clockNow += 30_000;
      roomEvents!.badGift?.('SEND_GIFT_V2');
      clockNow += 31_000;
      roomEvents!.badGift?.('SEND_GIFT');

      // 收集目前所有日志（重新连一个新客户端拿 snapshot 最直接）
      const snapClient1 = await connectConsole(core.port, core.token);
      const logs1 = (snapClient1.initial[6] as Extract<ConsolePush, { type: 'log' }>).items;
      await snapClient1.close();

      const texts1 = logs1.map((l) => l.text);
      assert.ok(texts1.some((t) => t.includes('已登录：测试小号')));
      assert.ok(texts1.some((t) => t.includes('直播间已连上')));
      assert.ok(texts1.some((t) => t.includes('正在重连')));
      assert.ok(texts1.some((t) => t.includes('直播间已断开')));
      assert.ok(texts1.some((t) => t.includes('已退出登录')));
      const badGiftLogs = texts1.filter((t) => t.includes('收到一条看不懂的礼物消息'));
      assert.equal(badGiftLogs.length, 2);
      assert.ok(badGiftLogs.some((t) => t.includes('SEND_GIFT_V2')));
      assert.ok(badGiftLogs.some((t) => t.includes('SEND_GIFT')));

      const allLogJson = JSON.stringify(logs1);
      assert.equal(allLogJson.includes('secretLogCookie888'), false);
      assert.equal(allLogJson.includes('SESSDATA'), false);

      // 导出与磁盘存档里绝不含日志字段或日志文案
      const exportedProj = await client.call('project.export', { id: initProject.id, kind: 'project' });
      const exportedTpl = await client.call('project.export', { id: initProject.id, kind: 'template' });
      assert.equal(exportedProj.text.includes('收到一条看不懂的礼物消息'), false);
      assert.equal(exportedProj.text.includes('"affNow"'), false);
      assert.equal(exportedTpl.text.includes('收到一条看不懂的礼物消息'), false);

      const diskProj = await readFile(join(env.dataDir, 'projects', `${initProject.id}.json`), 'utf8');
      const diskSet = await readFile(join(env.dataDir, 'settings.json'), 'utf8');
      assert.equal(diskProj.includes('收到一条看不懂的礼物消息'), false);
      assert.equal(diskSet.includes('收到一条看不懂的礼物消息'), false);

      // 新手练习：进入练习清空练习日志，练习里产生的新日志结束后清掉并恢复原来的日志
      const preGuideLogs = structuredClone(logs1);
      await client.call('guide.start', {});
      await client.call('run.start', {});
      await client.call('run.aff', { add: 5 });

      const duringClient = await connectConsole(core.port, core.token);
      const duringLogs = (duringClient.initial[6] as Extract<ConsolePush, { type: 'log' }>).items;
      await duringClient.close();
      assert.equal(duringLogs.some((l) => l.text.includes('已登录：测试小号')), false);
      assert.ok(duringLogs.some((l) => l.text.includes('手动改好感')));

      await client.call('guide.end', {});
      const afterGuideClient = await connectConsole(core.port, core.token);
      const afterGuideLogs = (afterGuideClient.initial[6] as Extract<ConsolePush, { type: 'log' }>).items;
      await afterGuideClient.close();
      assert.deepStrictEqual(afterGuideLogs, preGuideLogs);

      // log.clear 只清日志，不影响当前投票票数和好感
      await client.call('run.start', {});
      const askCard = initProject.story.cards.find((c) => c.kind === 'ask')!;
      await client.call('run.pop', { card: askCard.id });
      const voteReady = client.waitPush('run', (m) => m.run.vote?.phase === 'vote');
      await voteReady;
      await client.call('sim.say', { side: 1 });
      const resetPush = client.waitPush('log', (m) => m.reset && m.items.length === 0);
      await client.call('log.clear', {});
      await resetPush;

      const afterClearClient = await connectConsole(core.port, core.token);
      const afterClearRun = (afterClearClient.initial[4] as Extract<ConsolePush, { type: 'run' }>).run;
      const afterClearLogs = (afterClearClient.initial[6] as Extract<ConsolePush, { type: 'log' }>).items;
      await afterClearClient.close();
      assert.deepStrictEqual(afterClearLogs, []);
      assert.deepStrictEqual(afterClearRun.vote?.votes, [1, 0]);
    } finally {
      await client?.close();
      await core?.close();
      await env.cleanup();
    }
  });

  test('收包计数规则：重复 tid、模拟不计、主动重连清零、自动重连不清零、断开保留、推送每秒限频、练习不受影响、导出不含计数', async () => {
    const env = await createTempEnv();
    let clockNow = 1_700_000_000_000;
    let nextTimerId = 1;
    const timers = new Map<number, { at: number; fn: () => void }>();
    const fakeClock: Clock = {
      now: () => clockNow,
      setTimeout: (fn, ms) => {
        const id = nextTimerId++;
        timers.set(id, { at: clockNow + Math.max(0, ms), fn });
        return id;
      },
      clearTimeout: (id) => {
        if (typeof id === 'number') timers.delete(id);
      },
    };
    const advanceClock = (ms: number) => {
      const target = clockNow + ms;
      while (true) {
        let nextId: number | null = null;
        let nextAt = Infinity;
        for (const [id, t] of timers.entries()) {
          if (t.at <= target && t.at < nextAt) {
            nextAt = t.at;
            nextId = id;
          }
        }
        if (nextId === null) break;
        const task = timers.get(nextId)!;
        timers.delete(nextId);
        clockNow = task.at;
        task.fn();
      }
      clockNow = target;
    };

    const shell = makeFakeShell();
    let roomEvents: RoomEvents | null = null;
    let failNextConnect = true;
    let core: Core | null = null;
    let client: ConsoleClient | null = null;

    try {
      core = await createCore(
        { dataDir: env.dataDir, webDir: env.webDir, shell, port: 0 },
        {
          clock: fakeClock,
          createRoom: (ev) => {
            roomEvents = ev;
            return {
              async connect() {
                if (failNextConnect) {
                  failNextConnect = false;
                  throw new Error('没有这个直播间');
                }
                ev.state('on', '', '测试房间', true);
              },
              disconnect() {
                ev.state('off', '', '');
              },
            };
          },
          getRoomGifts: async () => [],
          getUser: async () => null,
        },
      );

      client = await connectConsole(core.port, core.token);
      const initProject = (client.initial[3] as Extract<ConsolePush, { type: 'project' }>).project;
      const initLinks = (client.initial[5] as Extract<ConsolePush, { type: 'links' }>).links;
      assert.equal(initLinks.room.seen, undefined);

      // 首次连接失败：还没连上过，仍不出现 seen
      await assert.rejects(() => client!.call('room.connect', { room: '999999' }), /没有这个直播间/);
      const snapFail = await connectConsole(core.port, core.token);
      const linksAfterFail = (snapFail.initial[5] as Extract<ConsolePush, { type: 'links' }>).links;
      await snapFail.close();
      assert.equal(linksAfterFail.room.seen, undefined);

      // 首次连上：清零为 0/0
      const onLinksP = client.waitPush('links', (m) => m.links.room.state === 'on');
      await client.call('room.connect', { room: '123456' });
      const onLinks = await onLinksP;
      assert.deepStrictEqual(onLinks.links.room.seen, { chat: 0, gift: 0 });

      // 不论有没有投票、是不是 1/2、有没有设置都计入；重复 tid 的礼物不重复计；空 tid 每次都计
      advanceClock(1500);
      roomEvents!.event({ kind: 'chat', uid: 'u1', name: '甲', text: '主播好', sim: false });
      roomEvents!.event({ kind: 'chat', uid: 'u2', name: '乙', text: '1', sim: false });
      roomEvents!.event({
        kind: 'gift',
        uid: 'u1',
        name: '甲',
        tid: 'tid-dup',
        gift: '9999',
        giftName: '未设置礼物',
        count: 1,
        box: '',
        sim: false,
      });
      roomEvents!.event({
        kind: 'gift',
        uid: 'u1',
        name: '甲',
        tid: 'tid-dup',
        gift: '9999',
        giftName: '未设置礼物',
        count: 1,
        box: '',
        sim: false,
      });
      roomEvents!.event({
        kind: 'gift',
        uid: 'u2',
        name: '乙',
        tid: 'tid-2',
        gift: '8888',
        giftName: '小花',
        count: 3,
        box: '',
        sim: false,
      });
      roomEvents!.event({
        kind: 'gift',
        uid: 'u3',
        name: '丙',
        tid: '',
        gift: '8888',
        giftName: '小花',
        count: 1,
        box: '',
        sim: false,
      });
      roomEvents!.event({
        kind: 'gift',
        uid: 'u3',
        name: '丙',
        tid: '',
        gift: '8888',
        giftName: '小花',
        count: 1,
        box: '',
        sim: false,
      });

      // 模拟弹幕和模拟礼物不算进真实计数
      await client.call('sim.say', { side: 1 });
      await client.call('sim.gift', { gift: '9999', count: 2 });

      const countWait = client.waitPush(
        'links',
        (m) => m.links.room.seen?.chat === 2 && m.links.room.seen?.gift === 4,
      );
      advanceClock(1000);
      await countWait;

      // 推送限频：100ms 内涌入 25 条真实弹幕，最多每秒推一次
      advanceClock(2000);
      const beforeIdx = client.pushes.length;
      const firstPush = client.waitPush('links', (m) => m.links.room.seen?.chat === 3);
      for (let i = 0; i < 25; i++) {
        roomEvents!.event({ kind: 'chat', uid: `storm-${i}`, name: '观众', text: '666', sim: false });
        advanceClock(4);
      }
      await firstPush;
      await new Promise<void>((r) => setTimeout(r, 30));
      const midLinkPushes = client.pushes.slice(beforeIdx).filter((p) => p.type === 'links');
      assert.equal(midLinkPushes.length, 1);

      const finalPush = client.waitPush('links', (m) => m.links.room.seen?.chat === 27);
      advanceClock(1000);
      await finalPush;
      const totalLinkPushes = client.pushes.slice(beforeIdx).filter((p) => p.type === 'links');
      assert.equal(totalLinkPushes.length, 2);

      // 自动重连（retry -> on）不清零
      roomEvents!.state('retry', '连不上，正在重试', '测试房间', true);
      const retryBackP = client.waitPush('links', (m) => m.links.room.state === 'on');
      roomEvents!.state('on', '', '测试房间', true);
      const retryBack = await retryBackP;
      assert.deepStrictEqual(retryBack.links.room.seen, { chat: 27, gift: 4 });

      // 新手练习期间不受模拟或真实消息影响
      await client.call('guide.start', {});
      await client.call('sim.say', { side: 1 });
      roomEvents!.event({ kind: 'chat', uid: 'u9', name: '路人', text: '1', sim: false });
      await client.call('guide.end', {});
      const snapAfterGuide = await connectConsole(core.port, core.token);
      const linksAfterGuide = (snapAfterGuide.initial[5] as Extract<ConsolePush, { type: 'links' }>).links;
      await snapAfterGuide.close();
      assert.deepStrictEqual(linksAfterGuide.room.seen, { chat: 27, gift: 4 });

      // 断开后保留显示
      const offP = client.waitPush('links', (m) => m.links.room.state === 'off');
      await client.call('room.disconnect', {});
      const offLinks = await offP;
      assert.deepStrictEqual(offLinks.links.room.seen, { chat: 27, gift: 4 });

      // 导出与存档文件里都不含计数
      const expProj = await client.call('project.export', { id: initProject.id, kind: 'project' });
      const expTpl = await client.call('project.export', { id: initProject.id, kind: 'template' });
      assert.equal(expProj.text.includes('"seen"'), false);
      assert.equal(expTpl.text.includes('"seen"'), false);
      const diskProj = await readFile(join(env.dataDir, 'projects', `${initProject.id}.json`), 'utf8');
      const diskSet = await readFile(join(env.dataDir, 'settings.json'), 'utf8');
      assert.equal(diskProj.includes('"seen"'), false);
      assert.equal(diskSet.includes('"seen"'), false);

      // 用户再次主动连接时清零，且旧 tid 可重新计入
      const reconnectP = client.waitPush(
        'links',
        (m) => m.links.room.state === 'on' && m.links.room.seen?.chat === 0 && m.links.room.seen?.gift === 0,
      );
      await client.call('room.connect', { room: '123456' });
      await reconnectP;

      advanceClock(1500);
      const freshGiftP = client.waitPush('links', (m) => m.links.room.seen?.gift === 1);
      roomEvents!.event({
        kind: 'gift',
        uid: 'u1',
        name: '甲',
        tid: 'tid-dup',
        gift: '9999',
        giftName: '未设置礼物',
        count: 1,
        box: '',
        sim: false,
      });
      await freshGiftP;
    } finally {
      await client?.close();
      await core?.close();
      await env.cleanup();
    }
  });

  test('换剧情（打开、导入、删除当前剧情）保留旧日志并追加系统记录，新建不清空日志', async () => {
    const env = await createTempEnv();
    const shell = makeFakeShell();
    let core: Core | null = null;
    let client: ConsoleClient | null = null;

    try {
      core = await createCore(
        { dataDir: env.dataDir, webDir: env.webDir, shell, port: 0 },
        makeIdleDeps(),
      );
      client = await connectConsole(core.port, core.token);
      const projA = (client.initial[3] as Extract<ConsolePush, { type: 'project' }>).project;

      // 产生一条旧日志
      await client.call('run.aff', { set: 33 });

      // 新建不会清空日志
      const createdB = await client.call('project.new', { title: '第二套剧情' });
      const snapNew = await connectConsole(core.port, core.token);
      const logsAfterNew = (snapNew.initial[6] as Extract<ConsolePush, { type: 'log' }>).items;
      await snapNew.close();
      assert.ok(logsAfterNew.some((l) => l.text.includes('手动改好感') && l.text.includes('33')));

      // 打开 B：保留旧日志 + 新增“换成剧情：第二套剧情”
      await client.call('project.open', { id: createdB.id });
      const snapOpen = await connectConsole(core.port, core.token);
      const logsAfterOpen = (snapOpen.initial[6] as Extract<ConsolePush, { type: 'log' }>).items;
      await snapOpen.close();
      assert.ok(logsAfterOpen.some((l) => l.text.includes('手动改好感') && l.text.includes('33')));
      assert.equal(logsAfterOpen[0].kind, 'sys');
      assert.equal(logsAfterOpen[0].text, '换成剧情：第二套剧情');

      // 导入 C：保留旧日志 + 新增“换成剧情：导入剧本”
      const exported = await client.call('project.export', { id: projA.id, kind: 'template' });
      const parsedExp = JSON.parse(exported.text) as Record<string, unknown>;
      parsedExp.title = '导入剧本';
      const imported = await client.call('project.import', { text: JSON.stringify(parsedExp) });
      const snapImport = await connectConsole(core.port, core.token);
      const logsAfterImport = (snapImport.initial[6] as Extract<ConsolePush, { type: 'log' }>).items;
      await snapImport.close();
      assert.ok(logsAfterImport.some((l) => l.text.includes('手动改好感') && l.text.includes('33')));
      assert.ok(logsAfterImport.some((l) => l.text === '换成剧情：第二套剧情'));
      assert.equal(logsAfterImport[0].text, '换成剧情：导入剧本');

      // 删除当前剧情 C：自动切到其他剧情，保留旧日志 + 新增“换成剧情：<名字>”
      await client.call('project.remove', { id: imported.id });
      const snapRemove = await connectConsole(core.port, core.token);
      const curAfterRemove = (snapRemove.initial[3] as Extract<ConsolePush, { type: 'project' }>).project;
      const logsAfterRemove = (snapRemove.initial[6] as Extract<ConsolePush, { type: 'log' }>).items;
      await snapRemove.close();
      assert.ok(logsAfterRemove.some((l) => l.text.includes('手动改好感') && l.text.includes('33')));
      assert.ok(logsAfterRemove.some((l) => l.text === '换成剧情：第二套剧情'));
      assert.ok(logsAfterRemove.some((l) => l.text === '换成剧情：导入剧本'));
      assert.equal(logsAfterRemove[0].text, `换成剧情：${curAfterRemove.title}`);
    } finally {
      await client?.close();
      await core?.close();
      await env.cleanup();
    }
  });

  test('直播间没开播时记录“但现在没开播”并透传 live=false；取不到 live_status 时保持原文案', async () => {
    const env = await createTempEnv();
    const shell = makeFakeShell();
    let mode: 'not_live' | 'not_live_no_title' | 'live' | 'unknown' = 'not_live';
    let core: Core | null = null;
    let client: ConsoleClient | null = null;

    try {
      core = await createCore(
        { dataDir: env.dataDir, webDir: env.webDir, shell, port: 0 },
        {
          createRoom: (ev) => ({
            async connect() {
              if (mode === 'not_live') ev.state('on', '', '晚间闲聊', false);
              else if (mode === 'not_live_no_title') ev.state('on', '', '', false);
              else if (mode === 'live') ev.state('on', '', '正在直播中', true);
              else ev.state('on', '', '旧接口房间', undefined);
            },
            disconnect() {
              ev.state('off', '', '');
            },
          }),
          getRoomGifts: async () => [],
          getUser: async () => null,
        },
      );

      client = await connectConsole(core.port, core.token);

      // 1. 没开播（带标题）
      mode = 'not_live';
      const p1 = client.waitPush('links', (m) => m.links.room.state === 'on');
      await client.call('room.connect', { room: '10001' });
      const l1 = await p1;
      assert.equal(l1.links.room.live, false);

      // 2. 没开播（空标题）
      await client.call('room.disconnect', {});
      mode = 'not_live_no_title';
      const p2 = client.waitPush('links', (m) => m.links.room.state === 'on');
      await client.call('room.connect', { room: '10002' });
      const l2 = await p2;
      assert.equal(l2.links.room.live, false);

      // 3. 正在开播
      await client.call('room.disconnect', {});
      mode = 'live';
      const p3 = client.waitPush('links', (m) => m.links.room.state === 'on');
      await client.call('room.connect', { room: '10003' });
      const l3 = await p3;
      assert.equal(l3.links.room.live, true);

      // 4. 取不到 live_status（undefined）
      await client.call('room.disconnect', {});
      mode = 'unknown';
      const p4 = client.waitPush('links', (m) => m.links.room.state === 'on');
      await client.call('room.connect', { room: '10004' });
      const l4 = await p4;
      assert.equal(l4.links.room.live, undefined);

      const snap = await connectConsole(core.port, core.token);
      const logs = (snap.initial[6] as Extract<ConsolePush, { type: 'log' }>).items;
      await snap.close();
      const texts = logs.map((l) => l.text);

      assert.ok(texts.includes('直播间已连上，但现在没开播：晚间闲聊'));
      assert.ok(texts.includes('直播间已连上，但现在没开播'));
      assert.ok(texts.includes('直播间已连上：正在直播中'));
      assert.ok(texts.includes('直播间已连上：旧接口房间'));
    } finally {
      await client?.close();
      await core?.close();
      await env.cleanup();
    }
  });

  test('开播、下播只在变化时各记一条日志', async () => {
    const env = await createTempEnv();
    const shell = makeFakeShell();
    let ev: RoomEvents | null = null;
    const core = await createCore(
      { dataDir: env.dataDir, webDir: env.webDir, shell, port: 0 },
      {
        createRoom: (e) => { ev = e; return { async connect() { e.state('on', '', '等开播', false); }, disconnect() { e.state('off', '', ''); } }; },
        getRoomGifts: async () => [],
        getUser: async () => null,
      },
    );
    const client = await connectConsole(core.port, core.token);
    try {
      await client.call('room.connect', { room: '10001' });
      ev!.state('on', '', '等开播', true);
      ev!.state('on', '', '等开播', true);
      ev!.state('on', '', '等开播', false);
      const snap = await connectConsole(core.port, core.token);
      const texts = (snap.initial[6] as Extract<ConsolePush, { type: 'log' }>).items.map((l) => l.text);
      await snap.close();
      assert.deepEqual(texts.slice(0, 3), ['直播结束了', '开播了', '直播间已连上，但现在没开播：等开播']);
    } finally {
      await client.close();
      await core.close();
      await env.cleanup();
    }
  });

  test('投票中换剧情、重新打开同一个剧情、关软件，攒着的礼物好感都存进原来的剧情', async () => {
    const env = await createTempEnv();
    const shell = makeFakeShell();
    let ev: RoomEvents | null = null;
    const deps = {
      createRoom: (e: RoomEvents) => { ev = e; return { async connect() { e.state('on', '', '', true); }, disconnect() { e.state('off', '', ''); } }; },
      getRoomGifts: async () => [],
      getUser: async () => null,
    };
    const open = () => createCore({ dataDir: env.dataDir, webDir: env.webDir, shell, port: 0 }, deps);
    let core = await open();
    let client = await connectConsole(core.port, core.token);
    const project = (c: ConsoleClient) => (c.initial[3] as Extract<ConsolePush, { type: 'project' }>).project;
    try {
      const p = project(client), card = p.story.cards.find((c) => c.kind === 'ask')!.id;
      const keep = async (tid: string) => {
        await client.call('run.start', {});
        await client.call('run.pop', { card });
        ev!.event({ kind: 'gift', uid: 'u', name: '观众', tid, gift: 'x', giftName: '糖', count: 1, box: '', sim: false });
      };
      const affNow = async () => { const c = await connectConsole(core.port, core.token); const a = project(c).progress.aff; await c.close(); return a; };
      await client.call('project.patch', { gift: { votes: true, aff: true, table: [], other: { aff: 0.25 }, pick: [[], []] } });
      await client.call('room.connect', { room: '10001' });
      await client.call('run.aff', { set: 30 });

      await keep('a');
      await client.call('project.open', { id: p.id });
      assert.equal(await affNow(), 30.25);

      await keep('b');
      const other = await client.call('project.new', { title: '另一个' });
      await client.call('project.open', { id: other.id });
      await client.call('project.open', { id: p.id });
      assert.equal(await affNow(), 30.5);

      await keep('c');
      await client.close();
      await core.close();
      core = await open();
      client = await connectConsole(core.port, core.token);
      assert.equal(project(client).id, p.id);
      assert.equal(project(client).progress.aff, 30.75);
    } finally {
      await client.close();
      await core.close();
      await env.cleanup();
    }
  });
});
