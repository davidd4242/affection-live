import { randomBytes } from 'node:crypto';
import { access, mkdir, readdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Project, ProjectInfo } from '../shared/types.ts';
import {
  DEFAULT_PORT,
  LIMITS,
  defGift,
  defLook,
  defProgress,
  defVote,
  sampleStory,
} from '../shared/defaults.ts';
import type { Saved, Store } from './api.ts';
import {
  validateGift,
  validateLook,
  validateProgress,
  validateStory,
  validateTitle,
  validateVote,
} from './file.ts';

const ID_RE = /^[a-z0-9]+$/;
const ID_CHARS = 'abcdefghijklmnopqrstuvwxyz0123456789';
const ID_LEN = 10;
const COALESCE_MS = 300;
const RETRY_MS = 5000;
const BACKUP_INTERVAL_MS = 10 * 60 * 1000;
const ERR_SAVE_FAILED = '存不进去，可能是磁盘满了';

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const defaultSaved = (): Saved => ({
  theme: 'light',
  room: '',
  current: '',
  port: DEFAULT_PORT,
  guided: false,
});

const truncate = (s: string, max: number): string => {
  if (s.length <= max) return s;
  let end = max;
  if (end > 0) {
    const code = s.charCodeAt(end - 1);
    if (code >= 0xd800 && code <= 0xdbff) end -= 1;
  }
  return s.slice(0, end);
};

const parseSaved = (raw: unknown): Saved => {
  if (!isRecord(raw)) throw new Error('设置文件坏了');
  const def = defaultSaved();
  const theme =
    raw.theme === 'light' || raw.theme === 'dark' || raw.theme === 'system'
      ? raw.theme
      : def.theme;
  const room = typeof raw.room === 'string' ? raw.room : def.room;
  const current = typeof raw.current === 'string' && ID_RE.test(raw.current) ? raw.current : '';
  const port =
    typeof raw.port === 'number' && Number.isInteger(raw.port) && raw.port >= 1 && raw.port <= 65535
      ? raw.port
      : def.port;
  const guided = typeof raw.guided === 'boolean' ? raw.guided : def.guided;
  return { theme, room, current, port, guided };
};

const parseProjectFile = (raw: unknown, fileId: string, fallbackTime: number): Project => {
  if (!isRecord(raw)) throw new Error('工程文件坏了');
  const title = validateTitle(raw.title).trim() || '未命名剧情';
  const story = validateStory(raw.story);
  const vote = raw.vote !== undefined ? validateVote(raw.vote) : defVote();
  const gift = raw.gift !== undefined ? validateGift(raw.gift) : defGift();
  const look = raw.look !== undefined ? validateLook(raw.look) : defLook();
  const progress =
    raw.progress !== undefined
      ? validateProgress(raw.progress, story)
      : defProgress(story.start);
  const updated =
    typeof raw.updated === 'number' && Number.isFinite(raw.updated) && raw.updated >= 0
      ? raw.updated
      : fallbackTime;
  return { id: fileId, title, updated, story, vote, gift, look, progress };
};

const toInfo = (p: Project): ProjectInfo => {
  let asks = 0;
  let ends = 0;
  for (const c of p.story.cards) {
    if (c.kind === 'ask') asks += 1;
    else ends += 1;
  }
  return { id: p.id, title: p.title, updated: p.updated, asks, ends };
};

