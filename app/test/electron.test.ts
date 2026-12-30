import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildGreenUrl,
  clampWindowBounds,
  CONSOLE_BOUNDS_DEFAULTS,
  createCrashGuard,
  createQuitCoordinator,
  hasBiliLoginReady,
  isBiliDomain,
  isConsolePermissionAllowed,
  isConsoleUrlAllowed,
  isLoginUrlAllowed,
  isSamePathUrl,
  pickBiliCookie,
  safeDownloadName,
  type QuitTimerHandle,
  type QuitTimers,
  type Rect,
} from '../src/electron/util.ts';

test('pickBiliCookie 只挑允许的 4 个字段并排除 bili_jct', () => {
  const cookie = pickBiliCookie([
    {name: 'bili_jct', value: 'csrf-secret', domain: '.bilibili.com'},
    {name: 'DedeUserID', value: '123456', domain: '.bilibili.com'},
    {name: 'SESSDATA', value: 'abc%2Cdef*123', domain: '.bilibili.com'},
    {name: 'buvid4', value: 'B4-XYZ==', domain: '.bilibili.com'},
    {name: 'buvid3', value: 'B3-001', domain: '.bilibili.com'},
    {name: 'DedeUserID__ckMd5', value: 'md5val', domain: '.bilibili.com'},
    {name: 'sid', value: 'sidval', domain: '.bilibili.com'},
  ]);
  assert.equal(cookie, 'SESSDATA=abc%2Cdef*123; buvid3=B3-001; buvid4=B4-XYZ==; DedeUserID=123456');
  assert.equal(cookie.includes('bili_jct'), false);
  assert.equal(cookie.includes('md5val'), false);
});

test('pickBiliCookie 缺少 SESSDATA 时返回空串，仅缺 buvid3 时仍可返回', () => {
  assert.equal(
    pickBiliCookie([
      {name: 'buvid3', value: 'B3-001', domain: '.bilibili.com'},
      {name: 'DedeUserID', value: '123', domain: '.bilibili.com'},
    ]),
    '',
  );
  assert.equal(
    pickBiliCookie([
      {name: 'SESSDATA', value: 'token-1', domain: '.bilibili.com'},
      {name: 'DedeUserID', value: '123', domain: '.bilibili.com'},
    ]),
    'SESSDATA=token-1; DedeUserID=123',
  );
});

test('pickBiliCookie 过滤非 B 站域名、优先根域并清理换行与分号', () => {
  const cookie = pickBiliCookie([
    {name: 'SESSDATA', value: 'evil-token', domain: '.evilbilibili.com'},
    {name: 'SESSDATA', value: 'evil-token-2', domain: 'bilibili.com.evil.com'},
    {name: 'SESSDATA', value: 'sub-token', domain: 'passport.bilibili.com'},
    {name: 'SESSDATA', value: 'root-token\r\n;injected=1', domain: '.bilibili.com'},
    {name: 'buvid3', value: 'b3-ok', domain: 'bilibili.com'},
  ]);
  assert.equal(cookie, 'SESSDATA=root-tokeninjected=1; buvid3=b3-ok');
  assert.equal(isBiliDomain('.bilibili.com'), true);
  assert.equal(isBiliDomain('passport.bilibili.com'), true);
  assert.equal(isBiliDomain('evilbilibili.com'), false);
  assert.equal(isBiliDomain('bilibili.com.attacker.test'), false);
});

test('hasBiliLoginReady 准确判断是否已有 SESSDATA 和 buvid3', () => {
  assert.deepEqual(hasBiliLoginReady([]), {hasSessdata: false, hasBuvid3: false});
  assert.deepEqual(
    hasBiliLoginReady([{name: 'SESSDATA', value: 's1', domain: '.bilibili.com'}]),
    {hasSessdata: true, hasBuvid3: false},
  );
  assert.deepEqual(
    hasBiliLoginReady([
      {name: 'SESSDATA', value: 's1', domain: '.bilibili.com'},
      {name: 'buvid3', value: 'b3', domain: '.bilibili.com'},
    ]),
    {hasSessdata: true, hasBuvid3: true},
  );
});

