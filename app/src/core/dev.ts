import { readFileSync, realpathSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Shell } from './api.ts';
import { createCore } from './index.ts';

const MSG_LOGIN_DESKTOP_ONLY = '请在软件里登录';

const readVersion = (): string => {
  try {
    const pkgPath = resolve(dirname(fileURLToPath(import.meta.url)), '../../package.json');
    const parsed = JSON.parse(readFileSync(pkgPath, 'utf8')) as { version?: unknown };
    return typeof parsed.version === 'string' && parsed.version ? parsed.version : '0.3.0';
  } catch {
    return '0.3.0';
  }
};

export const createDevShell = (version = readVersion()): Shell => ({
  desktop: false,
  version,
  async login() {
    throw new Error(MSG_LOGIN_DESKTOP_ONLY);
  },
  async logout() {
    throw new Error(MSG_LOGIN_DESKTOP_ONLY);
  },
  // 命令行模式不落盘任何登录信息
  async loadCookie() {
    return '';
  },
  async saveCookie() {},
  green() {},
});

const isMainEntry = (): boolean => {
  const arg = process.argv[1];
  if (!arg) return false;
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(resolve(arg));
  } catch {
    return resolve(fileURLToPath(import.meta.url)) === resolve(arg);
  }
};

if (isMainEntry()) {
  const dataDir = resolve(process.argv[2] ?? '.dev-data');
  const webDir = resolve(process.argv[3] ?? 'dist/web');

  createCore({
    dataDir,
    webDir,
    shell: createDevShell(),
  })
    .then((core) => {
      console.log('本机服务已启动');
      console.log(`中控台地址：${core.consoleUrl}`);
      console.log(`OBS 地址：${core.overlayUrl}`);

      let stopping = false;
      const stop = () => {
        if (stopping) return;
        stopping = true;
        void core.close().finally(() => {
          process.exit(0);
        });
      };

      process.on('SIGINT', stop);
      process.on('SIGTERM', stop);
    })
    .catch((err: unknown) => {
      const msg = err instanceof Error && err.message ? err.message : '启动失败';
      console.error(`启动失败：${msg}`);
      process.exit(1);
    });
}
