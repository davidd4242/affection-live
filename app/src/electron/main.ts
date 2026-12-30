/* 桌面外壳入口：单实例、窗口安全边界、防误关、不休眠、绿底画面与退出落盘 */
import {existsSync, mkdirSync, readFileSync, renameSync, writeFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import path from 'node:path';
import {app, BrowserWindow, dialog, powerSaveBlocker, screen, session} from 'electron';
import type {Core, CreateCore, Shell} from '../core/api.ts';
import {createCore} from '../core/index.ts';
import {createCookieStore} from './cookie.ts';
import {createLoginManager} from './login.ts';
import {installAppMenu} from './menu.ts';
import {
  buildGreenUrl,
  clampWindowBounds,
  CONSOLE_BOUNDS_DEFAULTS,
  createCrashGuard,
  createQuitCoordinator,
  isConsolePermissionAllowed,
  isConsoleUrlAllowed,
  isSamePathUrl,
  safeDownloadName,
  type Rect,
  type SavedBounds,
} from './util.ts';

type SmokeModule = typeof import('./smoke.ts');

const startCore: CreateCore = createCore;
const APP_TITLE = '好感度互动';
const GREEN_TITLE = '好感度互动 - 绿底画面';
const CLOSE_TIMEOUT_MS = 3000;
const FORCE_EXIT_DELAY_MS = 2000;

const smokeDir = !app.isPackaged && process.env.AFFECTION_SMOKE?.trim()
  ? path.resolve(process.env.AFFECTION_SMOKE.trim())
  : '';

let core: Core | null = null;
let consoleWin: BrowserWindow | null = null;
let greenWin: BrowserWindow | null = null;
let powerBlockerId: number | null = null;
let boundsTimer: ReturnType<typeof setTimeout> | null = null;
let smokeExitCode: number | null = null;
let quitScheduled = false;

const loginManager = createLoginManager();
const quitCoordinator = createQuitCoordinator({
  close: () => core?.close(),
  quit: () => app.quit(),
  forceExit: (code) => app.exit(code),
  getExitCode: () => smokeExitCode ?? 0,
  closeTimeoutMs: CLOSE_TIMEOUT_MS,
  forceExitDelayMs: FORCE_EXIT_DELAY_MS,
});

function scheduleAppQuit(): void {
  if (quitScheduled || quitCoordinator.isClosingOrDone()) return;
  quitScheduled = true;
  // 脱离窗口 closed / window-all-closed 等同步事件栈再调用 app.quit()，避免在 Electron 内部关闭态里被忽略
  setImmediate(() => {
    quitScheduled = false;
    if (!quitCoordinator.isClosingOrDone()) {
      app.quit();
    }
  });
}

function resolveWebDir(): string {
  const appPath = app.getAppPath();
  const fromRoot = path.join(appPath, 'dist', 'web');
  if (existsSync(path.join(fromRoot, 'console.html'))) return fromRoot;
  return path.join(appPath, 'web');
}

function resolveSmokePath(): string {
  const appPath = app.getAppPath();
  const fromRoot = path.join(appPath, 'dist', 'smoke.cjs');
  if (existsSync(fromRoot)) return fromRoot;
  return path.join(appPath, 'smoke.cjs');
}

function focusWindow(win: BrowserWindow | null): void {
  if (!win || win.isDestroyed()) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function readWorkAreas(): Rect[] {
  const primary = screen.getPrimaryDisplay();
  const rest = screen.getAllDisplays().filter((d) => d.id !== primary.id);
  return [primary.workArea, ...rest.map((d) => d.workArea)];
}

function readSavedBounds(boundsPath: string): SavedBounds | null {
  try {
    const parsed: unknown = JSON.parse(readFileSync(boundsPath, 'utf8'));
    return parsed && typeof parsed === 'object' ? (parsed as SavedBounds) : null;
  } catch {
    return null;
  }
}

function writeSavedBounds(boundsPath: string, win: BrowserWindow): void {
  if (win.isDestroyed()) return;
  const rect = win.getNormalBounds();
  const tmpPath = `${boundsPath}.tmp-${process.pid}`;
  try {
    mkdirSync(path.dirname(boundsPath), {recursive: true});
    writeFileSync(tmpPath, JSON.stringify({x: rect.x, y: rect.y, width: rect.width, height: rect.height}), 'utf8');
    renameSync(tmpPath, boundsPath);
  } catch {
    // 窗口位置属于体验信息，写盘失败不影响正常使用
  }
}

function attachCrashRecovery(win: BrowserWindow, reloadUrl: string): void {
  const guard = createCrashGuard(3, 10_000);
  win.webContents.on('did-finish-load', () => guard.markLoaded());
  win.webContents.on('render-process-gone', (_event, details) => {
    if (details.reason === 'clean-exit' || win.isDestroyed()) return;
    if (guard.recordCrash()) {
      void win.loadURL(reloadUrl).catch(() => {});
      return;
    }
    dialog.showErrorBox(APP_TITLE, '画面多次出错，请重新打开软件。');
  });
}

function openOrFocusGreenWindow(overlayUrl: string): BrowserWindow {
  const targetUrl = buildGreenUrl(overlayUrl);
  if (greenWin && !greenWin.isDestroyed()) {
    focusWindow(greenWin);
    return greenWin;
  }

  const win = new BrowserWindow({
    width: 1280,
    height: 720,
    minWidth: 320,
    minHeight: 180,
    useContentSize: true,
    show: false,
    title: GREEN_TITLE,
    backgroundColor: '#00b140',
    webPreferences: {
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      backgroundThrottling: false,
      devTools: !app.isPackaged,
    },
  });
  if (process.platform !== 'darwin') {
    win.setMenuBarVisibility(false);
  }

  win.setAspectRatio(16 / 9);
  win.on('page-title-updated', (event) => event.preventDefault());
  win.setTitle(GREEN_TITLE);

  win.webContents.setWindowOpenHandler(() => ({action: 'deny'}));
  win.webContents.on('will-navigate', (event) => {
    if (!isSamePathUrl(event.url, targetUrl)) event.preventDefault();
  });
  win.webContents.on('will-redirect', (event) => {
    if (!isSamePathUrl(event.url, targetUrl)) event.preventDefault();
  });

  attachCrashRecovery(win, targetUrl);
  win.once('ready-to-show', () => {
    if (!win.isDestroyed()) win.show();
  });
  win.on('closed', () => {
    if (greenWin === win) greenWin = null;
  });

  greenWin = win;
  void win.loadURL(targetUrl).catch(() => {});
  return win;
}

function setGreenWindow(on: boolean, overlayUrl: string): void {
  if (!on) {
    if (greenWin && !greenWin.isDestroyed()) greenWin.close();
    return;
  }
  openOrFocusGreenWindow(overlayUrl);
}

function closeSecondaryWindows(): void {
  loginManager.close();
  if (greenWin && !greenWin.isDestroyed()) {
    greenWin.close();
  }
}

function stopPowerBlocker(): void {
  if (powerBlockerId !== null && powerSaveBlocker.isStarted(powerBlockerId)) {
    powerSaveBlocker.stop(powerBlockerId);
  }
  powerBlockerId = null;
}

function createConsoleWindow(consoleUrl: string, boundsPath: string): BrowserWindow {
  const bounds = clampWindowBounds(readSavedBounds(boundsPath), readWorkAreas(), CONSOLE_BOUNDS_DEFAULTS);
  const win = new BrowserWindow({
    x: bounds.x,
    y: bounds.y,
    width: bounds.width,
    height: bounds.height,
    minWidth: CONSOLE_BOUNDS_DEFAULTS.minWidth,
    minHeight: CONSOLE_BOUNDS_DEFAULTS.minHeight,
    show: false,
    title: APP_TITLE,
    webPreferences: {
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      backgroundThrottling: false,
      devTools: !app.isPackaged,
    },
  });
  if (process.platform !== 'darwin') {
    win.setMenuBarVisibility(false);
  }

  win.webContents.setWindowOpenHandler(() => ({action: 'deny'}));
  win.webContents.on('will-navigate', (event) => {
    if (!isConsoleUrlAllowed(event.url, consoleUrl)) event.preventDefault();
  });
  win.webContents.on('will-redirect', (event) => {
    if (!isConsoleUrlAllowed(event.url, consoleUrl)) event.preventDefault();
  });

  // 网页在开播时会拦 beforeunload，这里弹出确认框避免主播误关丢失直播画面
  win.webContents.on('will-prevent-unload', (event) => {
    if (smokeExitCode !== null) {
      event.preventDefault();
      return;
    }
    const choice = dialog.showMessageBoxSync(win, {
      type: 'warning',
      title: APP_TITLE,
      message: '正在开播，关掉后直播画面会消失。',
      buttons: ['先不关', '关掉'],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    });
    if (choice === 1) {
      event.preventDefault();
    }
  });

  const scheduleSaveBounds = () => {
    if (boundsTimer !== null) clearTimeout(boundsTimer);
    boundsTimer = setTimeout(() => {
      boundsTimer = null;
      writeSavedBounds(boundsPath, win);
    }, 300);
  };
  win.on('resize', scheduleSaveBounds);
  win.on('move', scheduleSaveBounds);
  win.on('close', () => {
    if (boundsTimer !== null) {
      clearTimeout(boundsTimer);
      boundsTimer = null;
    }
    writeSavedBounds(boundsPath, win);
  });

  attachCrashRecovery(win, consoleUrl);

  win.once('ready-to-show', () => {
    if (!win.isDestroyed()) win.show();
  });
  win.on('closed', () => {
    if (boundsTimer !== null) {
      clearTimeout(boundsTimer);
      boundsTimer = null;
    }
    if (consoleWin === win) consoleWin = null;
    closeSecondaryWindows();
    // 关掉中控台就彻底退出，Mac 也不留后台空壳
    scheduleAppQuit();
  });

  void win.loadURL(consoleUrl).catch(() => {});
  return win;
}

function configureDefaultSession(consoleUrl: string): void {
  const ses = session.defaultSession;
  ses.setPermissionRequestHandler((wc, permission, callback, details) => {
    const allowed = consoleWin !== null
      && !consoleWin.isDestroyed()
      && wc === consoleWin.webContents
      && isConsolePermissionAllowed(permission, details.requestingUrl || wc.getURL(), consoleUrl);
    callback(allowed);
  });
  ses.setPermissionCheckHandler((wc, permission, requestingOrigin) => (
    consoleWin !== null
    && !consoleWin.isDestroyed()
    && wc === consoleWin.webContents
    && isConsolePermissionAllowed(permission, requestingOrigin, consoleUrl)
  ));
  ses.on('will-download', (event, item, wc) => {
    if (!consoleWin || consoleWin.isDestroyed() || wc !== consoleWin.webContents) {
      event.preventDefault();
      return;
    }
    const name = safeDownloadName(item.getFilename());
    item.setSaveDialogOptions({
      title: '保存文件',
      defaultPath: path.join(app.getPath('downloads'), name),
    });
  });
}

function runDevSmoke(dir: string, mainWin: BrowserWindow, startedCore: Core): void {
  // 运行时按动态路径加载，避免 esbuild 把开发用冒烟代码打进正式主包
  const smokePath = resolveSmokePath();
  const dynamicRequire = createRequire(smokePath);
  const mod = dynamicRequire(smokePath) as SmokeModule;
  void mod.runSmoke({
    dir,
    consoleWin: mainWin,
    openGreen: () => openOrFocusGreenWindow(startedCore.overlayUrl),
    finish: (code) => {
      smokeExitCode = code;
      closeSecondaryWindows();
      if (!mainWin.isDestroyed()) mainWin.close();
      scheduleAppQuit();
    },
  });
}

async function startApp(): Promise<void> {
  installAppMenu(app.isPackaged);
  // 直播期间阻止系统挂起进程，避免倒计时和弹幕被系统放慢
  powerBlockerId = powerSaveBlocker.start('prevent-app-suspension');

  const stateDir = smokeDir || app.getPath('userData');
  const dataDir = smokeDir || path.join(stateDir, '数据');
  const boundsPath = path.join(stateDir, '窗口位置.json');
  const cookieStore = createCookieStore(stateDir);

  const shell: Shell = {
    desktop: true,
    version: app.getVersion(),
    login: () => loginManager.open(),
    logout: async () => {
      loginManager.close();
      await cookieStore.clearCookie();
    },
    loadCookie: () => cookieStore.loadCookie(),
    saveCookie: (cookie) => cookieStore.saveCookie(cookie),
    green: (on, url) => setGreenWindow(on, url),
  };

  try {
    core = await startCore({dataDir, webDir: resolveWebDir(), shell});
  } catch {
    stopPowerBlocker();
    dialog.showErrorBox(APP_TITLE, '软件没能正常启动，请关掉后重试。');
    app.exit(1);
    return;
  }

  configureDefaultSession(core.consoleUrl);
  consoleWin = createConsoleWindow(core.consoleUrl, boundsPath);

  if (smokeDir) {
    runDevSmoke(smokeDir, consoleWin, core);
  }
}

function main(): void {
  if (!smokeDir && !app.requestSingleInstanceLock()) {
    app.quit();
    return;
  }

  app.on('second-instance', () => {
    focusWindow(consoleWin);
  });

  app.on('window-all-closed', () => {
    scheduleAppQuit();
  });

  // 全部窗口关完才进入 will-quit，避免在防误关取消退出时提前关掉本机服务
  app.on('will-quit', (event) => {
    stopPowerBlocker();
    if (!core && !quitCoordinator.isClosingOrDone()) {
      if (smokeExitCode !== null && smokeExitCode !== 0) {
        app.exit(smokeExitCode);
      }
      return;
    }
    if (quitCoordinator.handleWillQuit()) {
      event.preventDefault();
    }
  });

  app.on('quit', () => {
    quitCoordinator.cancelForceExit();
  });

  void app.whenReady().then(startApp);
}

main();
