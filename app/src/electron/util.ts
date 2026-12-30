/* 桌面外壳里可独立测试的纯函数（不依赖 Electron 模块） */
import path from 'node:path';

export type CookieLike = {name: string; value: string; domain?: string};
export type Rect = {x: number; y: number; width: number; height: number};
export type SavedBounds = {x?: unknown; y?: unknown; width?: unknown; height?: unknown};
export type BoundsDefaults = {width: number; height: number; minWidth: number; minHeight: number};

/** 只取播放与识别需要的 4 个字段，刻意不取 bili_jct 以减少凭证权限面 */
export const BILI_COOKIE_KEYS = ['SESSDATA', 'buvid3', 'buvid4', 'DedeUserID'] as const;

export const CONSOLE_BOUNDS_DEFAULTS: BoundsDefaults = {
  width: 1280,
  height: 800,
  minWidth: 980,
  minHeight: 640,
};

/** 判断 cookie 域名是否属于 B 站主域或子域 */
export function isBiliDomain(domain?: string): boolean {
  if (!domain) return true;
  const normalized = domain.trim().toLowerCase().replace(/^\.+/, '');
  return normalized === 'bilibili.com' || normalized.endsWith('.bilibili.com');
}

function isRootBiliDomain(domain?: string): boolean {
  if (!domain) return false;
  const normalized = domain.trim().toLowerCase();
  return normalized === '.bilibili.com' || normalized === 'bilibili.com';
}

function cleanCookieValue(raw: string): string {
  return raw.replace(/[\r\n;]+/g, '').trim();
}

function collectAllowedBiliCookies(cookies: readonly CookieLike[]): Map<string, {value: string; root: boolean}> {
  const allowed = new Set<string>(BILI_COOKIE_KEYS);
  const picked = new Map<string, {value: string; root: boolean}>();
  for (const item of cookies) {
    if (!allowed.has(item.name) || !isBiliDomain(item.domain)) continue;
    const value = cleanCookieValue(item.value);
    if (!value) continue;
    const root = isRootBiliDomain(item.domain);
    const prev = picked.get(item.name);
    // 同名 cookie 优先采用根域（.bilibili.com），避免子域旧值覆盖主域新值
    if (!prev || (root && !prev.root)) {
      picked.set(item.name, {value, root});
    }
  }
  return picked;
}

/** 从登录窗口 cookie 列表中挑出允许的字段并拼成请求头字符串；没有 SESSDATA 返回空串 */
export function pickBiliCookie(cookies: readonly CookieLike[]): string {
  const picked = collectAllowedBiliCookies(cookies);
  if (!picked.has('SESSDATA')) return '';
  const parts: string[] = [];
  for (const key of BILI_COOKIE_KEYS) {
    const entry = picked.get(key);
    if (entry) parts.push(`${key}=${entry.value}`);
  }
  return parts.join('; ');
}

/** 检查登录关键字段是否到齐，供登录窗口决定是否继续等待 buvid3 */
export function hasBiliLoginReady(cookies: readonly CookieLike[]): {hasSessdata: boolean; hasBuvid3: boolean} {
  const picked = collectAllowedBiliCookies(cookies);
  return {hasSessdata: picked.has('SESSDATA'), hasBuvid3: picked.has('buvid3')};
}

/** 登录窗口只放行 https 的 bilibili.com 及其子域名，防止跳出到第三方站点 */
export function isLoginUrlAllowed(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:') return false;
  if (parsed.username || parsed.password) return false;
  if (parsed.port !== '') return false;
  const host = parsed.hostname.toLowerCase();
  if (!host || host.startsWith('.') || host.endsWith('.') || host.includes('..')) return false;
  return host === 'bilibili.com' || host.endsWith('.bilibili.com');
}

/** 限制本地窗口只停留在目标同源路径，不允许跳去别的网址或别的页面 */
export function isSamePathUrl(url: string, allowedUrl: string): boolean {
  let target: URL;
  let allowed: URL;
  try {
    target = new URL(url);
    allowed = new URL(allowedUrl);
  } catch {
    return false;
  }
  return target.origin === allowed.origin && target.pathname === allowed.pathname;
}

export function isConsoleUrlAllowed(url: string, consoleUrl: string): boolean {
  return isSamePathUrl(url, consoleUrl);
}