test('isLoginUrlAllowed 只放行 https 的 B 站域名', () => {
  const allowed = [
    'https://passport.bilibili.com/login',
    'https://www.bilibili.com/',
    'https://bilibili.com/',
    'https://passport.bilibili.com:443/login?gourl=1',
    'https://m.passport.bilibili.com/x',
  ];
  for (const url of allowed) {
    assert.equal(isLoginUrlAllowed(url), true, `应当放行: ${url}`);
  }

  const denied = [
    'http://passport.bilibili.com/login',
    'https://evilbilibili.com/login',
    'https://bilibili.com.evil.com/login',
    'https://passport.bilibili.com:8443/login',
    'https://user:pass@passport.bilibili.com/login',
    'https://passport.bilibili.com./login',
    'https://example.com/',
    'javascript:alert(1)',
    'file:///tmp/a.html',
    'data:text/html,hi',
    'not a url',
  ];
  for (const url of denied) {
    assert.equal(isLoginUrlAllowed(url), false, `应当拦下: ${url}`);
  }
});

test('isConsoleUrlAllowed 与 isSamePathUrl 只放行同源同路径', () => {
  const consoleUrl = 'http://127.0.0.1:18520/console#token=abc';
  assert.equal(isConsoleUrlAllowed('http://127.0.0.1:18520/console#token=abc', consoleUrl), true);
  assert.equal(isConsoleUrlAllowed('http://127.0.0.1:18520/console', consoleUrl), true);
  assert.equal(isConsoleUrlAllowed('http://127.0.0.1:18520/overlay', consoleUrl), false);
  assert.equal(isConsoleUrlAllowed('http://127.0.0.1:18521/console', consoleUrl), false);
  assert.equal(isConsoleUrlAllowed('http://localhost:18520/console', consoleUrl), false);
  assert.equal(isConsoleUrlAllowed('https://example.com/console', consoleUrl), false);
  assert.equal(isSamePathUrl('invalid', consoleUrl), false);
});

test('isConsolePermissionAllowed 只放行中控台同源的写剪贴板权限', () => {
  const consoleUrl = 'http://127.0.0.1:18520/console#token=abc';
  assert.equal(isConsolePermissionAllowed('clipboard-sanitized-write', 'http://127.0.0.1:18520', consoleUrl), true);
  assert.equal(isConsolePermissionAllowed('clipboard-sanitized-write', 'http://127.0.0.1:18520/console', consoleUrl), true);
  assert.equal(isConsolePermissionAllowed('clipboard-read', 'http://127.0.0.1:18520', consoleUrl), false);
  assert.equal(isConsolePermissionAllowed('media', 'http://127.0.0.1:18520', consoleUrl), false);
  assert.equal(isConsolePermissionAllowed('notifications', 'http://127.0.0.1:18520', consoleUrl), false);
  assert.equal(isConsolePermissionAllowed('openExternal', 'http://127.0.0.1:18520', consoleUrl), false);
  assert.equal(isConsolePermissionAllowed('clipboard-sanitized-write', 'https://passport.bilibili.com', consoleUrl), false);
  assert.equal(isConsolePermissionAllowed('clipboard-sanitized-write', 'http://127.0.0.1:18521', consoleUrl), false);
  assert.equal(isConsolePermissionAllowed('clipboard-sanitized-write', 'bad-origin', consoleUrl), false);
});

test('clampWindowBounds 首次启动使用默认尺寸并居中，非法值回退默认', () => {
  const primary: Rect = {x: 0, y: 25, width: 1920, height: 1055};
  const first = clampWindowBounds(null, [primary], CONSOLE_BOUNDS_DEFAULTS);
  assert.deepEqual(first, {x: 320, y: 153, width: 1280, height: 800});

  const corrupt = clampWindowBounds(
    {x: Number.NaN, y: 'bad', width: -100, height: Number.POSITIVE_INFINITY},
    [primary],
    CONSOLE_BOUNDS_DEFAULTS,
  );
  assert.deepEqual(corrupt, {x: 320, y: 153, width: 1280, height: 800});
});

