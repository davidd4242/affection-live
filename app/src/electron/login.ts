/* B 站扫码登录独立窗口：临时内存会话，取到所需字段后立即清理 */
import {BrowserWindow, dialog, session} from 'electron';
import {hasBiliLoginReady, isLoginUrlAllowed, pickBiliCookie} from './util.ts';

const LOGIN_URL = 'https://passport.bilibili.com/login';
const LOGIN_TITLE = '用手机 B 站扫码';
const BUVID_WAIT_MS = 2000;

export type LoginManager = {
  open(): Promise<string>;
  close(): void;
};

export function createLoginManager(): LoginManager {
  let seq = 0;
  let pending: {win: BrowserWindow; promise: Promise<string>} | null = null;

  function open(): Promise<string> {
    if (pending) {
      if (!pending.win.isDestroyed()) {
        if (pending.win.isMinimized()) pending.win.restore();
        pending.win.show();
        pending.win.focus();
      }
      return pending.promise;
    }

    // 不带 persist: 前缀，登录态和缓存只存在临时内存会话里
    const partition = `bili-login-${++seq}`;
    const ses = session.fromPartition(partition);
    ses.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
    ses.setPermissionCheckHandler(() => false);
    ses.on('will-download', (event) => event.preventDefault());

    const win = new BrowserWindow({
      width: 960,
      height: 700,
      show: false,
      title: LOGIN_TITLE,
      webPreferences: {
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        devTools: false,
        partition,
      },
    });
    if (process.platform !== 'darwin') {
      win.setMenuBarVisibility(false);
    }

    // 锁定标题，防止网页标题变动或意外带入敏感信息
    win.on('page-title-updated', (event) => event.preventDefault());
    win.setTitle(LOGIN_TITLE);

    win.webContents.setWindowOpenHandler(() => ({action: 'deny'}));
    win.webContents.on('will-navigate', (event) => {
      if (event.isMainFrame && !isLoginUrlAllowed(event.url)) {
        event.preventDefault();
      }
    });
    win.webContents.on('will-redirect', (event) => {
      if (event.isMainFrame && !isLoginUrlAllowed(event.url)) {
        event.preventDefault();
      }
    });

    const promise = new Promise<string>((resolve) => {
      let settled = false;
      let checking = false;
      let recheck = false;
      let buvidTimer: ReturnType<typeof setTimeout> | null = null;

      const finish = async (result: string) => {
        if (settled) return;
        settled = true;
        if (buvidTimer !== null) {
          clearTimeout(buvidTimer);
          buvidTimer = null;
        }
        ses.cookies.off('changed', onTrigger);
        if (pending?.win === win) pending = null;
        if (!win.isDestroyed()) win.close();
        await Promise.allSettled([ses.clearStorageData(), ses.clearCache()]);
        resolve(result);
      };

      const inspect = async () => {
        if (settled) return;
        if (checking) {
          recheck = true;
          return;
        }
        checking = true;
        try {
          do {
            recheck = false;
            let cookies: Electron.Cookie[];
            try {
              cookies = await ses.cookies.get({});
            } catch {
              cookies = [];
            }
            if (settled) break;

            const {hasSessdata, hasBuvid3} = hasBiliLoginReady(cookies);
            if (hasSessdata && hasBuvid3) {
              await finish(pickBiliCookie(cookies));
              break;
            }
            if (hasSessdata && buvidTimer === null) {
              // SESSDATA 到手后再多等最多 2 秒看 buvid3 是否写入，超时就直接返回已有字段
              buvidTimer = setTimeout(() => {
                buvidTimer = null;
                if (settled) return;
                void ses.cookies.get({}).then(
                  (latest) => finish(pickBiliCookie(latest)),
                  () => finish(''),
                );
              }, BUVID_WAIT_MS);
            }
          } while (recheck && !settled);
        } finally {
          checking = false;
        }
      };

      const onTrigger = () => {
        void inspect();
      };

      ses.cookies.on('changed', onTrigger);
      win.webContents.on('did-finish-load', onTrigger);
      win.webContents.on('did-navigate', onTrigger);

      win.once('ready-to-show', () => {
        if (!settled && !win.isDestroyed()) win.show();
      });

      win.webContents.on('did-fail-load', (_event, code, _desc, _url, isMainFrame) => {
        if (!isMainFrame || settled || code === -3) return;
        dialog.showErrorBox('好感度互动', '打不开 B 站登录页，请检查网络后再试。');
        void finish('');
      });

      win.on('closed', () => {
        void finish('');
      });

      void win.loadURL(LOGIN_URL).catch(() => {});
    });

    pending = {win, promise};
    return promise;
  }

  function close(): void {
    if (pending && !pending.win.isDestroyed()) {
      pending.win.close();
    }
  }

  return {open, close};
}