/** 中控台权限请求只放行本机同源的写剪贴板（Electron 45 中为 clipboard-sanitized-write） */
export function isConsolePermissionAllowed(
  permission: string,
  requestingUrlOrOrigin: string,
  consoleUrl: string,
): boolean {
  if (permission !== 'clipboard-sanitized-write') return false;
  let reqOrigin: string;
  let consoleOrigin: string;
  try {
    reqOrigin = new URL(requestingUrlOrOrigin).origin;
    consoleOrigin = new URL(consoleUrl).origin;
  } catch {
    return false;
  }
  return reqOrigin === consoleOrigin;
}

/** 给直播画面地址附带绿底与预览参数 */
export function buildGreenUrl(overlayUrl: string): string {
  const parsed = new URL(overlayUrl);
  parsed.searchParams.set('bg', 'green');
  parsed.searchParams.set('preview', '1');
  return parsed.toString();
}

/** 清洗网页建议的导出文件名，避免带出路径或系统非法字符 */
export function safeDownloadName(filename: string, fallback = '剧情文件.json'): string {
  const base = path.basename(filename.replace(/\\/g, '/'));
  const cleaned = base
    .replace(/[\x00-\x1f\x7f<>:"/\\|?*]+/g, '')
    .replace(/^\.+/, '')
    .trim();
  return cleaned || fallback;
}

function asFiniteNumber(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function intersectArea(a: Rect, b: Rect): number {
  const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return w > 0 && h > 0 ? w * h : 0;
}

function clamp(v: number, min: number, max: number): number {
  return Math.min(Math.max(v, min), max);
}

/** 根据上次保存的位置和当前屏幕工作区，校正中控台窗口大小与位置 */
export function clampWindowBounds(
  saved: SavedBounds | null | undefined,
  workAreas: readonly Rect[],
  defaults: BoundsDefaults = CONSOLE_BOUNDS_DEFAULTS,
): Rect {
  const rawW = asFiniteNumber(saved?.width);
  const rawH = asFiniteNumber(saved?.height);
  const rawX = asFiniteNumber(saved?.x);
  const rawY = asFiniteNumber(saved?.y);

  let width = Math.max(defaults.minWidth, Math.round(rawW !== null && rawW > 0 ? rawW : defaults.width));
  let height = Math.max(defaults.minHeight, Math.round(rawH !== null && rawH > 0 ? rawH : defaults.height));

  if (workAreas.length === 0) {
    return {
      x: rawX !== null ? Math.round(rawX) : 0,
      y: rawY !== null ? Math.round(rawY) : 0,
      width,
      height,
    };
  }

  const primary = workAreas[0];
  let targetArea = primary;
  let hasPositionOnScreen = false;

  if (rawX !== null && rawY !== null) {
    const candidate: Rect = {x: Math.round(rawX), y: Math.round(rawY), width, height};
    let bestArea = 0;
    for (const area of workAreas) {
      const overlap = intersectArea(candidate, area);
      if (overlap > bestArea) {
        bestArea = overlap;
        targetArea = area;
        hasPositionOnScreen = true;
      }
    }
  }

  // 屏幕工作区比默认或上次窗口更小时，收进工作区尺寸内
  const maxW = Math.max(1, Math.round(targetArea.width));
  const maxH = Math.max(1, Math.round(targetArea.height));
  width = Math.min(width, maxW);
  height = Math.min(height, maxH);

  const minX = Math.round(targetArea.x);
  const minY = Math.round(targetArea.y);
  const maxX = minX + maxW - width;
  const maxY = minY + maxH - height;

  if (!hasPositionOnScreen) {
    // 首次启动或原外接屏已断开时，居中放到主屏工作区
    return {
      x: Math.round(minX + (maxW - width) / 2),
      y: Math.round(minY + (maxH - height) / 2),
      width,
      height,
    };
  }

  return {
    x: clamp(Math.round(rawX!), minX, maxX),
    y: clamp(Math.round(rawY!), minY, maxY),
    width,
    height,
  };
}

export type CrashGuard = {
  /** 记录一次崩溃；返回 true 表示允许自动重新载入，false 表示已超过连续上限 */
  recordCrash(): boolean;
  /** 页面载入完成时调用，用于计算稳定运行时间 */
  markLoaded(): void;
  /** 读取当前连续崩溃次数 */
  count(): number;
};

/** 限制网页崩溃后的连续自动重载次数，避免陷入死循环 */
export function createCrashGuard(limit = 3, stableMs = 10_000, now: () => number = Date.now): CrashGuard {
  let crashes = 0;
  let loadedAt: number | null = null;

  return {
    recordCrash(): boolean {
      // 上次加载后稳定运行超过阈值，说明这不是同一次连续崩溃
      if (loadedAt !== null && now() - loadedAt >= stableMs) {
        crashes = 0;
      }
      loadedAt = null;
      crashes += 1;
      return crashes <= limit;
    },
    markLoaded(): void {
      loadedAt = now();
    },
    count(): number {
      return crashes;
    },
  };
}

export type QuitTimerHandle = {unref?: () => void};

export type QuitTimers = {
  /** 推迟到下一轮事件循环，不能在当前同步栈或微任务里立即执行 */
  defer(fn: () => void): unknown;
  setTimeout(fn: () => void, ms: number): QuitTimerHandle | unknown;
  clearTimeout(id: unknown): void;
};

export type QuitCoordinatorOptions = {
  close: () => Promise<void> | void;
  quit: () => void;
  forceExit: (code: number) => void;
  getExitCode?: () => number;
  closeTimeoutMs?: number;
  forceExitDelayMs?: number;
  timers?: QuitTimers;
};

export type QuitCoordinator = {
  /** 对应 will-quit：返回 true 表示需阻止本次默认退出以等待关核心；返回 false 表示可放行退出 */
  handleWillQuit(): boolean;
  /** Electron 正式发出 quit 事件时取消兜底强退定时器 */
  cancelForceExit(): void;
  isClosingOrDone(): boolean;
  state(): 'idle' | 'closing' | 'done';
};

const defaultQuitTimers: QuitTimers = {
  defer: (fn) => setImmediate(fn),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (id) => clearTimeout(id as ReturnType<typeof setTimeout>),
};

/** 协调退出前的核心落盘：关核心只执行一次，并把最终 quit 推迟到下一轮事件循环且附带可 unref 的强退兜底 */
export function createQuitCoordinator(options: QuitCoordinatorOptions): QuitCoordinator {
  const timers = options.timers ?? defaultQuitTimers;
  const closeTimeoutMs = options.closeTimeoutMs ?? 3000;
  const forceExitDelayMs = options.forceExitDelayMs ?? 2000;
  const getExitCode = options.getExitCode ?? (() => 0);

  let currentState: 'idle' | 'closing' | 'done' = 'idle';
  let finalized = false;
  let closeTimer: unknown = null;
  let forceExitTimer: unknown = null;

  function clearForceTimer(): void {
    if (forceExitTimer !== null) {
      timers.clearTimeout(forceExitTimer);
      forceExitTimer = null;
    }
  }

  function finalize(): void {
    if (finalized) return;
    finalized = true;
    if (closeTimer !== null) {
      timers.clearTimeout(closeTimer);
      closeTimer = null;
    }
    currentState = 'done';

    // 推迟到下一轮事件循环，避免 will-quit 刚返回的微任务里调用 app.quit() 时 Electron 退出标记尚未复位而被忽略
    timers.defer(() => {
      const code = getExitCode();
      if (code !== 0) {
        options.forceExit(code);
        return;
      }

      // 兜底保险：推迟的 quit 之后若进程仍未结束则强退；unref 防止反过来拖住正常退出
      const handle = timers.setTimeout(() => {
        forceExitTimer = null;
        options.forceExit(code);
      }, forceExitDelayMs);
      forceExitTimer = handle;
      if (handle && typeof handle === 'object' && 'unref' in handle && typeof (handle as QuitTimerHandle).unref === 'function') {
        (handle as QuitTimerHandle).unref!();
      }

      options.quit();
    });
  }

  function handleWillQuit(): boolean {
    if (currentState === 'done') {
      return false;
    }
    if (currentState === 'closing') {
      return true;
    }

    currentState = 'closing';
    closeTimer = timers.setTimeout(() => {
      closeTimer = null;
      finalize();
    }, closeTimeoutMs);

    try {
      Promise.resolve(options.close()).then(finalize, finalize);
    } catch {
      finalize();
    }

    return true;
  }

  return {
    handleWillQuit,
    cancelForceExit: clearForceTimer,
    isClosingOrDone: () => currentState !== 'idle',
    state: () => currentState,
  };
}