test('clampWindowBounds 保留合法位置、限制最小尺寸并适配变小的屏幕', () => {
  const primary: Rect = {x: 0, y: 0, width: 1920, height: 1080};
  assert.deepEqual(
    clampWindowBounds({x: 100, y: 80, width: 1400, height: 900}, [primary]),
    {x: 100, y: 80, width: 1400, height: 900},
  );

  // 小于最小宽高时抬到 980x640
  assert.deepEqual(
    clampWindowBounds({x: 50, y: 60, width: 400, height: 300}, [primary]),
    {x: 50, y: 60, width: 980, height: 640},
  );

  // 屏幕变小（例如 1280x720 笔记本），窗口尺寸收进屏幕且拉回可见区域
  const small: Rect = {x: 0, y: 30, width: 1280, height: 690};
  const pulled = clampWindowBounds({x: 500, y: 400, width: 1400, height: 900}, [small]);
  assert.equal(pulled.width, 1280);
  assert.equal(pulled.height, 690);
  assert.equal(pulled.x, 0);
  assert.equal(pulled.y, 30);

  // 极端小屏（小于 980x640）也不能超出屏幕
  const tiny: Rect = {x: 0, y: 0, width: 800, height: 600};
  assert.deepEqual(clampWindowBounds({x: 10, y: 10, width: 1280, height: 800}, [tiny]), {
    x: 0,
    y: 0,
    width: 800,
    height: 600,
  });
});

test('clampWindowBounds 支持多屏负坐标，并在副屏拔掉后拉回主屏', () => {
  const primary: Rect = {x: 0, y: 0, width: 1920, height: 1080};
  const leftScreen: Rect = {x: -1920, y: 0, width: 1920, height: 1080};

  // 副屏在左侧（负坐标）且还在连接时，保持在副屏内
  const onLeft = clampWindowBounds({x: -1800, y: 120, width: 1280, height: 800}, [primary, leftScreen]);
  assert.deepEqual(onLeft, {x: -1800, y: 120, width: 1280, height: 800});

  // 副屏断开后，原坐标完全在屏幕外，居中拉回主屏
  const pulledBack = clampWindowBounds({x: -1800, y: 120, width: 1280, height: 800}, [primary]);
  assert.deepEqual(pulledBack, {x: 320, y: 140, width: 1280, height: 800});

  // 右侧副屏断开后同样拉回主屏
  const pulledRight = clampWindowBounds({x: 2400, y: 100, width: 1280, height: 800}, [primary]);
  assert.deepEqual(pulledRight, {x: 320, y: 140, width: 1280, height: 800});

  // 空显示器列表兜底不报错
  assert.deepEqual(clampWindowBounds({x: 10, y: 20, width: 1280, height: 800}, []), {
    x: 10,
    y: 20,
    width: 1280,
    height: 800,
  });
});

test('buildGreenUrl 与 safeDownloadName 正确处理参数与文件名', () => {
  assert.equal(buildGreenUrl('http://127.0.0.1:18520/overlay'), 'http://127.0.0.1:18520/overlay?bg=green&preview=1');
  assert.equal(
    buildGreenUrl('http://127.0.0.1:18520/overlay?bg=green'),
    'http://127.0.0.1:18520/overlay?bg=green&preview=1',
  );
  assert.equal(
    buildGreenUrl('http://127.0.0.1:18520/overlay?foo=1'),
    'http://127.0.0.1:18520/overlay?foo=1&bg=green&preview=1',
  );

  assert.equal(safeDownloadName('示例剧情-工程-2026-12-31.json'), '示例剧情-工程-2026-12-31.json');
  assert.equal(safeDownloadName('../../secret/evil.json'), 'evil.json');
  assert.equal(safeDownloadName('C:\\Users\\a\\b:c*?.json'), 'bc.json');
  assert.equal(safeDownloadName('...'), '剧情文件.json');
  assert.equal(safeDownloadName(''), '剧情文件.json');
});

test('createCrashGuard 最多连续自动重载 3 次，稳定运行后重置计数', () => {
  let t = 1000;
  const guard = createCrashGuard(3, 10_000, () => t);

  assert.equal(guard.recordCrash(), true);
  assert.equal(guard.count(), 1);
  guard.markLoaded();
  t += 500; // 刚载入立刻又崩，仍算连续
  assert.equal(guard.recordCrash(), true);
  assert.equal(guard.count(), 2);
  guard.markLoaded();
  t += 500;
  assert.equal(guard.recordCrash(), true);
  assert.equal(guard.count(), 3);
  assert.equal(guard.recordCrash(), false);
  assert.equal(guard.count(), 4);

  // 稳定运行超过 10 秒后再崩，重新计数
  guard.markLoaded();
  t += 10_000;
  assert.equal(guard.recordCrash(), true);
  assert.equal(guard.count(), 1);
});

