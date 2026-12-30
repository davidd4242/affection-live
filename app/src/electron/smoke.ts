/* 仅开发态使用的冒烟截图模块（不打进主包，也不进安装包） */
import {mkdir, writeFile} from 'node:fs/promises';
import path from 'node:path';
import type {BrowserWindow} from 'electron';

export type SmokeOptions = {
  dir: string;
  consoleWin: BrowserWindow;
  openGreen(): BrowserWindow;
  finish(code: number): void;
};

const LOAD_TIMEOUT_MS = 15_000;
const SETTLE_MS = 800;

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function waitWindowReady(win: BrowserWindow): Promise<void> {
  return new Promise((resolve, reject) => {
    if (win.isDestroyed()) {
      reject(new Error('窗口已关闭'));
      return;
    }
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error('页面加载超时'));
    }, LOAD_TIMEOUT_MS);

    const onLoaded = () => {
      cleanup();
      resolve();
    };
    const onFail = (_e: Electron.Event, code: number, _desc: string, _url: string, isMainFrame: boolean) => {
      if (!isMainFrame || code === -3) return;
      cleanup();
      reject(new Error('页面加载失败'));
    };
    const onClosed = () => {
      cleanup();
      reject(new Error('窗口提前关闭'));
    };
    const cleanup = () => {
      clearTimeout(timer);
      if (!win.isDestroyed()) {
        win.webContents.off('did-finish-load', onLoaded);
        win.webContents.off('did-fail-load', onFail);
        win.off('closed', onClosed);
      }
    };

    if (!win.webContents.isLoading() && win.webContents.getURL()) {
      cleanup();
      resolve();
      return;
    }

    win.webContents.once('did-finish-load', onLoaded);
    win.webContents.on('did-fail-load', onFail);
    win.once('closed', onClosed);
  });
}

async function captureToFile(win: BrowserWindow, outPath: string): Promise<void> {
  await waitWindowReady(win);
  // 给网页连接本机服务并完成首帧绘制留出短暂时间
  await delay(SETTLE_MS);
  if (win.isDestroyed()) throw new Error('窗口已关闭');
  const image = await win.webContents.capturePage();
  await writeFile(outPath, image.toPNG());
}

export async function runSmoke(opts: SmokeOptions): Promise<void> {
  try {
    await mkdir(opts.dir, {recursive: true});
    await captureToFile(opts.consoleWin, path.join(opts.dir, 'console.png'));
    const greenWin = opts.openGreen();
    await captureToFile(greenWin, path.join(opts.dir, 'green.png'));
    opts.finish(0);
  } catch {
    process.stderr.write('自动截图检查失败\n');
    opts.finish(1);
  }
}