export const createStore = (
  dataDir: string,
  now: () => number = Date.now,
  onSave?: (error: string) => void,
): Store => {
  const settingsPath = join(dataDir, 'settings.json');
  const projectsDir = join(dataDir, 'projects');
  const backupDir = join(projectsDir, 'backup');

  let saved: Saved = defaultSaved();
  const projects = new Map<string, Project>();
  const lastBackup = new Map<string, number>();

  // 用版本号区分“需要落盘”“已派发”“已落盘”，避免并发写和失败重试互相覆盖状态
  const projectGen = new Map<string, number>();
  const projectDispatchedGen = new Map<string, number>();
  const projectSavedGen = new Map<string, number>();
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const retryTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const queues = new Map<string, Promise<void>>();

  let settingsGen = 0;
  let settingsDispatchedGen = 0;
  let settingsSavedGen = 0;
  let settingsRetryTimer: ReturnType<typeof setTimeout> | null = null;
  let settingsQueue: Promise<void> | null = null;

  const failedProjects = new Set<string>();
  let settingsFailed = false;
  let saveErrored = false;
  let tmpSeq = 0;

  const projectPath = (id: string): string => {
    if (!ID_RE.test(id)) throw new Error('找不到这个工程');
    return join(projectsDir, `${id}.json`);
  };

  const backupPath = (id: string): string => {
    if (!ID_RE.test(id)) throw new Error('找不到这个工程');
    return join(backupDir, `${id}.json`);
  };

  const writeAtomic = async (filePath: string, data: string | Buffer): Promise<void> => {
    const tmpPath = `${filePath}.tmp-${process.pid}-${++tmpSeq}`;
    try {
      await writeFile(tmpPath, data);
      await rename(tmpPath, filePath);
    } catch (err) {
      await unlink(tmpPath).catch(() => {});
      throw err;
    }
  };

  const quarantine = async (filePath: string): Promise<void> => {
    const base = `${filePath}.坏的-${now()}`;
    let target = base;
    let n = 1;
    while (true) {
      try {
        await access(target);
        target = `${base}-${n}`;
        n += 1;
      } catch {
        break;
      }
    }
    await rename(filePath, target);
  };

  const reportSaveError = (): void => {
    saveErrored = true;
    onSave?.(ERR_SAVE_FAILED);
  };

  const reportSaveRecoveredIfClean = (): void => {
    if (saveErrored && failedProjects.size === 0 && !settingsFailed) {
      saveErrored = false;
      onSave?.('');
    }
  };

  const clearProjectTimers = (id: string): void => {
    const coalesce = timers.get(id);
    if (coalesce) {
      clearTimeout(coalesce);
      timers.delete(id);
    }
    const retry = retryTimers.get(id);
    if (retry) {
      clearTimeout(retry);
      retryTimers.delete(id);
    }
  };

  const scheduleProjectRetry = (id: string): void => {
    if (!projects.has(id)) return;
    const coalesce = timers.get(id);
    if (coalesce) {
      clearTimeout(coalesce);
      timers.delete(id);
    }
    if (retryTimers.has(id)) return;
    const timer = setTimeout(() => {
      retryTimers.delete(id);
      flushOne(id);
    }, RETRY_MS);
    // 重试定时器不能阻止进程正常退出
    timer.unref();
    retryTimers.set(id, timer);
  };

  const scheduleSettingsRetry = (): void => {
    if (settingsRetryTimer) return;
    const timer = setTimeout(() => {
      settingsRetryTimer = null;
      flushSettings();
    }, RETRY_MS);
    timer.unref();
    settingsRetryTimer = timer;
  };

  const enqueueProject = (id: string, task: () => Promise<void>): Promise<void> => {
    const prev = queues.get(id) ?? Promise.resolve();
    const next = prev.catch(() => {}).then(task);
    queues.set(id, next);
    const cleanup = () => {
      if (queues.get(id) === next) queues.delete(id);
    };
    // 用双回调清理队列并吞掉后台未捕获异常，同时保留 next 本身的拒绝状态给 flush 感知
    next.then(cleanup, cleanup);
    return next;
  };

  const enqueueSettings = (task: () => Promise<void>): Promise<void> => {
    const prev = settingsQueue ?? Promise.resolve();
    const next = prev.catch(() => {}).then(task);
    settingsQueue = next;
    const cleanup = () => {
      if (settingsQueue === next) settingsQueue = null;
    };
    next.then(cleanup, cleanup);
    return next;
  };

  const writeProjectFile = async (id: string, text: string): Promise<void> => {
    const filePath = projectPath(id);
    const currentTime = now();
    const prevBackup = lastBackup.get(id);
    if (prevBackup === undefined || currentTime - prevBackup > BACKUP_INTERVAL_MS) {
      try {
        const oldData = await readFile(filePath);
        await writeAtomic(backupPath(id), oldData);
        lastBackup.set(id, currentTime);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
      }
    }
    await writeAtomic(filePath, text);
  };

  const attemptWriteProject = async (id: string): Promise<void> => {
    const snap = projects.get(id);
    if (!snap) return;
    const snapGen = projectGen.get(id) ?? 0;
    if ((projectSavedGen.get(id) ?? 0) >= snapGen) return;
    const text = JSON.stringify(snap, null, 1);
    try {
      await writeProjectFile(id, text);
    } catch (err) {
      // 写入途中工程已被删掉时，不再重标待写也不再重试
      if (!projects.has(id)) return;
      projectDispatchedGen.set(id, projectSavedGen.get(id) ?? 0);
      failedProjects.add(id);
      reportSaveError();
      scheduleProjectRetry(id);
      throw err;
    }
    if (!projects.has(id)) return;
    const nextSaved = Math.max(projectSavedGen.get(id) ?? 0, snapGen);
    projectSavedGen.set(id, nextSaved);
    projectDispatchedGen.set(id, Math.max(projectDispatchedGen.get(id) ?? 0, nextSaved));
    if (nextSaved >= (projectGen.get(id) ?? 0)) {
      const retry = retryTimers.get(id);
      if (retry) {
        clearTimeout(retry);
        retryTimers.delete(id);
      }
    }
    failedProjects.delete(id);
    reportSaveRecoveredIfClean();
  };

  const flushOne = (id: string): Promise<void> => {
    if (!projects.has(id)) return queues.get(id) ?? Promise.resolve();
    const gen = projectGen.get(id) ?? 0;
    const dispatched = projectDispatchedGen.get(id) ?? 0;
    if (dispatched >= gen) return queues.get(id) ?? Promise.resolve();
    projectDispatchedGen.set(id, gen);
    return enqueueProject(id, () => attemptWriteProject(id));
  };

  const attemptWriteSettings = async (): Promise<void> => {
    const snapGen = settingsGen;
    if (settingsSavedGen >= snapGen) return;
    const text = JSON.stringify(saved, null, 1);
    try {
      await writeAtomic(settingsPath, text);
    } catch (err) {
      settingsDispatchedGen = settingsSavedGen;
      settingsFailed = true;
      reportSaveError();
      scheduleSettingsRetry();
      throw err;
    }
    settingsSavedGen = Math.max(settingsSavedGen, snapGen);
    settingsDispatchedGen = Math.max(settingsDispatchedGen, settingsSavedGen);
    if (settingsSavedGen >= settingsGen && settingsRetryTimer) {
      clearTimeout(settingsRetryTimer);
      settingsRetryTimer = null;
    }
    settingsFailed = false;
    reportSaveRecoveredIfClean();
  };

  const flushSettings = (): Promise<void> => {
    if (settingsRetryTimer) {
      clearTimeout(settingsRetryTimer);
      settingsRetryTimer = null;
    }
    if (settingsDispatchedGen >= settingsGen) return settingsQueue ?? Promise.resolve();
    settingsDispatchedGen = settingsGen;
    return enqueueSettings(() => attemptWriteSettings());
  };

  const genId = (): string => {
    while (true) {
      const bytes = randomBytes(ID_LEN);
      let id = '';
      for (let i = 0; i < ID_LEN; i += 1) {
        id += ID_CHARS[bytes[i] % ID_CHARS.length];
      }
      if (!projects.has(id)) return id;
    }
  };

  const uniqueTitle = (rawBase: string): string => {
    const existing = new Set<string>();
    for (const p of projects.values()) existing.add(p.title);
    const base = truncate(rawBase.trim(), LIMITS.title) || '未命名剧情';
    if (!existing.has(base)) return base;
    let n = 2;
    while (true) {
      const suffix = ` ${n}`;
      const candidate = `${truncate(base, LIMITS.title - suffix.length)}${suffix}`;
      if (!existing.has(candidate)) return candidate;
      n += 1;
    }
  };

  const createInternal = (
    title: string,
    from?: Partial<Omit<Project, 'id' | 'title' | 'updated'>>,
  ): Project => {
    const id = genId();
    const story = from?.story ? structuredClone(from.story) : sampleStory();
    const vote = from?.vote ? structuredClone(from.vote) : defVote();
    const gift = from?.gift ? structuredClone(from.gift) : defGift();
    const look = from?.look ? structuredClone(from.look) : defLook();
    const progress = from?.progress ? structuredClone(from.progress) : defProgress(story.start);
    const p: Project = {
      id,
      title: uniqueTitle(title),
      updated: now(),
      story,
      vote,
      gift,
      look,
      progress,
    };
    projects.set(id, p);
    projectGen.set(id, 1);
    projectDispatchedGen.set(id, 0);
    projectSavedGen.set(id, 0);
    flushOne(id);
    return structuredClone(p);
  };

  const hasUnsavedProjects = (): boolean => {
    for (const [id, gen] of projectGen) {
      if ((projectDispatchedGen.get(id) ?? 0) < gen) return true;
    }
    return false;
  };

  const store: Store = {
    async init(): Promise<void> {
      await mkdir(projectsDir, { recursive: true });
      await mkdir(backupDir, { recursive: true });

      for (const id of [...timers.keys(), ...retryTimers.keys()]) {
        clearProjectTimers(id);
      }
      if (settingsRetryTimer) {
        clearTimeout(settingsRetryTimer);
        settingsRetryTimer = null;
      }

      projects.clear();
      lastBackup.clear();
      projectGen.clear();
      projectDispatchedGen.clear();
      projectSavedGen.clear();
      failedProjects.clear();
      settingsGen = 0;
      settingsDispatchedGen = 0;
      settingsSavedGen = 0;
      settingsFailed = false;
      saveErrored = false;
      saved = defaultSaved();

      // 读 settings.json，坏文件改名保留
      try {
        const rawText = await readFile(settingsPath, 'utf8');
        try {
          saved = parseSaved(JSON.parse(rawText));
        } catch {
          await quarantine(settingsPath);
          saved = defaultSaved();
        }
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
      }

      // 扫描 projects/*.json
      const entries = await readdir(projectsDir, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
        const fullPath = join(projectsDir, entry.name);
        const fileId = entry.name.slice(0, -5);
        if (!ID_RE.test(fileId)) {
          await quarantine(fullPath);
          continue;
        }
        try {
          const rawText = await readFile(fullPath, 'utf8');
          const p = parseProjectFile(JSON.parse(rawText), fileId, now());
          projects.set(fileId, p);
          projectGen.set(fileId, 0);
          projectDispatchedGen.set(fileId, 0);
          projectSavedGen.set(fileId, 0);
        } catch {
          await quarantine(fullPath);
        }
      }

      // 读已有备份时间，重启后不重复覆盖刚备好的文件
      const backupEntries = await readdir(backupDir, { withFileTypes: true });
      const currentTime = now();
      for (const entry of backupEntries) {
        if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
        const fileId = entry.name.slice(0, -5);
        if (!projects.has(fileId)) continue;
        try {
          const info = await stat(join(backupDir, entry.name));
          const mtime = Math.floor(info.mtimeMs);
          if (mtime <= currentTime) {
            lastBackup.set(fileId, mtime);
          }
        } catch {
          // 忽略无法读取的备份元信息
        }
      }

      if (projects.size === 0) {
        createInternal('示例剧情');
      }

      if (!saved.current || !projects.has(saved.current)) {
        const first = store.list()[0];
        if (first) {
          saved = { ...saved, current: first.id };
          settingsGen += 1;
          flushSettings();
        }
      }

      await store.flush();
    },

    settings(): Saved {
      return { ...saved };
    },

    async saveSettings(p: Partial<Saved>): Promise<void> {
      const next = { ...saved };
      if (p.theme === 'light' || p.theme === 'dark' || p.theme === 'system') {
        next.theme = p.theme;
      }
      if (typeof p.room === 'string') {
        next.room = p.room;
      }
      if (typeof p.current === 'string' && (p.current === '' || ID_RE.test(p.current))) {
        next.current = p.current;
      }
      if (
        typeof p.port === 'number' &&
        Number.isInteger(p.port) &&
        p.port >= 1 &&
        p.port <= 65535
      ) {
        next.port = p.port;
      }
      if (typeof p.guided === 'boolean') {
        next.guided = p.guided;
      }
      saved = next;
      settingsGen += 1;
      await flushSettings();
    },

    list(): ProjectInfo[] {
      return Array.from(projects.values())
        .sort((a, b) => b.updated - a.updated)
        .map(toInfo);
    },

    get(id: string): Project {
      if (!ID_RE.test(id)) throw new Error('找不到这个工程');
      const p = projects.get(id);
      if (!p) throw new Error('找不到这个工程');
      return structuredClone(p);
    },

    put(p: Project): void {
      if (!ID_RE.test(p.id) || !projects.has(p.id)) {
        throw new Error('找不到这个工程');
      }
      const snap = structuredClone(p);
      snap.updated = now();
      projects.set(p.id, snap);
      projectGen.set(p.id, (projectGen.get(p.id) ?? 0) + 1);
      if (!timers.has(p.id) && !retryTimers.has(p.id)) {
        const timer = setTimeout(() => {
          timers.delete(p.id);
          flushOne(p.id);
        }, COALESCE_MS);
        timers.set(p.id, timer);
      }
    },

    async flush(): Promise<void> {
      while (true) {
        for (const [id, timer] of timers) {
          clearTimeout(timer);
          timers.delete(id);
        }
        for (const [id, timer] of retryTimers) {
          clearTimeout(timer);
          retryTimers.delete(id);
        }
        if (settingsRetryTimer) {
          clearTimeout(settingsRetryTimer);
          settingsRetryTimer = null;
        }
        for (const [id, gen] of projectGen) {
          if ((projectDispatchedGen.get(id) ?? 0) < gen) {
            flushOne(id);
          }
        }
        if (settingsDispatchedGen < settingsGen) {
          flushSettings();
        }

        const pending: Promise<void>[] = [...queues.values()];
        if (settingsQueue) pending.push(settingsQueue);
        if (pending.length === 0) break;

        const results = await Promise.allSettled(pending);
        const failed = results.find(
          (r): r is PromiseRejectedResult => r.status === 'rejected',
        );
        if (failed) throw failed.reason;

        if (
          timers.size === 0 &&
          retryTimers.size === 0 &&
          !settingsRetryTimer &&
          !hasUnsavedProjects() &&
          settingsDispatchedGen >= settingsGen &&
          queues.size === 0 &&
          !settingsQueue
        ) {
          break;
        }
      }
    },

    create(title: string, from?: Partial<Omit<Project, 'id' | 'title' | 'updated'>>): Project {
      return createInternal(title, from);
    },

    copy(id: string): Project {
      if (!ID_RE.test(id)) throw new Error('找不到这个工程');
      const src = projects.get(id);
      if (!src) throw new Error('找不到这个工程');
      const suffix = ' 副本';
      const cleanSrc = src.title.trim() || '未命名剧情';
      const baseTitle = `${truncate(cleanSrc, LIMITS.title - suffix.length)}${suffix}`;
      return createInternal(baseTitle, {
        story: src.story,
        vote: src.vote,
        gift: src.gift,
        look: src.look,
        progress: src.progress,
      });
    },

    remove(id: string): void {
      if (!ID_RE.test(id) || !projects.has(id)) {
        throw new Error('找不到这个工程');
      }
      clearProjectTimers(id);
      projects.delete(id);
      lastBackup.delete(id);
      projectGen.delete(id);
      projectDispatchedGen.delete(id);
      projectSavedGen.delete(id);
      failedProjects.delete(id);

      const filePath = projectPath(id);
      enqueueProject(id, async () => {
        try {
          await unlink(filePath);
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
        }
      });

      if (projects.size === 0) {
        createInternal('示例剧情');
      }

      if (saved.current === id) {
        const first = store.list()[0];
        saved = { ...saved, current: first ? first.id : '' };
        settingsGen += 1;
        flushSettings();
      }
    },
  };

  return store;
};
