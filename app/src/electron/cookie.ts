/* 登录凭证的本机加密存取：不能加密时只放内存，文件不存在时不碰钥匙串 */
import {mkdir, readFile, rename, rm, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {safeStorage} from 'electron';

export type CookieStore = {
  loadCookie(): Promise<string>;
  saveCookie(cookie: string): Promise<void>;
  clearCookie(): Promise<void>;
};

export function createCookieStore(dir: string): CookieStore {
  const filePath = path.join(dir, '登录信息');
  let memoryCookie = '';

  async function canEncrypt(): Promise<boolean> {
    try {
      return await safeStorage.isAsyncEncryptionAvailable();
    } catch {
      return false;
    }
  }

  async function writeEncrypted(cookie: string): Promise<boolean> {
    const tmpPath = `${filePath}.tmp-${process.pid}-${Date.now()}`;
    try {
      const encrypted = await safeStorage.encryptStringAsync(cookie);
      await mkdir(dir, {recursive: true});
      await writeFile(tmpPath, encrypted, {mode: 0o600});
      await rename(tmpPath, filePath);
      return true;
    } catch {
      await rm(tmpPath, {force: true}).catch(() => {});
      return false;
    }
  }

  async function loadCookie(): Promise<string> {
    if (memoryCookie) return memoryCookie;

    let raw: Buffer;
    try {
      raw = await readFile(filePath);
    } catch {
      // 文件不存在时绝不调用 safeStorage，避免 macOS 无登录态时弹钥匙串提示
      return '';
    }

    if (raw.length === 0) {
      await rm(filePath, {force: true}).catch(() => {});
      return '';
    }

    if (!(await canEncrypt())) {
      await rm(filePath, {force: true}).catch(() => {});
      return '';
    }

    try {
      const decrypted = await safeStorage.decryptStringAsync(raw);
      if (decrypted.shouldReEncrypt && decrypted.result) {
        void writeEncrypted(decrypted.result);
      }
      return decrypted.result;
    } catch {
      // 密钥失效或文件损坏时直接清理，让用户重新扫码
      await rm(filePath, {force: true}).catch(() => {});
      return '';
    }
  }

  async function saveCookie(cookie: string): Promise<void> {
    if (!cookie) {
      memoryCookie = '';
      await rm(filePath, {force: true}).catch(() => {});
      return;
    }

    if ((await canEncrypt()) && (await writeEncrypted(cookie))) {
      memoryCookie = '';
      return;
    }

    // 无法加密时绝不明文落盘，仅暂存内存
    memoryCookie = cookie;
    await rm(filePath, {force: true}).catch(() => {});
  }

  return {
    loadCookie,
    saveCookie,
    clearCookie: () => saveCookie(''),
  };
}
