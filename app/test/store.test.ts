import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { chmod, mkdtemp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { Store } from '../src/core/api.ts';
import { DEFAULT_PORT, LIMITS, defGift, defLook, defVote, newProject } from '../src/shared/defaults.ts';
import { createStore } from '../src/core/store.ts';

const execFileAsync = promisify(execFile);

// 确认 createStore 满足任务书签名
const createDefaultStore: (
  dataDir: string,
  now?: () => number,
  onSave?: (error: string) => void,
) => Store = createStore;

const makeTempDir = () => mkdtemp(join(tmpdir(), 'aff-store-test-'));

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

test('init 空目录自动建示例剧情并落盘，theme 默认 light，settings 可持久化', async (t) => {
  const dir = await makeTempDir();
  t.after(() => rm(dir, { recursive: true, force: true }));

  const saveEvents: string[] = [];
  const store = createDefaultStore(dir, Date.now, (e) => saveEvents.push(e));
  await store.init();

  const list = store.list();
  assert.equal(list.length, 1);
  assert.equal(list[0].title, '示例剧情');
  assert.match(list[0].id, /^[a-z0-9]+$/);
  assert.equal(list[0].asks, 3);
  assert.equal(list[0].ends, 2);

  const s0 = store.settings();
  assert.equal(s0.theme, 'light');
  assert.equal(s0.port, DEFAULT_PORT);
  assert.equal(s0.current, list[0].id);

  await store.saveSettings({ theme: 'dark', room: '12345', port: 18521 });
  // 从未失败过就不应调用 onSave
  assert.deepStrictEqual(saveEvents, []);

  // 重新启动后能读回来
  const store2 = createStore(dir);
  await store2.init();
  assert.deepStrictEqual(store2.settings(), {
    theme: 'dark',
    room: '12345',
    current: list[0].id,
    port: 18521,
    guided: false,
  });
  assert.equal(store2.list().length, 1);
  assert.equal(store2.get(list[0].id).title, '示例剧情');
});

test('旧 settings.json 没有 guided 时当 false，保存 guided: true 可持久化', async (t) => {
  const dir = await makeTempDir();
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(
    join(dir, 'settings.json'),
    JSON.stringify({ theme: 'dark', room: '12345', current: '', port: DEFAULT_PORT }),
    'utf8',
  );

  const store = createStore(dir);
  await store.init();
  assert.equal(store.settings().guided, false);

  await store.saveSettings({ guided: true });
  const store2 = createStore(dir);
  await store2.init();
  assert.equal(store2.settings().guided, true);
  assert.equal(store2.settings().theme, 'dark');
  assert.equal(store2.settings().room, '12345');
});

test('已有 settings.json 里合法 theme 保留，缺少或非法时回退 light', async (t) => {
  for (const [input, expected] of [
    [{ theme: 'system', room: '', current: '', port: DEFAULT_PORT }, 'system'],
    [{ theme: 'dark', room: '', current: '', port: DEFAULT_PORT }, 'dark'],
    [{ room: '88', current: '', port: DEFAULT_PORT }, 'light'],
    [{ theme: 'invalid', room: '88', current: '', port: DEFAULT_PORT }, 'light'],
  ] as const) {
    const dir = await makeTempDir();
    t.after(() => rm(dir, { recursive: true, force: true }));
    await writeFile(join(dir, 'settings.json'), JSON.stringify(input), 'utf8');

    const store = createStore(dir);
    await store.init();
    assert.equal(store.settings().theme, expected);
  }
});

test('create、copy 重名编号与 remove 至少保留一个示例', async (t) => {
  const dir = await makeTempDir();
  t.after(() => rm(dir, { recursive: true, force: true }));

  let fakeNow = 1_700_000_000_000;
  const store = createStore(dir, () => ++fakeNow);
  await store.init();

  const initialId = store.list()[0].id;
  const p1 = store.create('测试剧情');
  const p2 = store.create('测试剧情');
  const p3 = store.create('测试剧情');
  assert.equal(p1.title, '测试剧情');
  assert.equal(p2.title, '测试剧情 2');
  assert.equal(p3.title, '测试剧情 3');

  const c1 = store.copy(p1.id);
  const c2 = store.copy(p1.id);
  const c3 = store.copy(p1.id);
  assert.equal(c1.title, '测试剧情 副本');
  assert.equal(c2.title, '测试剧情 副本 2');
  assert.equal(c3.title, '测试剧情 副本 3');
  assert.notEqual(c1.id, p1.id);
  assert.match(c1.id, /^[a-z0-9]+$/);

  // 长标题重名截断不超 LIMITS.title
  const longBase = '长'.repeat(LIMITS.title);
  const l1 = store.create(longBase);
  const l2 = store.create(longBase);
  const lCopy = store.copy(l1.id);
  assert.equal(l1.title.length, LIMITS.title);
  assert.equal(l2.title.length, LIMITS.title);
  assert.equal(lCopy.title.length, LIMITS.title);
  assert.notEqual(l1.title, l2.title);

  // 删掉所有工程后自动补回一个示例剧情
  for (const item of store.list()) {
    store.remove(item.id);
  }
  await store.flush();

  const after = store.list();
  assert.equal(after.length, 1);
  assert.equal(after[0].title, '示例剧情');
  assert.notEqual(after[0].id, initialId);
  assert.equal(store.settings().current, after[0].id);

  // 硬盘上只剩新的那一个 json 文件
  const files = (await readdir(join(dir, 'projects'))).filter((f) => f.endsWith('.json'));
  assert.deepStrictEqual(files, [`${after[0].id}.json`]);
});

test('不接受外部非法 id 当路径', async (t) => {
  const dir = await makeTempDir();
  t.after(() => rm(dir, { recursive: true, force: true }));

  const store = createDefaultStore(dir);
  await store.init();
  const valid = store.get(store.list()[0].id);

  const badIds = ['../settings', '../../etc/passwd', 'a/b', 'a\\b', 'ABC', 'abc.json', 'nonexistent'];
  for (const bad of badIds) {
    assert.throws(() => store.get(bad), { message: '找不到这个工程' });
    assert.throws(() => store.copy(bad), { message: '找不到这个工程' });
    assert.throws(() => store.remove(bad), { message: '找不到这个工程' });
    assert.throws(() => store.put({ ...valid, id: bad }), { message: '找不到这个工程' });
  }
});

test('put 300 毫秒内合并写入，无残留临时文件，flush 立即落盘', async (t) => {
  const dir = await makeTempDir();
  t.after(() => rm(dir, { recursive: true, force: true }));

  const store = createDefaultStore(dir);
  await store.init();
  const id = store.list()[0].id;
  const projPath = join(dir, 'projects', `${id}.json`);

  // 连续修改 20 次
  for (let i = 1; i <= 20; i += 1) {
    const p = store.get(id);
    p.title = `连改-${i}`;
    store.put(p);
  }
  // 内存里立刻是最新值，硬盘在 300ms 合并窗口内还没落盘
  assert.equal(store.get(id).title, '连改-20');
  const beforeDisk = JSON.parse(await readFile(projPath, 'utf8'));
  assert.equal(beforeDisk.title, '示例剧情');

  // 等待超过 300ms 后合并写入一次
  await sleep(380);
  const afterDisk = JSON.parse(await readFile(projPath, 'utf8'));
  assert.equal(afterDisk.title, '连改-20');

  // 确认没有残留 .tmp 文件
  const entries = await readdir(join(dir, 'projects'));
  assert.equal(entries.some((f) => f.includes('.tmp-')), false);

  // flush 可以不等 300ms 直接落盘
  const p = store.get(id);
  p.title = '立刻落盘';
  store.put(p);
  await store.flush();
  const flushed = JSON.parse(await readFile(projPath, 'utf8'));
  assert.equal(flushed.title, '立刻落盘');
});

test('每个工程写之前距上次备份超过 10 分钟才复制旧版到 backup', async (t) => {
  const dir = await makeTempDir();
  t.after(() => rm(dir, { recursive: true, force: true }));

  let fakeNow = 1_700_000_000_000;
  const store = createStore(dir, () => fakeNow);
  await store.init();

  const p = store.create('版本零');
  await store.flush();
  const backupFile = join(dir, 'projects', 'backup', `${p.id}.json`);

  // 首次新建时磁盘没有旧文件，还没有备份
  await assert.rejects(() => readFile(backupFile, 'utf8'));

  // 第一次覆盖写：之前没备份过，旧版（版本零）进入 backup
  fakeNow += 1000;
  p.title = '版本一';
  store.put(p);
  await store.flush();
  assert.equal(JSON.parse(await readFile(backupFile, 'utf8')).title, '版本零');

  // 5 分钟后再改：未满 10 分钟，backup 保持版本零不变
  fakeNow += 5 * 60 * 1000;
  p.title = '版本二';
  store.put(p);
  await store.flush();
  assert.equal(JSON.parse(await readFile(backupFile, 'utf8')).title, '版本零');

  // 再过 5 分钟零 1 毫秒（距上次备份超过 10 分钟）：把磁盘上的旧版（版本二）备份下来
  fakeNow += 5 * 60 * 1000 + 1;
  p.title = '版本三';
  store.put(p);
  await store.flush();
  assert.equal(JSON.parse(await readFile(backupFile, 'utf8')).title, '版本二');
  assert.equal(
    JSON.parse(await readFile(join(dir, 'projects', `${p.id}.json`), 'utf8')).title,
    '版本三',
  );
});

test('启动时坏文件改名成 <原名>.坏的-<时间戳>、跳过、不崩溃、不删除', async (t) => {
  const dir = await makeTempDir();
  t.after(() => rm(dir, { recursive: true, force: true }));

  const projectsDir = join(dir, 'projects');
  await mkdir(projectsDir, { recursive: true });

  // 写入坏的 settings.json 和多个坏工程文件
  await writeFile(join(dir, 'settings.json'), '{bad settings', 'utf8');
  await writeFile(join(projectsDir, 'bad1.json'), '{broken json', 'utf8');
  await writeFile(join(projectsDir, 'bad2.json'), JSON.stringify({ title: '缺 story' }), 'utf8');
  await writeFile(join(projectsDir, 'bad_name.json'), '{}', 'utf8');

  // 同时放一个好工程
  const fixedNow = 1_700_000_000_123;
  const seedDir = await makeTempDir();
  t.after(() => rm(seedDir, { recursive: true, force: true }));
  const seeder = createStore(seedDir);
  await seeder.init();
  const good = seeder.create('好工程');
  await seeder.flush();
  const goodRaw = await readFile(join(seedDir, 'projects', `${good.id}.json`), 'utf8');
  await writeFile(join(projectsDir, `${good.id}.json`), goodRaw, 'utf8');

  const store = createStore(dir, () => fixedNow);
  await store.init();

  // 好工程正常加载，没有误建示例剧情
  assert.deepStrictEqual(
    store.list().map((x) => x.title),
    ['好工程'],
  );
  assert.equal(store.settings().theme, 'light');
  assert.equal(store.settings().port, DEFAULT_PORT);
  assert.equal(store.settings().current, good.id);

  // 坏文件改名且原文保留
  const rootEntries = await readdir(dir);
  const badSet = rootEntries.find((f) => f.startsWith('settings.json.坏的-'));
  assert.ok(badSet);
  assert.equal(await readFile(join(dir, badSet), 'utf8'), '{bad settings');

  const projEntries = await readdir(projectsDir);
  const bad1 = projEntries.find((f) => f.startsWith('bad1.json.坏的-'));
  const bad2 = projEntries.find((f) => f.startsWith('bad2.json.坏的-'));
  const badName = projEntries.find((f) => f.startsWith('bad_name.json.坏的-'));
  assert.ok(bad1);
  assert.ok(bad2);
  assert.ok(badName);
  assert.equal(await readFile(join(projectsDir, bad1), 'utf8'), '{broken json');

  // 再次启动不会重复处理已改名的坏文件
  const store2 = createStore(dir, () => fixedNow + 5000);
  await store2.init();
  const projEntries2 = await readdir(projectsDir);
  assert.deepStrictEqual(projEntries2.sort(), projEntries.sort());
});

test('全部工程都损坏时全部改名保留，并自动补建示例剧情', async (t) => {
  const dir = await makeTempDir();
  t.after(() => rm(dir, { recursive: true, force: true }));

  const projectsDir = join(dir, 'projects');
  await mkdir(projectsDir, { recursive: true });
  await writeFile(join(projectsDir, 'onlybad.json'), 'not-json', 'utf8');

  const store = createStore(dir, () => 1_700_000_001_000);
  await store.init();

  assert.equal(store.list().length, 1);
  assert.equal(store.list()[0].title, '示例剧情');

  const entries = await readdir(projectsDir);
  assert.ok(entries.includes('onlybad.json.坏的-1700000001000'));
});

test('put 待写入期间调用 remove 不会把已删除文件写回磁盘', async (t) => {
  const dir = await makeTempDir();
  t.after(() => rm(dir, { recursive: true, force: true }));

  const store = createStore(dir);
  await store.init();

  const p = store.create('临时工程');
  await store.flush();
  p.title = '刚改过';
  store.put(p);
  store.remove(p.id);
  await store.flush();

  await sleep(360);
  const files = await readdir(join(dir, 'projects'));
  assert.equal(files.includes(`${p.id}.json`), false);
});

test('重启后复用已有备份时间戳，10 分钟内不覆盖刚备好的文件', async (t) => {
  const dir = await makeTempDir();
  t.after(() => rm(dir, { recursive: true, force: true }));

  const store1 = createStore(dir);
  await store1.init();
  const p = store1.create('原版');
  await store1.flush();

  // 第一次修改触发备份（内容为“原版”）
  p.title = '修改一';
  store1.put(p);
  await store1.flush();

  // 重启后立刻再改一次：距备份不足 10 分钟，备份仍保持“原版”
  const store2 = createStore(dir);
  await store2.init();
  const loaded = store2.get(p.id);
  assert.equal(loaded.title, '修改一');
  loaded.title = '修改二';
  store2.put(loaded);
  await store2.flush();

  const backupRaw = JSON.parse(
    await readFile(join(dir, 'projects', 'backup', `${p.id}.json`), 'utf8'),
  );
  assert.equal(backupRaw.title, '原版');
});

test('旧存档缺少 barStyle/barColor/side/mini/miniAfter/pick 时正常打开，补上默认值且保留其他外观与设置', async (t) => {
  const dir = await makeTempDir();
  t.after(() => rm(dir, { recursive: true, force: true }));

  const projectsDir = join(dir, 'projects');
  await mkdir(projectsDir, { recursive: true });

  const base = newProject('oldproj01', '旧版存档工程');
  base.updated = 1_700_000_123_456;
  const legacyVote = { danmaku: false, seconds: 45, once: false, grace: 5, tie: 10, floor: 8 };
  const legacyGift = {
    votes: false,
    aff: true,
    table: [{ id: 'g1', name: '小花', icon: 'https://example.com/g.png', price: 5, votes: 2, aff: 1 }],
    other: { votes: 1, aff: 0 },
  };
  base.progress = {
    aff: 35,
    wait: ['b'],
    done: ['a'],
    asked2: [],
    path: [{ card: 'a', option: 0 }],
    over: '',
  };
  const legacyLook = {
    name: '旧档角色',
    avatar: 'data:image/png;base64,AAAA',
    c1: '#112233',
    c2: '#445566',
    base: 80,
    fill: 'right' as const,
    layout: 'column' as const,
    skin: 'glass' as const,
    bar: 'right' as const,
    place: 'low' as const,
    scale: 115,
    showQuestion: false,
    showEnd: false,
    speed: 'fast' as const,
  };
  const legacyDisk = { ...base, vote: legacyVote, gift: legacyGift, look: legacyLook };
  await writeFile(join(projectsDir, 'oldproj01.json'), JSON.stringify(legacyDisk, null, 1), 'utf8');

  const store = createStore(dir);
  await store.init();

  // 没有被判成坏文件，也没有误建示例剧情
  const entries = await readdir(projectsDir);
  assert.equal(entries.some((f) => f.includes('.坏的-')), false);
  assert.deepStrictEqual(
    store.list().map((item) => item.id),
    ['oldproj01'],
  );

  const loaded = store.get('oldproj01');
  const dl = defLook();
  const dv = defVote();
  const dg = defGift();
  assert.deepStrictEqual(loaded.look, {
    ...legacyLook,
    barStyle: dl.barStyle,
    barColor: dl.barColor,
    side: dl.side,
  });
  assert.equal(loaded.title, '旧版存档工程');
  assert.equal(loaded.updated, 1_700_000_123_456);
  assert.deepStrictEqual(loaded.vote, { ...legacyVote, mini: dv.mini, miniAfter: dv.miniAfter });
  assert.deepStrictEqual(loaded.gift, { ...legacyGift, other: { aff: 0 }, pick: dg.pick });
  assert.deepStrictEqual(loaded.progress, base.progress);
  assert.deepStrictEqual(loaded.story, base.story);
});

test('存档重开保留礼物好感与当前好感的三位小数', async (t) => {
  const dir = await makeTempDir();
  t.after(() => rm(dir, { recursive: true, force: true }));

  const store1 = createDefaultStore(dir);
  await store1.init();
  const created = store1.create('小数存档测试');
  created.gift.table = [
    { id: 'g1', name: '人气票', icon: '', price: 1, votes: 1, aff: 0.005 },
    { id: 'g2', name: '恶作剧', icon: '', price: 1, votes: 0, aff: -0.25 },
  ];
  created.gift.other = { aff: 1.5 };
  created.progress.aff = 24.999;
  store1.put(created);
  await store1.flush();

  const store2 = createDefaultStore(dir);
  await store2.init();
  const reopened = store2.get(created.id);
  assert.equal(reopened.gift.table[0].aff, 0.005);
  assert.equal(reopened.gift.table[1].aff, -0.25);
  assert.equal(reopened.gift.other.aff, 1.5);
  assert.equal(reopened.progress.aff, 24.999);
});

describe('写盘失败报错、5 秒自动重试、remove 取消重试与不阻塞退出', { concurrency: true }, () => {
  test('工程写盘失败：回调 onSave、内存保留、flush reject 后 5 秒自动重试并恢复', async (t) => {
    const dir = await makeTempDir();
    const projectsDir = join(dir, 'projects');
    t.after(async () => {
      await chmod(projectsDir, 0o755).catch(() => {});
      await rm(dir, { recursive: true, force: true });
    });

    const events: string[] = [];
    const store = createStore(dir, Date.now, (e) => events.push(e));
    await store.init();
    assert.deepStrictEqual(events, []);

    const p = store.create('初始标题');
    await store.flush();
    assert.deepStrictEqual(events, []);

    // 把目标文件路径占成目录，稳定制造写盘失败
    const targetFile = join(projectsDir, `${p.id}.json`);
    await rm(targetFile);
    await mkdir(targetFile);

    p.title = '失败时保留的内容';
    store.put(p);
    // 内存里不丢
    assert.equal(store.get(p.id).title, '失败时保留的内容');

    // flush 必须直接 reject，不能死循环
    await assert.rejects(() => store.flush());
    assert.deepStrictEqual(events, ['存不进去，可能是磁盘满了']);
    assert.equal(store.get(p.id).title, '失败时保留的内容');

    // 解除阻塞，等 5 秒自动重试把最新内容落盘
    await rm(targetFile, { recursive: true });
    await sleep(5300);

    const disk = JSON.parse(await readFile(targetFile, 'utf8'));
    assert.equal(disk.title, '失败时保留的内容');
    assert.deepStrictEqual(events, ['存不进去，可能是磁盘满了', '']);

    // 恢复后再次正常写入，不应重复触发 onSave
    p.title = '恢复后再改';
    store.put(p);
    await store.flush();
    assert.deepStrictEqual(events, ['存不进去，可能是磁盘满了', '']);
  });

  test('设置写盘失败：回调 onSave、内存保留、5 秒自动重试后恢复', async (t) => {
    const dir = await makeTempDir();
    t.after(() => rm(dir, { recursive: true, force: true }));

    const events: string[] = [];
    const store = createStore(dir, Date.now, (e) => events.push(e));
    await store.init();

    // 把 settings.json 占成目录，制造写盘失败
    const settingsFile = join(dir, 'settings.json');
    await rm(settingsFile, { force: true });
    await mkdir(settingsFile);

    await assert.rejects(() => store.saveSettings({ theme: 'dark', room: '54321' }));
    assert.deepStrictEqual(events, ['存不进去，可能是磁盘满了']);
    assert.equal(store.settings().theme, 'dark');
    assert.equal(store.settings().room, '54321');

    // 解除阻塞，等 5 秒自动重试成功
    await rm(settingsFile, { recursive: true });
    await sleep(5300);

    const disk = JSON.parse(await readFile(settingsFile, 'utf8'));
    assert.equal(disk.theme, 'dark');
    assert.equal(disk.room, '54321');
    assert.deepStrictEqual(events, ['存不进去，可能是磁盘满了', '']);
  });

  test('写盘失败进入重试后调用 remove，恢复目录后不会把已删工程写回来', async (t) => {
    const dir = await makeTempDir();
    const projectsDir = join(dir, 'projects');
    t.after(async () => {
      await chmod(projectsDir, 0o755).catch(() => {});
      await rm(dir, { recursive: true, force: true });
    });

    const events: string[] = [];
    const store = createStore(dir, Date.now, (e) => events.push(e));
    await store.init();

    const p = store.create('即将删除');
    await store.flush();

    // 用只读目录让写盘失败并排上 5 秒重试
    await chmod(projectsDir, 0o555);
    p.title = '写不进去的修改';
    store.put(p);
    await assert.rejects(() => store.flush());
    assert.deepStrictEqual(events, ['存不进去，可能是磁盘满了']);

    // 恢复目录权限并立刻删掉这个工程
    await chmod(projectsDir, 0o755);
    store.remove(p.id);
    await store.flush();

    // 等超过 5 秒，确认不会因为旧重试把文件写回磁盘
    await sleep(5300);
    const files = await readdir(projectsDir);
    assert.equal(files.includes(`${p.id}.json`), false);
  });

  test('后台合并写入失败（不调 flush）以及工程与设置同时失败时全部恢复才发一次 onSave("")', async (t) => {
    const dir = await makeTempDir();
    t.after(() => rm(dir, { recursive: true, force: true }));

    const events: string[] = [];
    const store = createStore(dir, Date.now, (e) => events.push(e));
    await store.init();

    const id = store.list()[0].id;
    const projFile = join(dir, 'projects', `${id}.json`);
    const settingsFile = join(dir, 'settings.json');
    await rm(projFile);
    await mkdir(projFile);
    await rm(settingsFile, { force: true });
    await mkdir(settingsFile);

    // 不调用 flush，等 300ms 合并写入触发工程写盘失败
    const p = store.get(id);
    p.title = '后台失败内容';
    store.put(p);
    await sleep(380);
    assert.deepStrictEqual(events, ['存不进去，可能是磁盘满了']);

    // 设置也写失败
    await assert.rejects(() => store.saveSettings({ room: '777' }));
    assert.deepStrictEqual(events, ['存不进去，可能是磁盘满了', '存不进去，可能是磁盘满了']);

    // 先只恢复 settings.json：工程仍未恢复，不应提前发出 onSave('')
    await rm(settingsFile, { recursive: true });
    await store.saveSettings({ room: '777' });
    assert.equal(events.includes(''), false);

    // 再恢复工程文件，等 5 秒自动重试成功后才调用一次 onSave('')
    await rm(projFile, { recursive: true });
    await sleep(5300);
    assert.equal(JSON.parse(await readFile(projFile, 'utf8')).title, '后台失败内容');
    assert.equal(events.filter((e) => e === '').length, 1);
    assert.equal(events[events.length - 1], '');
  });

  test('存在待执行重试定时器时不会拖住进程退出（unref）', async (t) => {
    const dir = await makeTempDir();
    t.after(() => rm(dir, { recursive: true, force: true }));

    const script = `
      import { mkdir, rm } from 'node:fs/promises';
      import { join } from 'node:path';
      import { createStore } from './src/core/store.ts';
      const dir = process.argv[1];
      const store = createStore(dir, Date.now, () => {});
      await store.init();
      const id = store.list()[0].id;
      const target = join(dir, 'projects', id + '.json');
      await rm(target);
      await mkdir(target);
      const p = store.get(id);
      p.title = '失败触发重试';
      store.put(p);
      await store.flush().catch(() => {});
    `;

    const start = Date.now();
    await execFileAsync(process.execPath, ['--input-type=module', '-e', script, dir], {
      cwd: process.cwd(),
      timeout: 3000,
    });
    const elapsed = Date.now() - start;
    // 如果重试定时器没有 unref，这里会卡满 5000ms 以上并触发超时
    assert.ok(elapsed < 2500, `进程退出耗时过长: ${elapsed}ms`);
  });
});