type FakeTimerEntry = {
  id: number;
  at: number;
  fn: () => void;
  cleared: boolean;
  unrefed: boolean;
  handle: QuitTimerHandle & {id: number};
};

function createFakeQuitTimers() {
  let now = 0;
  let nextId = 1;
  const deferred: Array<() => void> = [];
  const timeoutMap = new Map<number, FakeTimerEntry>();

  const timers: QuitTimers = {
    defer(fn) {
      deferred.push(fn);
      return deferred.length;
    },
    setTimeout(fn, ms) {
      const id = nextId++;
      const entry: FakeTimerEntry = {
        id,
        at: now + ms,
        fn,
        cleared: false,
        unrefed: false,
        handle: {
          id,
          unref() {
            entry.unrefed = true;
          },
        },
      };
      timeoutMap.set(id, entry);
      return entry.handle;
    },
    clearTimeout(raw) {
      const id = typeof raw === 'object' && raw !== null && 'id' in raw ? Number((raw as {id: number}).id) : Number(raw);
      const entry = timeoutMap.get(id);
      if (entry) {
        entry.cleared = true;
        timeoutMap.delete(id);
      }
    },
  };

  function flushDefer() {
    while (deferred.length > 0) {
      const fn = deferred.shift()!;
      fn();
    }
  }

  function advance(ms: number) {
    now += ms;
    while (true) {
      const ready = [...timeoutMap.values()]
        .filter((e) => !e.cleared && e.at <= now)
        .sort((a, b) => a.at - b.at || a.id - b.id);
      if (ready.length === 0) break;
      const first = ready[0];
      timeoutMap.delete(first.id);
      first.fn();
    }
  }

  return {
    timers,
    deferred,
    timeoutMap,
    flushDefer,
    advance,
  };
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

test('createQuitCoordinator 核心立刻完成时推迟到下一轮事件循环再退出，不在微任务里调用 quit', async () => {
  const fake = createFakeQuitTimers();
  let closeCalls = 0;
  let quitCalls = 0;
  const forceCodes: number[] = [];

  const coord = createQuitCoordinator({
    close: () => {
      closeCalls += 1;
      return Promise.resolve();
    },
    quit: () => {
      quitCalls += 1;
    },
    forceExit: (code) => {
      forceCodes.push(code);
    },
    closeTimeoutMs: 3000,
    forceExitDelayMs: 2000,
    timers: fake.timers,
  });

  assert.equal(coord.handleWillQuit(), true);
  assert.equal(closeCalls, 1);
  assert.equal(quitCalls, 0);

  // 同轮微任务耗尽后仍不能直接调用 quit，必须等待 defer 进入下一轮事件循环
  await flushMicrotasks();
  assert.equal(coord.state(), 'done');
  assert.equal(quitCalls, 0);
  assert.equal(fake.deferred.length, 1);

  fake.flushDefer();
  assert.equal(quitCalls, 1);
  assert.equal(forceCodes.length, 0);

  // 第二次 will-quit 放行，不重复关核心
  assert.equal(coord.handleWillQuit(), false);
  assert.equal(closeCalls, 1);

  // 2 秒兜底定时器已挂载且调用了 unref，未取消时 2 秒后触发 forceExit(0)
  const pending = [...fake.timeoutMap.values()];
  assert.equal(pending.length, 1);
  assert.equal(pending[0].unrefed, true);
  fake.advance(1999);
  assert.deepEqual(forceCodes, []);
  fake.advance(1);
  assert.deepEqual(forceCodes, [0]);
});

test('createQuitCoordinator 在真实事件循环下也不会在同一个微任务里同步调用 quit', async () => {
  let quitCalls = 0;
  const coord = createQuitCoordinator({
    close: () => Promise.resolve(),
    quit: () => {
      quitCalls += 1;
    },
    forceExit: () => {},
  });

  assert.equal(coord.handleWillQuit(), true);
  await flushMicrotasks();
  assert.equal(quitCalls, 0);

  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(quitCalls, 1);
  coord.cancelForceExit();
});

test('createQuitCoordinator 核心异步报错和同步抛错都能正常推迟退出', async () => {
  // 异步 reject
  {
    const fake = createFakeQuitTimers();
    let quitCalls = 0;
    const coord = createQuitCoordinator({
      close: () => Promise.reject(new Error('模拟落盘失败')),
      quit: () => {
        quitCalls += 1;
      },
      forceExit: () => {},
      timers: fake.timers,
    });

    assert.equal(coord.handleWillQuit(), true);
    await flushMicrotasks();
    assert.equal(coord.state(), 'done');
    assert.equal(quitCalls, 0);
    fake.flushDefer();
    assert.equal(quitCalls, 1);
    assert.equal(coord.handleWillQuit(), false);
  }

  // 同步 throw
  {
    const fake = createFakeQuitTimers();
    let quitCalls = 0;
    const coord = createQuitCoordinator({
      close: () => {
        throw new Error('模拟同步异常');
      },
      quit: () => {
        quitCalls += 1;
      },
      forceExit: () => {},
      timers: fake.timers,
    });

    assert.equal(coord.handleWillQuit(), true);
    assert.equal(coord.state(), 'done');
    assert.equal(quitCalls, 0);
    fake.flushDefer();
    assert.equal(quitCalls, 1);
    assert.equal(coord.handleWillQuit(), false);
  }
});

test('createQuitCoordinator 核心超过 3 秒不返回时超时退出，后续延迟完成不重复退出', async () => {
  const fake = createFakeQuitTimers();
  let resolveLate!: () => void;
  let quitCalls = 0;
  const forceCodes: number[] = [];

  const coord = createQuitCoordinator({
    close: () => new Promise<void>((resolve) => {
      resolveLate = resolve;
    }),
    quit: () => {
      quitCalls += 1;
    },
    forceExit: (code) => {
      forceCodes.push(code);
    },
    closeTimeoutMs: 3000,
    forceExitDelayMs: 2000,
    timers: fake.timers,
  });

  assert.equal(coord.handleWillQuit(), true);
  fake.advance(2999);
  assert.equal(coord.state(), 'closing');
  assert.equal(quitCalls, 0);

  fake.advance(1);
  assert.equal(coord.state(), 'done');
  assert.equal(quitCalls, 0);
  fake.flushDefer();
  assert.equal(quitCalls, 1);

  // 超时之后 close 才姗姗来迟，不能再次触发退出
  resolveLate();
  await flushMicrotasks();
  fake.flushDefer();
  assert.equal(quitCalls, 1);

  // 如果正常收到 quit 事件取消了兜底定时器，2 秒后不再 forceExit
  coord.cancelForceExit();
  fake.advance(3000);
  assert.deepEqual(forceCodes, []);
});

test('createQuitCoordinator 重复触发 will-quit 只关一次核心，非 0 退出码直接强退', async () => {
  const fake = createFakeQuitTimers();
  let resolveClose!: () => void;
  let closeCalls = 0;
  let quitCalls = 0;
  const forceCodes: number[] = [];

  const coord = createQuitCoordinator({
    close: () => {
      closeCalls += 1;
      return new Promise<void>((resolve) => {
        resolveClose = resolve;
      });
    },
    quit: () => {
      quitCalls += 1;
    },
    forceExit: (code) => {
      forceCodes.push(code);
    },
    getExitCode: () => 1,
    timers: fake.timers,
  });

  assert.equal(coord.handleWillQuit(), true);
  assert.equal(coord.handleWillQuit(), true);
  assert.equal(coord.handleWillQuit(), true);
  assert.equal(closeCalls, 1);

  resolveClose();
  await flushMicrotasks();
  assert.equal(forceCodes.length, 0);
  fake.flushDefer();
  assert.equal(quitCalls, 0);
  assert.deepEqual(forceCodes, [1]);

  assert.equal(coord.handleWillQuit(), false);
  assert.equal(closeCalls, 1);
});
