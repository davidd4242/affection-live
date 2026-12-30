import {describe, it} from 'node:test';
import assert from 'node:assert/strict';
import type {Clock, EngineEvents} from '../src/core/api.ts';
import {createEngine} from '../src/core/engine.ts';
import {defGift, defLook, defProgress, defVote, LIMITS, TIMING} from '../src/shared/defaults.ts';
import type {Card, Fx, Log, OverlayState, Progress, Project, Run, Story} from '../src/shared/types.ts';

type TimerTask = {id: number; at: number; fn: () => void; cancelled: boolean};

function createFakeClock(start = 0) {
  let time = start;
  let nextId = 1;
  const tasks: TimerTask[] = [];

  const clock: Clock = {
    now: () => time,
    setTimeout(fn: () => void, ms: number) {
      const id = nextId++;
      tasks.push({id, at: time + Math.max(0, ms), fn, cancelled: false});
      return id;
    },
    clearTimeout(id: unknown) {
      const task = tasks.find(t => t.id === id);
      if (task) task.cancelled = true;
    },
  };

  const tick = (ms: number) => {
    const target = time + ms;
    while (true) {
      let earliestIdx = -1;
      for (let i = 0; i < tasks.length; i += 1) {
        const t = tasks[i];
        if (t.cancelled || t.at > target) continue;
        if (earliestIdx === -1 || t.at < tasks[earliestIdx].at || (t.at === tasks[earliestIdx].at && t.id < tasks[earliestIdx].id)) {
          earliestIdx = i;
        }
      }
      if (earliestIdx === -1) break;
      const task = tasks.splice(earliestIdx, 1)[0];
      time = task.at;
      task.fn();
    }
    time = target;
  };

  const pendingCount = () => tasks.filter(t => !t.cancelled).length;

  return {clock, tick, pendingCount};
}

function makeAsk(
  id: string,
  when: 'rise' | 'fall',
  value: number,
  options: [{text: string; delta: number}, {text: string; delta: number}] = [
    {text: '选项一', delta: 5},
    {text: '选项二', delta: -5},
  ],
  extra: Partial<Card> = {},
): Card {
  return {
    id,
    kind: 'ask',
    when,
    value,
    x: 0,
    y: 0,
    title: `问题-${id}`,
    note: `主播提醒-${id}`,
    options,
    again: false,
    seconds: 0,
    ...extra,
  };
}

function makeEnd(id: string, when: 'rise' | 'fall' | 'now', value = 0, title = `结局-${id}`): Card {
  return {
    id,
    kind: 'end',
    when,
    value,
    x: 0,
    y: 0,
    title,
    note: `结局提醒-${id}`,
    options: [],
    again: false,
    seconds: 0,
  };
}

function makeProject(story: Story, patch: Partial<Omit<Project, 'story'>> = {}): Project {
  return {
    id: 'p1',
    title: '测试工程',
    updated: 0,
    story,
    vote: defVote(),
    gift: defGift(),
    look: defLook(),
    progress: defProgress(story.start),
    ...patch,
  };
}

function setup(project: Project, startMs = 1000) {
  const {clock, tick, pendingCount} = createFakeClock(startMs);
  const runs: {at: number; run: Run}[] = [];
  const overlays: {at: number; overlay: OverlayState}[] = [];
  const logEvents: {at: number; items: Log[]; reset: boolean}[] = [];
  const fxs: {at: number; fx: Fx}[] = [];
  const progresses: {at: number; p: Progress}[] = [];

  const events: EngineEvents = {
    run: run => runs.push({at: clock.now(), run}),
    overlay: overlay => overlays.push({at: clock.now(), overlay}),
    log: (items, reset) => logEvents.push({at: clock.now(), items, reset}),
    fx: fx => fxs.push({at: clock.now(), fx}),
    progress: p => progresses.push({at: clock.now(), p}),
  };

  const engine = createEngine(events, clock);
  engine.load(project);
  return {engine, clock, tick, pendingCount, runs, overlays, logEvents, fxs, progresses};
}

const chat = (uid: string, name: string, text: string, sim = false) => ({
  kind: 'chat' as const,
  uid,
  name,
  text,
  sim,
});

const gift = (uid: string, name: string, giftId: string, giftName: string, count: number, tid = '', box = '', sim = false) => ({
  kind: 'gift' as const,
  uid,
  name,
  tid,
  gift: giftId,
  giftName,
  count,
  box,
  sim,
});

describe('剧情和投票引擎', () => {
  it('1. 计票例子表逐行核对，以及全角、repeat、held、once 切换、danmaku 开关', () => {
    const project = makeProject(
      {start: 10, cards: [makeAsk('a', 'rise', 20)], wires: []},
      {
        gift: {
          votes: true,
          aff: false,
          table: [
            {id: 'g10', name: '小花', icon: '', price: 10, votes: 10, aff: 0},
            {id: 'g100', name: '大花', icon: '', price: 100, votes: 100, aff: 0},
          ],
          other: {votes: 0, aff: 0},
          pick: ['', ''],
        },
      },
    );
    const {engine, tick, fxs} = setup(project);
    engine.pop('a');
    tick(TIMING.ask);

    // 1. 甲 发 1 -> [1, 0]
    engine.feed(chat('u1', '甲', '  1１  '));
    assert.deepEqual(engine.snapshot().run.vote?.votes, [1, 0]);
    assert.equal(engine.snapshot().run.vote?.people, 1);

    // 2. 乙 发 2 -> [1, 1]
    engine.feed(chat('u2', '乙', '２2'));
    assert.deepEqual(engine.snapshot().run.vote?.votes, [1, 1]);
    assert.equal(engine.snapshot().run.vote?.people, 2);

    // 3. 甲 再发一次 1 -> [1, 1], 日志 repeat 且 votes=0
    engine.feed(chat('u1', '甲', '1'));
    assert.deepEqual(engine.snapshot().run.vote?.votes, [1, 1]);
    assert.equal(engine.snapshot().log[0].tag, 'repeat');
    assert.equal(engine.snapshot().log[0].votes, 0);

    // 无关弹幕不算票也不进日志
    const logLenBefore = engine.snapshot().log.length;
    engine.feed(chat('u4', '丁', '选1'));
    engine.feed(chat('u4', '丁', '12'));
    engine.feed(chat('u4', '丁', '1 1'));
    assert.equal(engine.snapshot().log.length, logLenBefore);

    // 4. 甲 送 +10 的礼物 -> [11, 1]
    engine.feed(gift('u1', '甲', 'g10', '小花', 1));
    assert.deepEqual(engine.snapshot().run.vote?.votes, [11, 1]);
    assert.equal(fxs.length, 1);
    assert.deepEqual(fxs[0].fx, {type: 'gift', side: 1, votes: 10, text: '小花 ×1'});

    // 5. 甲 再送 +10 的礼物 -> [21, 1]
    engine.feed(gift('u1', '甲', 'g10', '小花', 1));
    assert.deepEqual(engine.snapshot().run.vote?.votes, [21, 1]);
    assert.equal(fxs.length, 2);

    // 6. 丙 先送 +100 的礼物 -> [21, 1], held=100, 日志 held, 此时不发 fx: gift
    engine.feed(gift('u3', '丙', 'g100', '大花', 1));
    assert.deepEqual(engine.snapshot().run.vote?.votes, [21, 1]);
    assert.equal(engine.snapshot().run.vote?.held, 100);
    assert.equal(engine.snapshot().log[0].tag, 'held');
    assert.equal(fxs.length, 2);

    // 7. 丙 发 2 -> [21, 102], held=0, 释放时发 fx: gift
    engine.feed(chat('u3', '丙', '2'));
    assert.deepEqual(engine.snapshot().run.vote?.votes, [21, 102]);
    assert.equal(engine.snapshot().run.vote?.held, 0);
    assert.equal(engine.snapshot().run.vote?.people, 3);
    assert.equal(fxs.length, 3);
    assert.deepEqual(fxs[2].fx, {type: 'gift', side: 2, votes: 100, text: '大花 ×1'});

    // 8. 甲 改发 2 -> [0, 123]
    engine.feed(chat('u1', '甲', '2'));
    assert.deepEqual(engine.snapshot().run.vote?.votes, [0, 123]);
    assert.equal(engine.snapshot().run.vote?.people, 3);

    // 切换 once=false 在当前投票不生效，下一次投票生效
    engine.update({...project, vote: {...project.vote, once: false}});
    engine.feed(chat('u1', '甲', '2'));
    assert.deepEqual(engine.snapshot().run.vote?.votes, [0, 123]);

    // danmaku 关掉时弹幕不计票
    engine.update({...project, vote: {...project.vote, once: false, danmaku: false}});
    engine.feed(chat('u5', '戊', '1'));
    assert.deepEqual(engine.snapshot().run.vote?.votes, [0, 123]);

    // 重新开启弹幕并发起下一次投票，验证 once=false 时多次发言都计票且礼物随改投转移
    engine.update({...project, vote: {...project.vote, once: false, danmaku: true}});
    engine.pop('a');
    tick(TIMING.ask);
    engine.feed(chat('u1', '甲', '1'));
    engine.feed(chat('u1', '甲', '1'));
    engine.feed(gift('u1', '甲', 'g10', '小花', 1));
    assert.deepEqual(engine.snapshot().run.vote?.votes, [12, 0]);
    // 改发 2：历史两条 1 保留，新发一条 2 加 1，礼物 10 票切到 2
    engine.feed(chat('u1', '甲', '2'));
    assert.deepEqual(engine.snapshot().run.vote?.votes, [2, 11]);
    // 有人送礼未投票，投票结束后作废
    engine.feed(gift('u9', '游客', 'g100', '大花', 1));
    assert.equal(engine.snapshot().run.vote?.held, 100);
    engine.finish();
    assert.equal(engine.snapshot().run.vote?.phase, 'result');
    assert.equal(engine.snapshot().run.vote?.winner, 2);
    assert.deepEqual(engine.snapshot().run.vote?.votes, [2, 11]);
  });

  it('2. 完整时间线：ask → vote → count → result → 收起 → 1.2 秒后弹下一张', () => {
    const story: Story = {
      start: 20,
      cards: [
        makeAsk('a', 'rise', 20, [{text: '加十', delta: 10}, {text: '减十', delta: -10}], {seconds: 12}),
        makeAsk('b', 'rise', 30, [{text: '一', delta: 5}, {text: '二', delta: -5}]),
      ],
      wires: [{id: 'w1', from: 'a', option: 0, to: 'b'}],
    };
    const project = makeProject(story, {
      vote: {...defVote(), seconds: 60, grace: 5},
      gift: {...defGift(), votes: true, table: [{id: 'g10', name: '花', icon: '', price: 10, votes: 10, aff: 0}]},
    });
    const {engine, tick, fxs} = setup(project);

    engine.start();
    // ask 阶段：1000ms，不收票，使用卡片秒数 12
    let v = engine.snapshot().run.vote!;
    assert.equal(v.card, 'a');
    assert.equal(v.phase, 'ask');
    assert.equal(v.left, 12000);
    assert.equal(v.total, 12000);
    assert.equal(v.running, false);

    // ask 阶段弹幕和礼物票都不计
    engine.feed(chat('u1', '甲', '1'));
    engine.feed(gift('u1', '甲', 'g10', '花', 1));
    assert.deepEqual(engine.snapshot().run.vote?.votes, [0, 0]);
    assert.equal(engine.snapshot().run.vote?.held, 0);

    // 1 秒后进入 vote
    tick(TIMING.ask - 1);
    assert.equal(engine.snapshot().run.vote?.phase, 'ask');
    tick(1);
    v = engine.snapshot().run.vote!;
    assert.equal(v.phase, 'vote');
    assert.equal(v.running, true);
    assert.equal(v.left, 12000);

    // vote 期间投票
    tick(3000);
    assert.equal(engine.snapshot().run.vote?.left, 9000);
    engine.feed(chat('u1', '甲', '2'));
    assert.deepEqual(engine.snapshot().run.vote?.votes, [0, 1]);

    // 12 秒倒计时结束 -> count (grace=5s)
    tick(9000);
    v = engine.snapshot().run.vote!;
    assert.equal(v.phase, 'count');
    assert.equal(v.left, 0);
    assert.equal(v.running, false);

    // count 期间依然收票，1 号反超
    tick(2000);
    engine.feed(chat('u2', '乙', '1'));
    engine.feed(chat('u3', '丙', '1'));
    assert.deepEqual(engine.snapshot().run.vote?.votes, [2, 1]);

    // grace 结束 -> result，定好 winner 但好感尚未变化
    tick(3000);
    v = engine.snapshot().run.vote!;
    assert.equal(v.phase, 'result');
    assert.equal(v.winner, 1);
    assert.equal(engine.snapshot().run.aff, 20);
    assert.equal(fxs.filter(x => x.fx.type === 'aff').length, 0);

    // 1.1 秒（resultAff）后才改好感并发 fx: aff
    tick(TIMING.resultAff - 1);
    assert.equal(engine.snapshot().run.aff, 20);
    tick(1);
    assert.equal(engine.snapshot().run.aff, 30);
    assert.deepEqual(fxs.filter(x => x.fx.type === 'aff').map(x => x.fx), [{type: 'aff', delta: 10}]);

    // 3.2 秒后收起，此时下一张还没弹
    tick(TIMING.result - TIMING.resultAff - 1);
    assert.equal(engine.snapshot().run.vote?.phase, 'result');
    tick(1);
    assert.equal(engine.snapshot().run.vote, null);

    // 再隔 1.2 秒（gap）后弹下一张 b
    tick(TIMING.gap - 1);
    assert.equal(engine.snapshot().run.vote, null);
    tick(1);
    v = engine.snapshot().run.vote!;
    assert.equal(v.card, 'b');
    assert.equal(v.phase, 'ask');
    assert.equal(v.total, 60000);
  });

  it('2b. grace=0 直接出结果，extend、finish、pick 行为', () => {
    const story: Story = {
      start: 20,
      cards: [makeAsk('a', 'rise', 20)],
      wires: [],
    };
    const project = makeProject(story, {vote: {...defVote(), seconds: 10, grace: 0}});
    const {engine, tick} = setup(project);
    engine.pop('a');
    tick(TIMING.ask);
    engine.feed(chat('u1', '甲', '1'));
    // extend 在 vote 中同时增加 left 和 total
    tick(4000);
    engine.extend(5);
    assert.equal(engine.snapshot().run.vote?.left, 11000);
    assert.equal(engine.snapshot().run.vote?.total, 15000);
    // grace=0 直接进 result
    tick(11000);
    assert.equal(engine.snapshot().run.vote?.phase, 'result');
    assert.equal(engine.snapshot().run.vote?.winner, 1);

    // count 中 extend 回到 vote
    engine.update({...project, vote: {...defVote(), seconds: 10, grace: 6}});
    engine.pop('a');
    tick(TIMING.ask + 10000);
    assert.equal(engine.snapshot().run.vote?.phase, 'count');
    engine.extend(8);
    assert.equal(engine.snapshot().run.vote?.phase, 'vote');
    assert.equal(engine.snapshot().run.vote?.left, 8000);
    assert.equal(engine.snapshot().run.vote?.total, 8000);

    // finish 跳过 grace 且平票不加时
    engine.feed(chat('u1', '甲', '1'));
    engine.feed(chat('u2', '乙', '2'));
    engine.finish();
    assert.equal(engine.snapshot().run.vote?.phase, 'choose');
    assert.equal(engine.snapshot().run.vote?.why, 'tie');

    // pick 在 ask 阶段也能用
    engine.pop('a');
    assert.equal(engine.snapshot().run.vote?.phase, 'ask');
    engine.pick(2);
    assert.equal(engine.snapshot().run.vote?.phase, 'result');
    assert.equal(engine.snapshot().run.vote?.winner, 2);
  });

  it('3. 平票加时一次，再平进入 choose；没人投进入 choose；tie=0', () => {
    const project = makeProject(
      {start: 10, cards: [makeAsk('a', 'rise', 10)], wires: []},
      {vote: {...defVote(), seconds: 10, grace: 3, tie: 15}},
    );
    const {engine, tick} = setup(project);

    // 平票加时一次 -> 票数保留 -> 再平进 choose
    engine.pop('a');
    tick(TIMING.ask);
    engine.feed(chat('u1', '甲', '1'));
    engine.feed(chat('u2', '乙', '2'));
    tick(10000 + 3000);
    let v = engine.snapshot().run.vote!;
    assert.equal(v.phase, 'vote');
    assert.equal(v.left, 15000);
    assert.equal(v.total, 15000);
    assert.deepEqual(v.votes, [1, 1]);

    // 再次平票 -> choose (why: 'tie')
    tick(15000 + 3000);
    v = engine.snapshot().run.vote!;
    assert.equal(v.phase, 'choose');
    assert.equal(v.why, 'tie');

    // choose 阶段继续收票但不自动结束
    engine.feed(chat('u3', '丙', '1'));
    assert.deepEqual(engine.snapshot().run.vote?.votes, [2, 1]);
    tick(60000);
    assert.equal(engine.snapshot().run.vote?.phase, 'choose');
    engine.pick(1);
    assert.equal(engine.snapshot().run.vote?.phase, 'result');

    // 没人投 -> choose (why: 'none')，不加时
    engine.pop('a');
    tick(TIMING.ask + 10000 + 3000);
    v = engine.snapshot().run.vote!;
    assert.equal(v.phase, 'choose');
    assert.equal(v.why, 'none');

    // tie: 0 -> 平票直接进 choose
    engine.update({...project, vote: {...project.vote, tie: 0}});
    engine.pop('a');
    tick(TIMING.ask);
    engine.feed(chat('u1', '甲', '1'));
    engine.feed(chat('u2', '乙', '2'));
    tick(10000 + 3000);
    v = engine.snapshot().run.vote!;
    assert.equal(v.phase, 'choose');
    assert.equal(v.why, 'tie');
  });

  it('4. 投票中好感涨到下一张，结束后好感已退回仍然弹；分支改变移除的排队卡丢掉', () => {
    // 场景 A：自由卡 b 在投票期间达到条件，后好感退回，投票结束后仍弹 b
    const storyA: Story = {
      start: 20,
      cards: [
        makeAsk('a', 'rise', 20, [{text: '一', delta: 0}, {text: '二', delta: 0}]),
        makeAsk('b', 'rise', 50, [{text: '一', delta: 0}, {text: '二', delta: 0}]),
      ],
      wires: [],
    };
    const {engine, tick} = setup(makeProject(storyA, {vote: {...defVote(), seconds: 10, grace: 0}}));
    engine.start();
    assert.equal(engine.snapshot().run.vote?.card, 'a');

    // 投票期间好感涨到 55（b 排队）再退回 30
    engine.affect({set: 55});
    assert.equal(engine.snapshot().run.next.find(n => n.card === 'b')?.due, true);
    engine.affect({set: 30});
    assert.equal(engine.snapshot().run.next.find(n => n.card === 'b')?.due, true);

    engine.pick(1);
    tick(TIMING.result + TIMING.gap);
    assert.equal(engine.snapshot().run.vote?.card, 'b');

    // 场景 B：分支改变后不在 wait 里的排队卡丢掉
    const storyB: Story = {
      start: 10,
      cards: [
        makeAsk('f', 'rise', 10, [{text: '走分支C', delta: 0}, {text: '无', delta: 0}]),
        makeAsk('b', 'rise', 40),
        makeAsk('c', 'rise', 80),
      ],
      wires: [
        {id: 'w0', from: 'f', option: 0, to: 'c'},
        {id: 'w1', from: 'c', option: 0, to: 'b'},
      ],
    };
    const s2 = setup(makeProject(storyB, {progress: {...defProgress(10), wait: ['b']}}));
    s2.engine.start();
    assert.equal(s2.engine.snapshot().run.vote?.card, 'f');
    // 投票中好感涨到 50，wait 里的 b 进入排队
    s2.engine.affect({set: 50});
    assert.equal(s2.engine.snapshot().run.next.find(n => n.card === 'b')?.due, true);
    // f 选 1 接线到 c，取代 wait，b 不再等待被丢掉
    s2.engine.pick(1);
    s2.tick(TIMING.result + s2.clock.now() * 0 + TIMING.gap);
    assert.equal(s2.engine.snapshot().run.vote, null);
    assert.deepEqual(s2.engine.snapshot().run.next.map(n => n.card), ['c']);
  });

  it('5. fall 的几种情况（自由卡开播起算、选项扣分越过、低于起点不触发）与同时满足排序', () => {
    // 5a. 自由卡 fall 从开播那一刻算：开播前降到 <= value 不触发；开播时 > value 降下来触发
    const storyFree: Story = {
      start: 50,
      cards: [makeAsk('f1', 'fall', 40)],
      wires: [],
    };
    const s1 = setup(makeProject(storyFree));
    // 开播前降到 35，再开播不触发
    s1.engine.affect({set: 35});
    s1.engine.start();
    assert.equal(s1.engine.snapshot().run.vote, null);
    // 涨过 40 再跌回 40 触发
    s1.engine.affect({set: 45});
    assert.equal(s1.engine.snapshot().run.vote, null);
    s1.engine.affect({set: 40});
    assert.equal(s1.engine.snapshot().run.vote?.card, 'f1');

    // 开播时就是 50 (>40)，直接跌到 40 触发
    const s2 = setup(makeProject(storyFree));
    s2.engine.start();
    s2.engine.affect({set: 40});
    assert.equal(s2.engine.snapshot().run.vote?.card, 'f1');

    // 5b. 选项自己扣分越过 fall 阈值：选前 45 (>40)，选项 -10 -> 35 (<=40) 触发
    const storyOpt: Story = {
      start: 45,
      cards: [
        makeAsk('a', 'rise', 45, [{text: '扣十', delta: -10}, {text: '加五', delta: 5}]),
        makeAsk('b', 'fall', 40),
      ],
      wires: [{id: 'w1', from: 'a', option: 0, to: 'b'}],
    };
    const s3 = setup(makeProject(storyOpt));
    s3.engine.start();
    assert.equal(s3.engine.snapshot().run.vote?.card, 'a');
    s3.engine.pick(1);
    s3.tick(TIMING.result + TIMING.gap);
    assert.equal(s3.engine.snapshot().run.aff, 35);
    assert.equal(s3.engine.snapshot().run.vote?.card, 'b');

    // 选前已经是 40 (未 >40)，选项 -10 -> 30，不触发 fall 40
    const storyOpt2: Story = {
      start: 40,
      cards: [
        makeAsk('a', 'rise', 40, [{text: '扣十', delta: -10}, {text: '加五', delta: 5}]),
        makeAsk('b', 'fall', 40),
      ],
      wires: [{id: 'w1', from: 'a', option: 0, to: 'b'}],
    };
    const s4 = setup(makeProject(storyOpt2));
    s4.engine.start();
    s4.engine.pick(1);
    s4.tick(TIMING.result + TIMING.gap);
    assert.equal(s4.engine.snapshot().run.aff, 30);
    assert.equal(s4.engine.snapshot().run.vote, null);

    // 5c. 同时满足几张：增加先 rise（小优先）再 fall（大优先）；减少先 fall（大优先）再 rise（小优先）
    const storyRise: Story = {
      start: 10,
      cards: [makeAsk('r50', 'rise', 50), makeAsk('r20', 'rise', 20)],
      wires: [],
    };
    const s5 = setup(makeProject(storyRise));
    s5.engine.start();
    s5.engine.affect({set: 60});
    assert.equal(s5.engine.snapshot().run.vote?.card, 'r20');

    // 减少时同时满足 fall(大优先) 和 rise：先弹 fall，且 value 大的 fall 优先
    const storyFallVsRise: Story = {
      start: 50,
      cards: [
        makeAsk('a', 'rise', 50, [{text: '扣二十', delta: -20}, {text: '不动', delta: 0}]),
        makeAsk('f30', 'fall', 30),
        makeAsk('f40', 'fall', 40),
        makeAsk('r20', 'rise', 20),
      ],
      wires: [
        {id: 'w1', from: 'a', option: 0, to: 'r20'},
        {id: 'w2', from: 'a', option: 0, to: 'f30'},
        {id: 'w3', from: 'a', option: 0, to: 'f40'},
      ],
    };
    const s6 = setup(makeProject(storyFallVsRise));
    s6.engine.start();
    s6.engine.pick(1); // 50 -> 30，三个同时满足，方向为减少，应先弹 f40
    s6.tick(TIMING.result + TIMING.gap);
    assert.equal(s6.engine.snapshot().run.vote?.card, 'f40');

    // 增加时同时满足 rise 和 fall（两者均已满足）：先弹 rise，再弹 fall
    const storyBoth: Story = {
      start: 80,
      cards: [
        makeAsk('f70', 'fall', 70),
        makeAsk('r50', 'rise', 50),
      ],
      wires: [{id: 'w1', from: 'f70', option: 0, to: 'r50'}],
    };
    const s7 = setup(makeProject(storyBoth, {progress: {...defProgress(80), wait: []}}));
    s7.engine.start(); // f70 上膛 (>70)，r50 不在 wait 不会弹
    s7.engine.stop();
    s7.engine.goto('r50'); // wait = ['r50']
    s7.engine.affect({set: 40});
    s7.engine.affect({set: 55}); // 最近一次变化是增加；此时 f70(<=70 已上膛) 和 r50(>=50) 同时满足
    s7.engine.start();
    assert.equal(s7.engine.snapshot().run.vote?.card, 'r50');

    // 同理最近一次变化是减少时，同时满足 f70 和 r50 应先弹 f70
    const s8 = setup(makeProject(storyBoth, {progress: {...defProgress(80), wait: []}}));
    s8.engine.start(); // f70 上膛 (>70)
    s8.engine.stop();
    s8.engine.goto('r50');
    s8.engine.affect({set: 55}); // 最近一次变化是减少 (80 -> 55)；f70 和 r50 同时满足
    s8.engine.start();
    assert.equal(s8.engine.snapshot().run.vote?.card, 'f70');
  });

  it('6. again 只多问一次（rise 和 fall，含线上卡片）', () => {
    const story: Story = {
      start: 20,
      cards: [
        makeAsk('a', 'rise', 20, [{text: '加五', delta: 5}, {text: '加零', delta: 0}], {again: true}),
        makeAsk('b', 'fall', 40, [{text: '减五', delta: -5}, {text: '加五', delta: 5}], {again: true}),
      ],
      wires: [{id: 'w1', from: 'a', option: 0, to: 'b'}],
    };
    const {engine, tick} = setup(makeProject(story));
    engine.start();
    assert.equal(engine.snapshot().run.vote?.card, 'a');
    engine.pick(1); // aff: 20 -> 25，仍在触发区；wait 变为 ['b']
    tick(TIMING.result + TIMING.gap);
    assert.equal(engine.snapshot().run.vote, null);
    assert.deepEqual(engine.snapshot().run.done, ['a']);

    // 在触发区内变动不重弹 a
    engine.affect({set: 30});
    assert.equal(engine.snapshot().run.vote, null);

    // 离开触发区 (<20) 再回来 (>=20) -> 再问一次 a
    engine.affect({set: 15});
    assert.equal(engine.snapshot().run.vote, null);
    engine.affect({set: 20});
    assert.equal(engine.snapshot().run.vote?.card, 'a');

    // 第二次完成 -> 记入 asked2
    engine.pick(1);
    tick(TIMING.result + TIMING.gap);
    assert.equal(engine.snapshot().run.vote, null);

    // 再次离开并回来，不再问第三次
    engine.affect({set: 10});
    engine.affect({set: 25});
    assert.equal(engine.snapshot().run.vote, null);

    // 测线上卡片 b (fall 40, again: true) 的再问一次
    engine.affect({set: 50}); // >40 上膛
    engine.affect({set: 40}); // <=40 第一次弹 b
    assert.equal(engine.snapshot().run.vote?.card, 'b');
    engine.pick(1); // 40 -> 35，仍在触发区 (<=40)
    tick(TIMING.result + TIMING.gap);
    assert.equal(engine.snapshot().run.vote, null);

    // 离开触发区 (>40) 再回来 (<=40) -> 第二次弹 b
    engine.affect({set: 45});
    assert.equal(engine.snapshot().run.vote, null);
    engine.affect({set: 38});
    assert.equal(engine.snapshot().run.vote?.card, 'b');
    engine.pick(1);
    tick(TIMING.result + TIMING.gap);

    // 再次离开并回来，不再弹第三次
    engine.affect({set: 50});
    engine.affect({set: 30});
    assert.equal(engine.snapshot().run.vote, null);
  });

  it('7. 自由卡片和 wait 的替换规则', () => {
    const story: Story = {
      start: 10,
      cards: [
        makeAsk('free1', 'rise', 20, [{text: '无接线', delta: 0}, {text: '有接线', delta: 0}]),
        makeAsk('w1', 'rise', 60, [{text: '无接线', delta: 0}, {text: '接w2', delta: 0}]),
        makeAsk('w2', 'rise', 70),
      ],
      wires: [
        {id: 'e1', from: 'w1', option: 1, to: 'w2'},
        {id: 'e2', from: 'free1', option: 1, to: 'w2'},
        {id: 'e3', from: 'w2', option: 0, to: 'w1'},
      ],
    };
    const {engine, tick} = setup(makeProject(story, {progress: {...defProgress(10), wait: ['w1']}}));
    engine.start();

    // 自由卡片选无接线：wait 保持 ['w1'] 不变
    engine.affect({set: 20});
    assert.equal(engine.snapshot().run.vote?.card, 'free1');
    engine.pick(1);
    tick(TIMING.result + TIMING.gap);
    assert.deepEqual(engine.snapshot().run.next.map(n => n.card), ['w1']);

    // wait 里的卡片选无接线：wait 变空
    engine.affect({set: 60});
    assert.equal(engine.snapshot().run.vote?.card, 'w1');
    engine.pick(1);
    tick(TIMING.result + TIMING.gap);
    assert.deepEqual(engine.snapshot().run.next, []);
  });

  it('8. hide、undo 之后不会马上又弹，以及 800ms 手动好感合并与 restart', () => {
    const story: Story = {
      start: 10,
      cards: [makeAsk('a', 'rise', 20, [{text: '加五', delta: 5}, {text: '减五', delta: -5}])],
      wires: [],
    };
    const {engine, tick} = setup(makeProject(story));
    engine.start();

    // 800ms 内连续手动加好感合并成一步
    engine.affect({add: 3}); // 13
    tick(300);
    engine.affect({add: 4}); // 17
    tick(900);
    engine.affect({add: 5}); // 22 -> 触发 a
    assert.equal(engine.snapshot().run.vote?.card, 'a');

    // hide：不算结果、不改好感、path 不变、不会马上又弹（过完 gap 也不会重弹）
    engine.hide();
    assert.equal(engine.snapshot().run.vote, null);
    assert.equal(engine.snapshot().run.aff, 22);
    assert.deepEqual(engine.snapshot().run.path, []);
    engine.affect({set: 25});
    tick(TIMING.gap);
    assert.equal(engine.snapshot().run.vote, null);
    // 离开触发区再回来才弹
    engine.affect({set: 15});
    engine.affect({set: 20});
    assert.equal(engine.snapshot().run.vote?.card, 'a');

    // 投票完成
    engine.pick(1);
    tick(TIMING.result + TIMING.gap);
    assert.equal(engine.snapshot().run.aff, 25);
    assert.deepEqual(engine.snapshot().run.done, ['a']);

    // undo 回到投票前 (aff=20, done=[])，不会立刻重弹 a
    engine.undo();
    assert.equal(engine.snapshot().run.aff, 20);
    assert.deepEqual(engine.snapshot().run.done, []);
    assert.equal(engine.snapshot().run.vote, null);

    // 再次离开再回来才会弹（隔开 900ms 避免 800ms 合并）
    engine.affect({set: 18});
    tick(900);
    engine.affect({set: 20});
    assert.equal(engine.snapshot().run.vote?.card, 'a');

    // 投票中 undo：先取消投票并回退到 18
    engine.undo();
    assert.equal(engine.snapshot().run.vote, null);
    assert.equal(engine.snapshot().run.aff, 18);

    // 撤销最多保留 100 份
    const sMax = setup(makeProject({start: 0, cards: [], wires: []}));
    for (let i = 1; i <= 105; i += 1) {
      sMax.tick(1000);
      sMax.engine.affect({set: i % 101});
    }
    let undoCount = 0;
    while (sMax.engine.snapshot().run.canUndo) {
      sMax.engine.undo();
      undoCount += 1;
    }
    assert.equal(undoCount, 100);

    // 验证 800ms 合并：跳回最开始的 10
    const s2 = setup(makeProject({start: 10, cards: [], wires: []}));
    s2.engine.affect({add: 2}); // 12 (step 1 saved 10)
    s2.tick(400);
    s2.engine.affect({add: 3}); // 15 (merged)
    s2.tick(400);
    s2.engine.affect({add: 5}); // 20 (merged)
    s2.tick(900);
    s2.engine.affect({add: 10}); // 30 (step 2 saved 20)
    s2.engine.undo();
    assert.equal(s2.engine.snapshot().run.aff, 20);
    s2.engine.undo();
    assert.equal(s2.engine.snapshot().run.aff, 10);
    assert.equal(s2.engine.snapshot().run.canUndo, false);

    // restart 重置
    s2.engine.affect({set: 80});
    s2.engine.restart();
    assert.equal(s2.engine.snapshot().run.aff, 10);
    assert.equal(s2.engine.snapshot().run.canUndo, true);
    s2.engine.undo();
    assert.equal(s2.engine.snapshot().run.aff, 80);
  });

  it('9. 暂停、断线自动暂停和恢复、用户暂停优先', () => {
    const project = makeProject(
      {start: 10, cards: [makeAsk('a', 'rise', 10)], wires: []},
      {vote: {...defVote(), seconds: 20, grace: 0}},
    );
    const {engine, tick} = setup(project);
    engine.pop('a');
    tick(TIMING.ask);
    tick(5000); // left = 15000

    // 断线自动暂停并记 sys 日志
    engine.online(false);
    let v = engine.snapshot().run.vote!;
    assert.equal(v.paused, 'offline');
    assert.equal(v.running, false);
    assert.equal(v.left, 15000);
    assert.equal(engine.snapshot().log[0].kind, 'sys');
    assert.equal(engine.snapshot().log[0].text, '弹幕断开了，倒计时先停住');

    // 暂停时照样收票，时间不流逝
    tick(10000);
    engine.feed(chat('u1', '甲', '1'));
    assert.deepEqual(engine.snapshot().run.vote?.votes, [1, 0]);
    assert.equal(engine.snapshot().run.vote?.left, 15000);

    // 恢复上线自动继续
    engine.online(true);
    assert.equal(engine.snapshot().run.vote?.paused, '');
    assert.equal(engine.snapshot().run.vote?.running, true);
    tick(5000);
    assert.equal(engine.snapshot().run.vote?.left, 10000);

    // 用户先暂停 -> 断线 -> 上线：用户暂停优先，不自动恢复
    engine.pause(true);
    assert.equal(engine.snapshot().run.vote?.paused, 'user');
    engine.online(false);
    assert.equal(engine.snapshot().run.vote?.paused, 'user');
    engine.online(true);
    assert.equal(engine.snapshot().run.vote?.paused, 'user');
    assert.equal(engine.snapshot().run.vote?.running, false);

    // 用户恢复后，再测断线中用户点暂停升级为 user
    engine.pause(false);
    assert.equal(engine.snapshot().run.vote?.running, true);
    engine.online(false);
    assert.equal(engine.snapshot().run.vote?.paused, 'offline');
    engine.pause(true);
    assert.equal(engine.snapshot().run.vote?.paused, 'user');
    engine.online(true);
    assert.equal(engine.snapshot().run.vote?.paused, 'user');
  });

  it('10. 两个礼物开关、other、盲盒、重复 tid、礼物 fx 限频合并', () => {
    const project = makeProject(
      {start: 10, cards: [makeAsk('a', 'rise', 90)], wires: []},
      {
        gift: {
          votes: true,
          aff: true,
          table: [
            {id: 'g1', name: '直接礼物', icon: '', price: 10, votes: 5, aff: 2},
            {id: 'box1', name: '盲盒', icon: '', price: 20, votes: 8, aff: 3},
          ],
          other: {votes: 1, aff: 1},
          pick: ['', ''],
        },
      },
    );
    const {engine, tick, fxs} = setup(project);

    // run.on=false 时礼物不加好感，没投票时也不加票 -> 日志 tag: 'off'
    engine.feed(gift('u1', '甲', 'g1', '直接礼物', 2, 't1'));
    assert.equal(engine.snapshot().run.aff, 10);
    assert.equal(engine.snapshot().log[0].text, '直接礼物 ×2');
    assert.equal(engine.snapshot().log[0].tag, 'off');

    // 重复 tid 被忽略
    const countAfterT1 = engine.snapshot().log.length;
    engine.feed(gift('u1', '甲', 'g1', '直接礼物', 2, 't1'));
    assert.equal(engine.snapshot().log.length, countAfterT1);

    // 开播后礼物随时加好感（即使没投票）；空 tid 不去重
    engine.start();
    engine.feed(gift('u1', '甲', 'g1', '直接礼物', 2, ''));
    engine.feed(gift('u1', '甲', 'g1', '直接礼物', 2, ''));
    assert.equal(engine.snapshot().run.aff, 18); // +4 +4

    // 盲盒查找：先找 gift，找不到再找 box，再找不到用 other
    engine.pop('a');
    tick(TIMING.ask);
    engine.feed(chat('u1', '甲', '1'));
    engine.feed(gift('u1', '甲', 'item-in-box', '开出物品', 2, 't2', 'box1'));
    assert.deepEqual(engine.snapshot().run.vote?.votes, [17, 0]); // 1 + 2*8
    assert.equal(engine.snapshot().run.aff, 24); // 18 + 2*3

    // 找不到 gift 和 box -> 用 other
    engine.feed(gift('u1', '甲', 'unknown', '未知礼物', 3, 't3', 'box-none'));
    assert.deepEqual(engine.snapshot().run.vote?.votes, [20, 0]); // 17 + 3*1
    assert.equal(engine.snapshot().run.aff, 27); // 24 + 3*1

    // 关闭 gift.votes，只留 gift.aff
    engine.update({...project, gift: {...project.gift, votes: false, aff: true}});
    engine.feed(gift('u1', '甲', 'g1', '直接礼物', 1, 't4'));
    assert.deepEqual(engine.snapshot().run.vote?.votes, [20, 0]);
    assert.equal(engine.snapshot().run.aff, 29);

    // 关闭 gift.aff，只留 gift.votes
    engine.update({...project, gift: {...project.gift, votes: true, aff: false}});
    engine.feed(gift('u1', '甲', 'g1', '直接礼物', 1, 't5'));
    assert.deepEqual(engine.snapshot().run.vote?.votes, [25, 0]);
    assert.equal(engine.snapshot().run.aff, 29);

    // 两个都关：仍记日志，tag='off'
    engine.update({...project, gift: {...project.gift, votes: false, aff: false}});
    engine.feed(gift('u1', '甲', 'g1', '直接礼物', 1, 't6'));
    assert.equal(engine.snapshot().log[0].tag, 'off');
    assert.equal(engine.snapshot().log[0].votes, 0);
    assert.equal(engine.snapshot().log[0].aff, 0);

    // 礼物 fx 每秒最多 8 个，超出同一边合并票数
    engine.update({...project, gift: {...project.gift, votes: true, aff: false}});
    tick(2000);
    const fxStart = fxs.length;
    for (let i = 0; i < 20; i += 1) {
      engine.feed(gift('u1', '甲', 'g1', '直接礼物', 1, `fx-${i}`));
    }
    const firstWindow = fxs.slice(fxStart).filter(x => x.fx.type === 'gift');
    assert.equal(firstWindow.length, 8);
    tick(1000);
    const allGiftFx = fxs.slice(fxStart).filter(x => x.fx.type === 'gift');
    assert.equal(allGiftFx.length, 9); // 8 个立即 + 1 个合并
    const totalFxVotes = allGiftFx.reduce((sum, x) => sum + (x.fx.type === 'gift' ? x.fx.votes : 0), 0);
    assert.equal(totalFxVotes, 20 * 5);
  });

  it('11. 每秒 1000 条弹幕连续 60 秒：票数一条不差，推送次数不超标，无每秒倒计时推送', () => {
    const project = makeProject(
      {start: 10, cards: [makeAsk('a', 'rise', 10)], wires: []},
      {vote: {...defVote(), seconds: 65, grace: 5}},
    );
    const {engine, tick, runs, overlays, logEvents} = setup(project, 0);
    engine.pop('a');
    tick(TIMING.ask);

    // 静默 5 秒不应有每秒倒计时推送
    const idleRunCount = runs.length;
    const idleOverlayCount = overlays.length;
    tick(5000);
    assert.equal(runs.length, idleRunCount);
    assert.equal(overlays.length, idleOverlayCount);

    // 每秒 1000 条弹幕连续 60 秒（共 60,000 条）
    const startRunIdx = runs.length;
    const startOverlayIdx = overlays.length;
    const startLogIdx = logEvents.length;

    let expected1 = 0;
    let expected2 = 0;
    for (let i = 0; i < 60_000; i += 1) {
      const side = i % 5 < 3 ? '1' : '2';
      if (side === '1') expected1 += 1;
      else expected2 += 1;
      engine.feed(chat(`u-${i}`, `观众${i}`, side, true));
      tick(1);
    }
    tick(200);

    // 票数一条不差
    assert.deepEqual(engine.snapshot().run.vote?.votes, [expected1, expected2]);
    assert.equal(engine.snapshot().run.vote?.people, 60_000);

    // 推送总数和每秒推送次数不超过 12 次
    const chatRuns = runs.slice(startRunIdx);
    const chatOverlays = overlays.slice(startOverlayIdx);
    const chatLogs = logEvents.slice(startLogIdx);
    assert.ok(chatRuns.length <= 60 * 12, `run 推送次数过多: ${chatRuns.length}`);
    assert.ok(chatOverlays.length <= 60 * 12, `overlay 推送次数过多: ${chatOverlays.length}`);
    assert.ok(chatLogs.length <= 60 * 12, `log 推送次数过多: ${chatLogs.length}`);

    for (let sec = 0; sec < 60; sec += 1) {
      const from = 6000 + sec * 1000;
      const to = from + 1000;
      const rInSec = chatRuns.filter(x => x.at >= from && x.at < to).length;
      const oInSec = chatOverlays.filter(x => x.at >= from && x.at < to).length;
      assert.ok(rInSec <= 12, `第 ${sec} 秒 run 推送 ${rInSec} 次`);
      assert.ok(oInSec <= 12, `第 ${sec} 秒 overlay 推送 ${oInSec} 次`);
    }

    // 内存只留最近 LIMITS.log 条，新的在前
    const snapLogs = engine.snapshot().log;
    assert.equal(snapLogs.length, LIMITS.log);
    assert.equal(snapLogs[0].who, '观众59999');
    assert.equal(snapLogs[LIMITS.log - 1].who, `观众${60_000 - LIMITS.log}`);
  });

  it('12. 结局 now、rise、fall，同组 now 后弹，goto，over 之后手动弹，OverlayState 隐私与 run.next', () => {
    const story: Story = {
      start: 50,
      cards: [
        makeAsk('a', 'rise', 50, [{text: '分支', delta: 10}, {text: '直接结局', delta: 0}]),
        makeAsk('b', 'rise', 60),
        makeEnd('eNowFree', 'now', 0, '隐藏结局'),
        makeEnd('eNowWire', 'now', 0, '默认结局'),
        makeEnd('eRise', 'rise', 80, '高好感结局'),
        makeEnd('eFall', 'fall', 20, '低好感结局'),
      ],
      wires: [
        {id: 'w1', from: 'a', option: 0, to: 'b'},
        {id: 'w2', from: 'a', option: 0, to: 'eNowWire'},
        {id: 'w3', from: 'a', option: 1, to: 'eNowWire'},
      ],
    };
    const project = makeProject(story);
    const {engine, tick} = setup(project);

    // now 的自由结局不列进 run.next，也不自动触发
    assert.equal(engine.snapshot().run.next.some(n => n.card === 'eNowFree'), false);
    assert.equal(engine.snapshot().run.next.some(n => n.card === 'eRise'), true);
    assert.equal(engine.snapshot().run.next.some(n => n.card === 'eFall'), true);

    engine.start();
    // a 弹出
    assert.equal(engine.snapshot().run.vote?.card, 'a');

    // 检查 OverlayState 不含观众名、card.note、直播间号
    engine.feed(chat('u1', '秘密观众甲', '1'));
    const ovStr = JSON.stringify(engine.snapshot().overlay);
    assert.equal(ovStr.includes('秘密观众甲'), false);
    assert.equal(ovStr.includes('主播提醒'), false);

    // 选 1（+10 -> 60），同组接 b(rise 60) 和 eNowWire(now)，b 已满足应先弹 b 而不是 now 结局
    engine.pick(1);
    tick(TIMING.result + TIMING.gap);
    assert.equal(engine.snapshot().run.over, '');
    assert.equal(engine.snapshot().run.vote?.card, 'b');

    // 测 eRise 自由结局直接触发
    engine.hide();
    engine.affect({set: 80});
    tick(TIMING.gap);
    assert.equal(engine.snapshot().run.over, 'eRise');
    assert.equal(engine.snapshot().run.vote, null);
    assert.deepEqual(engine.snapshot().run.next, []);
    assert.equal(engine.snapshot().overlay.ending, '高好感结局');

    // 关闭 showEnd 时 overlay.ending 为空
    engine.update({...project, look: {...project.look, showEnd: false}});
    assert.equal(engine.snapshot().overlay.ending, '');
    engine.update({...project, look: {...project.look, showEnd: true}});
    assert.equal(engine.snapshot().overlay.ending, '高好感结局');

    // over 之后好感仍可变化，但不自动弹任何东西
    engine.affect({set: 10});
    assert.equal(engine.snapshot().run.aff, 10);
    assert.equal(engine.snapshot().run.over, 'eRise');
    assert.equal(engine.snapshot().run.vote, null);

    // over 之后手动 pop 提问卡会清掉 over
    engine.pop('a');
    assert.equal(engine.snapshot().run.over, '');
    assert.equal(engine.snapshot().run.vote?.card, 'a');

    // 选 2 接线到 eNowWire，直接进入 now 结局
    engine.pick(2);
    tick(TIMING.result + TIMING.gap);
    assert.equal(engine.snapshot().run.over, 'eNowWire');
    assert.equal(engine.snapshot().overlay.ending, '默认结局');

    // goto 清掉 over，wait 变成只有这张，并按刚开始等检查触发
    engine.goto('eFall');
    assert.equal(engine.snapshot().run.over, '');
    // 当前 aff=10 (<=20)，刚等 eFall 时未 >20，不立刻触发
    assert.deepEqual(engine.snapshot().run.next.map(n => n.card), ['eFall']);
    engine.affect({set: 30}); // >20 上膛
    assert.equal(engine.snapshot().run.over, '');
    engine.affect({set: 20}); // <=20 触发 fall 结局
    assert.equal(engine.snapshot().run.over, 'eFall');

    // 手动 pop 自由 now 结局
    engine.pop('eNowFree');
    assert.equal(engine.snapshot().run.over, 'eNowFree');
    assert.equal(engine.snapshot().overlay.ending, '隐藏结局');
  });

  it('13. run.next 进度条基线远离更新、排序与 update 删卡打断投票', () => {
    const story: Story = {
      start: 40,
      cards: [
        makeAsk('wCard', 'rise', 80),
        makeAsk('fNear', 'rise', 50),
        makeAsk('fFar', 'rise', 90),
      ],
      wires: [{id: 'w1', from: 'fFar', option: 0, to: 'wCard'}],
    };
    const project = makeProject(story, {progress: {...defProgress(40), wait: ['wCard']}});
    const {engine} = setup(project);

    // 排序：wait 里的 wCard(need 40) 排在自由卡 fNear(need 10) 前，同为自由卡 need 小的在前
    assert.deepEqual(engine.snapshot().run.next.map(n => n.card), ['wCard', 'fNear', 'fFar']);

    // 好感比起始基线 40 更远（降到 20）时 progress=0 且基线更新为 20
    engine.affect({set: 20});
    assert.equal(engine.snapshot().run.next.find(n => n.card === 'wCard')?.progress, 0);
    // 再涨到 50：(50-20)/(80-20) = 0.5
    engine.affect({set: 50});
    assert.equal(engine.snapshot().run.next.find(n => n.card === 'wCard')?.progress, 0.5);

    // update 修改内容不打断投票，但删掉正在投的卡片会停掉当前投票
    engine.pop('wCard');
    engine.update({
      ...project,
      story: {
        ...story,
        cards: story.cards.map(c => (c.id === 'wCard' ? {...c, title: '改了标题'} : c)),
      },
    });
    assert.equal(engine.snapshot().run.vote?.card, 'wCard');
    assert.equal(engine.snapshot().overlay.vote?.question, '改了标题');

    engine.update({
      ...project,
      story: {
        ...story,
        cards: story.cards.filter(c => c.id !== 'wCard'),
        wires: [],
      },
    });
    assert.equal(engine.snapshot().run.vote, null);
  });

  it('14. run.on=false 不自动弹但可手动操作，开播检查已满足；tid 5000 上限与 dispose 清理定时器', () => {
    const story: Story = {
      start: 10,
      cards: [makeAsk('a', 'rise', 20)],
      wires: [],
    };
    const project = makeProject(story, {
      gift: {
        votes: false,
        aff: true,
        table: [{id: 'g1', name: '糖', icon: '', price: 1, votes: 0, aff: 1}],
        other: {votes: 0, aff: 0},
        pick: ['', ''],
      },
    });
    const {engine, tick, pendingCount, runs} = setup(project);

    // run.on=false 时手动 affect 超过阈值不自动弹，礼物不加好感
    engine.affect({set: 25});
    assert.equal(engine.snapshot().run.aff, 25);
    assert.equal(engine.snapshot().run.vote, null);
    engine.feed(gift('u1', '甲', 'g1', '糖', 5, 'x1'));
    assert.equal(engine.snapshot().run.aff, 25);

    // 从 false 变 true 时检查一次，立刻弹出已满足的 a
    engine.start();
    assert.equal(engine.snapshot().run.vote?.card, 'a');

    // tid 去重只记最近 5000 个
    const sTid = setup(makeProject({start: 0, cards: [], wires: []}, {
      gift: {
        votes: false,
        aff: true,
        table: [{id: 'g1', name: '糖', icon: '', price: 1, votes: 0, aff: 1}],
        other: {votes: 0, aff: 0},
        pick: ['', ''],
      },
    }));
    sTid.engine.start();
    for (let i = 0; i < 5001; i += 1) {
      sTid.engine.feed(gift('u1', '甲', 'g1', '糖', 1, `tid-${i}`));
    }
    const beforeEvicted = sTid.engine.snapshot().log[0].id;
    // tid-1 仍在最近 5000 中 -> 忽略
    sTid.engine.feed(gift('u1', '甲', 'g1', '糖', 1, 'tid-1'));
    assert.equal(sTid.engine.snapshot().log[0].id, beforeEvicted);
    // tid-0 已被挤出 -> 可再次计入
    sTid.engine.feed(gift('u1', '甲', 'g1', '糖', 1, 'tid-0'));
    assert.equal(sTid.engine.snapshot().log[0].id, beforeEvicted + 1);

    // dispose 后清掉所有定时器且不再触发事件
    const runsBeforeDispose = runs.length;
    engine.dispose();
    assert.equal(pendingCount(), 0);
    tick(60_000);
    assert.equal(runs.length, runsBeforeDispose);
  });

  it('15. hide 在各阶段收起与 update 删卡后，均隔 gap 继续处理排队卡片且不重弹被收起卡', () => {
    const phases = ['ask', 'vote', 'count', 'choose', 'resultBeforeAff', 'resultAfterAff'] as const;
    for (const p of phases) {
      const story: Story = {
        start: 20,
        cards: [
          makeAsk('a', 'rise', 20, [{text: '一', delta: 0}, {text: '二', delta: 0}]),
          makeAsk('b', 'rise', 50, [{text: '一', delta: 0}, {text: '二', delta: 0}]),
        ],
        wires: [],
      };
      const project = makeProject(story, {vote: {...defVote(), seconds: 10, grace: 4, tie: 0}});
      const {engine, tick} = setup(project);
      engine.start();
      assert.equal(engine.snapshot().run.vote?.card, 'a');

      // 投票期间让 b 满足条件进入排队，然后让好感回到 25（a 仍在触发区）
      engine.affect({set: 60});
      engine.affect({set: 25});
      assert.equal(engine.snapshot().run.next.find(n => n.card === 'b')?.due, true);

      if (p === 'vote') {
        tick(TIMING.ask);
      } else if (p === 'count') {
        tick(TIMING.ask + 10_000);
      } else if (p === 'choose') {
        tick(TIMING.ask + 14_000);
      } else if (p === 'resultBeforeAff') {
        engine.pick(1);
        tick(500);
      } else if (p === 'resultAfterAff') {
        engine.pick(1);
        tick(TIMING.resultAff + 100);
      }

      engine.hide();
      assert.equal(engine.snapshot().run.vote, null, `${p} 阶段 hide 后应立刻收起`);

      // gap 结束前不弹
      tick(TIMING.gap - 1);
      assert.equal(engine.snapshot().run.vote, null, `${p} 阶段 gap 未到不应弹`);

      // 满 1.2 秒后弹排队的 b（不是被收起的 a）
      tick(1);
      assert.equal(engine.snapshot().run.vote?.card, 'b', `${p} 阶段 hide 后应弹 b`);

      // 若是 resultAfterAff 之外的阶段，a 的结果未生效
      if (p !== 'resultAfterAff') {
        assert.deepEqual(engine.snapshot().run.path, []);
      } else {
        assert.equal(engine.snapshot().run.path.length, 1);
      }
    }

    // update 删掉正在投票的卡片时，也要隔 gap 继续弹排队的 b
    const storyUpd: Story = {
      start: 20,
      cards: [makeAsk('a', 'rise', 20), makeAsk('b', 'rise', 50)],
      wires: [],
    };
    const projUpd = makeProject(storyUpd);
    const s = setup(projUpd);
    s.engine.start();
    assert.equal(s.engine.snapshot().run.vote?.card, 'a');
    s.engine.affect({set: 60});
    s.engine.update({
      ...projUpd,
      story: {start: 20, cards: [makeAsk('b', 'rise', 50)], wires: []},
    });
    assert.equal(s.engine.snapshot().run.vote, null);
    s.tick(TIMING.gap - 1);
    assert.equal(s.engine.snapshot().run.vote, null);
    s.tick(1);
    assert.equal(s.engine.snapshot().run.vote?.card, 'b');
  });

  it('16. 投票期间 goto(X)：优先于选项连线、只管一次、run.next 可见，undo/restart/load 清掉指定', () => {
    const story: Story = {
      start: 20,
      cards: [
        makeAsk('a', 'rise', 20, [{text: '去Y', delta: 0}, {text: '去Z', delta: 0}]),
        makeAsk('x', 'rise', 40, [{text: '去Z', delta: 0}, {text: '无', delta: 0}]),
        makeAsk('y', 'rise', 20),
        makeAsk('z', 'rise', 80),
      ],
      wires: [
        {id: 'w1', from: 'a', option: 0, to: 'y'},
        {id: 'w2', from: 'a', option: 1, to: 'z'},
        {id: 'w3', from: 'x', option: 0, to: 'z'},
      ],
    };

    // 场景 A：投票期间 goto(x)，投票中 x 满足条件，结束后不被 y 覆盖且弹出 x；x 结束后正常切到 z
    const s1 = setup(makeProject(story));
    s1.engine.start();
    assert.equal(s1.engine.snapshot().run.vote?.card, 'a');

    s1.engine.goto('x');
    // 投票期间 run.next 能看到 x
    assert.deepEqual(s1.engine.snapshot().run.next.map(n => n.card), ['x']);
    assert.equal(s1.engine.snapshot().run.next[0].due, false);

    // 投票期间好感涨到 50 让 x 满足条件，随后退回 30
    s1.engine.affect({set: 50});
    assert.equal(s1.engine.snapshot().run.next.find(n => n.card === 'x')?.due, true);
    s1.engine.affect({set: 30});

    // a 选 1（原本连线到 y），结果生效后 wait 仍只有 x，gap 后弹出 x
    s1.engine.pick(1);
    s1.tick(TIMING.result + TIMING.gap);
    assert.equal(s1.engine.snapshot().run.vote?.card, 'x');

    // 只管这一次：x 选 1 后正常进入 z
    s1.engine.pick(1);
    s1.tick(TIMING.result + TIMING.gap);
    assert.equal(s1.engine.snapshot().run.vote, null);
    assert.deepEqual(s1.engine.snapshot().run.next.map(n => n.card), ['z']);

    // 场景 B：undo / restart / load 清掉投票期间的 goto 指定
    for (const action of ['undo', 'restart', 'load'] as const) {
      const proj = makeProject(story);
      const s = setup(proj);
      s.engine.start();
      assert.equal(s.engine.snapshot().run.vote?.card, 'a');
      s.engine.goto('x');
      if (action === 'undo') {
        s.engine.undo();
      } else if (action === 'restart') {
        s.engine.restart();
      } else {
        s.engine.load(proj);
        s.engine.start();
      }
      // 再次弹 a 并选 1，应走正常连线 y，不再被之前的 goto(x) 锁住
      if (s.engine.snapshot().run.vote?.card !== 'a') {
        s.engine.pop('a');
      }
      s.engine.pick(1);
      s.tick(TIMING.result + TIMING.gap);
      assert.equal(s.engine.snapshot().run.vote?.card, 'y', `${action} 后应清掉 goto 指定`);
    }
  });

  it('17. 断线期间新进入 vote（新弹、平票加时、count 加秒）自动 offline 暂停，支持强行继续与上线恢复', () => {
    const project = makeProject(
      {start: 10, cards: [makeAsk('a', 'rise', 10)], wires: []},
      {vote: {...defVote(), seconds: 10, grace: 4, tie: 8}},
    );
    const {engine, tick} = setup(project);

    // 1) 断线后新弹卡片进入 vote -> 一进去就是 paused: 'offline', running: false + sys 日志
    engine.online(false);
    engine.pop('a');
    tick(TIMING.ask);
    let v = engine.snapshot().run.vote!;
    assert.equal(v.phase, 'vote');
    assert.equal(v.paused, 'offline');
    assert.equal(v.running, false);
    assert.equal(v.left, 10_000);
    assert.equal(engine.snapshot().log[0].kind, 'sys');
    assert.equal(engine.snapshot().log[0].text, '弹幕断开了，倒计时先停住');

    // 断线暂停期间时间不走
    tick(5000);
    assert.equal(engine.snapshot().run.vote?.left, 10_000);

    // 用户手动 pause(false) 强行走，不会被再次自动停住（重复 online(false) 也不停）
    engine.pause(false);
    assert.equal(engine.snapshot().run.vote?.running, true);
    assert.equal(engine.snapshot().run.vote?.paused, '');
    engine.online(false);
    tick(3000);
    assert.equal(engine.snapshot().run.vote?.running, true);
    assert.equal(engine.snapshot().run.vote?.left, 7000);

    // 2) 仍在断线中：平票加时回到 vote -> 一进去就 offline 暂停并记 sys 日志
    engine.feed(chat('u1', '甲', '1'));
    engine.feed(chat('u2', '乙', '2'));
    const sysBeforeTie = engine.snapshot().log.filter(l => l.kind === 'sys').length;
    tick(7000 + 4000); // vote 结束 -> count 结束 -> 平票加时进入 vote
    v = engine.snapshot().run.vote!;
    assert.equal(v.phase, 'vote');
    assert.equal(v.paused, 'offline');
    assert.equal(v.running, false);
    assert.equal(v.left, 8000);
    assert.equal(v.total, 8000);
    assert.equal(engine.snapshot().log.filter(l => l.kind === 'sys').length, sysBeforeTie + 1);

    // online(true) 后自动开始走
    engine.online(true);
    assert.equal(engine.snapshot().run.vote?.running, true);
    assert.equal(engine.snapshot().run.vote?.paused, '');
    tick(8000);
    assert.equal(engine.snapshot().run.vote?.phase, 'count');

    // 3) count 阶段断线再 extend -> 回到 vote 一进去就 offline 暂停并记 sys 日志
    engine.online(false);
    const sysBeforeExtend = engine.snapshot().log.filter(l => l.kind === 'sys').length;
    engine.extend(6);
    v = engine.snapshot().run.vote!;
    assert.equal(v.phase, 'vote');
    assert.equal(v.paused, 'offline');
    assert.equal(v.running, false);
    assert.equal(v.left, 6000);
    assert.equal(v.total, 6000);
    assert.equal(engine.snapshot().log.filter(l => l.kind === 'sys').length, sysBeforeExtend + 1);

    // online(true) 恢复后，再发生一次新的断线才会再次自动暂停
    engine.online(true);
    assert.equal(engine.snapshot().run.vote?.running, true);
    tick(2000);
    engine.online(false);
    assert.equal(engine.snapshot().run.vote?.paused, 'offline');
    assert.equal(engine.snapshot().run.vote?.running, false);
    assert.equal(engine.snapshot().run.vote?.left, 4000);
  });

  it('18. stop() 时正在投票按 hide() 收起，排队卡片留到下次 start() 再弹', () => {
    const story: Story = {
      start: 20,
      cards: [
        makeAsk('a', 'rise', 20, [{text: '加十', delta: 10}, {text: '减十', delta: -10}]),
        makeAsk('b', 'rise', 50),
      ],
      wires: [],
    };
    const {engine, tick} = setup(makeProject(story));
    engine.start();
    assert.equal(engine.snapshot().run.vote?.card, 'a');

    // 投票期间 b 进入排队
    engine.affect({set: 60});
    assert.equal(engine.snapshot().run.next.find(n => n.card === 'b')?.due, true);

    // stop()：收起当前投票，不改好感与 path，画面上不再停留，gap 后也不自动弹
    engine.stop();
    assert.equal(engine.snapshot().run.on, false);
    assert.equal(engine.snapshot().run.vote, null);
    assert.equal(engine.snapshot().overlay.vote, null);
    assert.equal(engine.snapshot().run.aff, 60);
    assert.deepEqual(engine.snapshot().run.path, []);
    tick(5000);
    assert.equal(engine.snapshot().run.vote, null);

    // 下次 start()：被 stop 收起的 a 不会立刻重弹，排队的 b 弹出来
    engine.start();
    assert.equal(engine.snapshot().run.vote?.card, 'b');
  });

  it('19. 结局后手动 pop 提问卡按 undo 规则处理，触发区里的自由卡不自动弹，选项连线卡照常弹', () => {
    const story: Story = {
      start: 80,
      cards: [
        makeAsk('freeLow', 'rise', 20),
        makeAsk('manual', 'rise', 95, [{text: '无连线', delta: 0}, {text: '接branch', delta: 0}]),
        makeAsk('branch', 'rise', 50),
        makeEnd('eEnd', 'now', 0, '手动结局'),
      ],
      wires: [
        {id: 'w1', from: 'manual', option: 1, to: 'branch'},
        {id: 'w2', from: 'branch', option: 0, to: 'manual'},
      ],
    };

    // 场景 A：结局后手动 pop('manual') 并选无连线 -> 已在触发区的 freeLow(rise 20, aff=80) 不会自动弹
    const s1 = setup(makeProject(story));
    s1.engine.pop('eEnd');
    s1.engine.start();
    assert.equal(s1.engine.snapshot().run.over, 'eEnd');

    s1.engine.pop('manual');
    assert.equal(s1.engine.snapshot().run.over, '');
    s1.engine.pick(1); // 无连线
    s1.tick(TIMING.result + TIMING.gap);
    assert.equal(s1.engine.snapshot().run.vote, null);

    // 必须离开触发区 (<20) 再回来 (>=20) 才会弹 freeLow
    s1.engine.affect({set: 85});
    assert.equal(s1.engine.snapshot().run.vote, null);
    s1.engine.affect({set: 15});
    s1.engine.affect({set: 20});
    assert.equal(s1.engine.snapshot().run.vote?.card, 'freeLow');

    // 场景 B：结局后手动 pop('manual') 并选带连线的选项 -> 连线带出的 branch(rise 50, aff=80) 照常弹出
    const s2 = setup(makeProject(story));
    s2.engine.pop('eEnd');
    s2.engine.start();
    s2.engine.pop('manual');
    s2.engine.pick(2); // 接 branch
    s2.tick(TIMING.result + TIMING.gap);
    assert.equal(s2.engine.snapshot().run.vote?.card, 'branch');
  });

  it('20. 代表礼物（GiftSet.pick）：直接加边、不随弹幕搬家、两边都送、人数去重、盲盒顺序、普通礼物与开关规则', () => {
    const project = makeProject(
      {start: 10, cards: [makeAsk('a', 'rise', 90)], wires: []},
      {
        vote: {...defVote(), seconds: 10, grace: 4, tie: 0},
        gift: {
          votes: true,
          aff: true,
          table: [
            {id: 'p1', name: '红花', icon: 'https://example.com/1.png', price: 10, votes: 10, aff: 2},
            {id: 'p2', name: '蓝星', icon: 'https://example.com/2.png', price: 20, votes: 20, aff: 3},
            {id: 'norm', name: '糖果', icon: '', price: 5, votes: 5, aff: 1},
            {id: 'zero', name: '空气', icon: '', price: 1, votes: 0, aff: 1},
          ],
          other: {votes: 1, aff: 0},
          pick: ['p1', 'p2'],
        },
      },
    );
    const {engine, tick, fxs} = setup(project);
    engine.start();

    // 没在投票时送代表礼物不加票（好感照常加），日志 side=0
    engine.feed(gift('u0', '路人', 'p1', '红花', 1, 't0'));
    assert.equal(engine.snapshot().run.aff, 12);
    assert.equal(engine.snapshot().log[0].side, 0);
    assert.equal(engine.snapshot().log[0].votes, 0);
    assert.equal(fxs.filter(f => f.fx.type === 'gift').length, 0);

    // 弹卡片：ask 阶段也不收票
    engine.pop('a');
    engine.feed(gift('u0', '路人', 'p1', '红花', 1, 't-ask'));
    assert.deepEqual(engine.snapshot().run.vote?.votes, [0, 0]);
    assert.equal(engine.snapshot().run.vote?.people, 0);
    assert.equal(engine.snapshot().log[0].side, 0);

    // 进入 vote 阶段
    tick(TIMING.ask);

    // 1. 甲没发弹幕，直接送 2 个 p1 -> 1 号 +20，people=1，日志 side=1 tag=''，发 gift fx，好感照加
    const affBefore = engine.snapshot().run.aff;
    engine.feed(gift('u1', '甲', 'p1', '红花', 2, 't1'));
    assert.deepEqual(engine.snapshot().run.vote?.votes, [20, 0]);
    assert.equal(engine.snapshot().run.vote?.people, 1);
    assert.equal(engine.snapshot().run.vote?.held, 0);
    assert.equal(engine.snapshot().run.aff, affBefore + 4);
    assert.equal(engine.snapshot().log[0].side, 1);
    assert.equal(engine.snapshot().log[0].tag, '');
    assert.equal(engine.snapshot().log[0].votes, 20);
    const lastFx = fxs.filter(f => f.fx.type === 'gift').at(-1)?.fx;
    assert.deepEqual(lastFx, {type: 'gift', side: 1, votes: 20, text: '红花 ×2'});

    // 2. 甲两边都送：再送 1 个 p2 -> 2 号 +20，people 仍为 1
    engine.feed(gift('u1', '甲', 'p2', '蓝星', 1, 't2'));
    assert.deepEqual(engine.snapshot().run.vote?.votes, [20, 20]);
    assert.equal(engine.snapshot().run.vote?.people, 1);
    assert.equal(engine.snapshot().log[0].side, 2);
    assert.equal(engine.snapshot().log[0].tag, '');

    // 3. 甲再发弹幕 '2' -> 不算重复，2 号 +1，people 仍为 1（又发弹幕又送代表礼物只算 1 人）
    engine.feed(chat('u1', '甲', '2'));
    assert.deepEqual(engine.snapshot().run.vote?.votes, [20, 21]);
    assert.equal(engine.snapshot().run.vote?.people, 1);
    assert.equal(engine.snapshot().log[0].tag, '');

    // 甲再发 '2'（once=true）-> 重复
    engine.feed(chat('u1', '甲', '2'));
    assert.deepEqual(engine.snapshot().run.vote?.votes, [20, 21]);
    assert.equal(engine.snapshot().log[0].tag, 'repeat');

    // 甲改发弹幕 '1' -> 只有甲自己的 1 张弹幕票移去 1 号，代表礼物 20 / 20 不搬家
    engine.feed(chat('u1', '甲', '1'));
    assert.deepEqual(engine.snapshot().run.vote?.votes, [21, 20]);
    assert.equal(engine.snapshot().run.vote?.people, 1);

    // 4. 乙先发弹幕 '1'，送普通礼物 norm(+5)，送代表礼物 p2(+20)，再改投 '2'
    engine.feed(chat('u2', '乙', '1'));
    assert.deepEqual(engine.snapshot().run.vote?.votes, [22, 20]);
    assert.equal(engine.snapshot().run.vote?.people, 2);
    engine.feed(gift('u2', '乙', 'norm', '糖果', 1, 't3'));
    assert.deepEqual(engine.snapshot().run.vote?.votes, [27, 20]);
    engine.feed(gift('u2', '乙', 'p2', '蓝星', 1, 't4'));
    assert.deepEqual(engine.snapshot().run.vote?.votes, [27, 40]);
    assert.equal(engine.snapshot().run.vote?.people, 2);
    // 乙改投 2：乙的弹幕 1 票 + 普通礼物 5 票搬到 2 号，代表礼物票不变
    engine.feed(chat('u2', '乙', '2'));
    assert.deepEqual(engine.snapshot().run.vote?.votes, [21, 46]);
    assert.equal(engine.snapshot().run.vote?.people, 2);

    // 5. 丙先送普通礼物（held），再送代表礼物 p1（不释放 held），再发弹幕 '2'（释放 held 到 2 号）
    engine.feed(gift('u3', '丙', 'norm', '糖果', 1, 't5'));
    assert.equal(engine.snapshot().run.vote?.held, 5);
    assert.equal(engine.snapshot().run.vote?.people, 2);
    assert.equal(engine.snapshot().log[0].tag, 'held');
    engine.feed(gift('u3', '丙', 'p1', '红花', 1, 't6'));
    assert.deepEqual(engine.snapshot().run.vote?.votes, [31, 46]);
    assert.equal(engine.snapshot().run.vote?.held, 5);
    assert.equal(engine.snapshot().run.vote?.people, 3);
    engine.feed(chat('u3', '丙', '2'));
    assert.deepEqual(engine.snapshot().run.vote?.votes, [31, 52]); // +1 弹幕 +5 held
    assert.equal(engine.snapshot().run.vote?.held, 0);
    assert.equal(engine.snapshot().run.vote?.people, 3);

    // 6. 盲盒顺序：先找 gift 再找 box
    // gift 不在表里、box 为 p2 -> 命中 p2 规则，直接给 2 号加 20
    engine.feed(gift('u4', '丁', 'mystery-item', '盲盒开出', 1, 't7', 'p2'));
    assert.deepEqual(engine.snapshot().run.vote?.votes, [31, 72]);
    assert.equal(engine.snapshot().run.vote?.people, 4);
    assert.equal(engine.snapshot().log[0].side, 2);
    // gift 在表里（norm）而 box 为 p1 -> 命中 norm，走普通礼物（未发弹幕进 held，不加 people）
    engine.feed(gift('u5', '戊', 'norm', '糖果', 1, 't8', 'p1'));
    assert.deepEqual(engine.snapshot().run.vote?.votes, [31, 72]);
    assert.equal(engine.snapshot().run.vote?.held, 5);
    assert.equal(engine.snapshot().run.vote?.people, 4);
    assert.equal(engine.snapshot().log[0].tag, 'held');

    // 7. count 与 choose 阶段照常收代表礼物
    tick(10_000);
    assert.equal(engine.snapshot().run.vote?.phase, 'count');
    engine.feed(gift('u6', '己', 'p1', '红花', 1, 't9'));
    assert.deepEqual(engine.snapshot().run.vote?.votes, [41, 72]);
    assert.equal(engine.snapshot().run.vote?.people, 5);

    // 关闭 gift.votes：不加票、不加 people，日志 side=0
    engine.update({...project, gift: {...project.gift, votes: false}});
    const affBeforeOff = engine.snapshot().run.aff;
    engine.feed(gift('u7', '庚', 'p1', '红花', 1, 't10'));
    assert.deepEqual(engine.snapshot().run.vote?.votes, [41, 72]);
    assert.equal(engine.snapshot().run.vote?.people, 5);
    assert.equal(engine.snapshot().log[0].side, 0);
    assert.equal(engine.snapshot().log[0].votes, 0);
    assert.equal(engine.snapshot().run.aff, affBeforeOff + 2);

    // choose 阶段也能收代表礼物（开回 gift.votes，重弹并进入 choose）
    engine.update({...project, gift: {...project.gift, votes: true, aff: false}});
    engine.pop('a');
    tick(TIMING.ask + 14_000);
    assert.equal(engine.snapshot().run.vote?.phase, 'choose');
    engine.feed(gift('u8', '辛', 'p2', '蓝星', 1, 't11'));
    assert.deepEqual(engine.snapshot().run.vote?.votes, [0, 20]);
    assert.equal(engine.snapshot().run.vote?.people, 1);

    // result 阶段不再收票，且 aff=false 时 tag='off'
    engine.pick(2);
    assert.equal(engine.snapshot().run.vote?.phase, 'result');
    engine.feed(gift('u9', '壬', 'p1', '红花', 1, 't12'));
    assert.deepEqual(engine.snapshot().run.vote?.votes, [0, 20]);
    assert.equal(engine.snapshot().run.vote?.people, 1);
    assert.equal(engine.snapshot().log[0].side, 0);
    assert.equal(engine.snapshot().log[0].tag, 'off');
  });

  it('21. 缩到旁边：三种 mini、手动 small 取消自动计时、暂停不影响、阶段与 overlay.small、平票加时与清理计时', () => {
    const story: Story = {
      start: 10,
      cards: [makeAsk('a', 'rise', 90), makeAsk('b', 'rise', 95)],
      wires: [],
    };

    // A. mini = 'start'：弹出即 small=true；到 count/choose/result 时 overlay.small=false 而 run.vote.small=true；平票加时回到 vote 又为 true
    const sStart = setup(makeProject(story, {
      vote: {...defVote(), seconds: 10, grace: 4, tie: 8, mini: 'start', miniAfter: 3},
    }));
    // 没在投票时 small() 什么都不做
    const runsIdle = sStart.runs.length;
    const overlaysIdle = sStart.overlays.length;
    sStart.engine.small(true);
    assert.equal(sStart.runs.length, runsIdle);
    assert.equal(sStart.overlays.length, overlaysIdle);

    sStart.engine.pop('a');
    assert.equal(sStart.engine.snapshot().run.vote?.phase, 'ask');
    assert.equal(sStart.engine.snapshot().run.vote?.small, true);
    assert.equal(sStart.engine.snapshot().overlay.vote?.small, true);

    sStart.tick(TIMING.ask);
    assert.equal(sStart.engine.snapshot().run.vote?.phase, 'vote');
    assert.equal(sStart.engine.snapshot().run.vote?.small, true);
    assert.equal(sStart.engine.snapshot().overlay.vote?.small, true);

    // 投成平票，进 count -> overlay.small=false，run.vote.small 仍为 true
    sStart.engine.feed(chat('u1', '甲', '1'));
    sStart.engine.feed(chat('u2', '乙', '2'));
    sStart.tick(10_000);
    assert.equal(sStart.engine.snapshot().run.vote?.phase, 'count');
    assert.equal(sStart.engine.snapshot().run.vote?.small, true);
    assert.equal(sStart.engine.snapshot().overlay.vote?.small, false);

    // count 结束平票加时回到 vote -> overlay.small 又变 true
    sStart.tick(4000);
    assert.equal(sStart.engine.snapshot().run.vote?.phase, 'vote');
    assert.equal(sStart.engine.snapshot().run.vote?.small, true);
    assert.equal(sStart.engine.snapshot().overlay.vote?.small, true);

    // 再次 count -> choose -> result：overlay.small 均为 false，run.vote.small 仍为 true
    sStart.tick(8000);
    assert.equal(sStart.engine.snapshot().run.vote?.phase, 'count');
    assert.equal(sStart.engine.snapshot().overlay.vote?.small, false);
    sStart.tick(4000);
    assert.equal(sStart.engine.snapshot().run.vote?.phase, 'choose');
    assert.equal(sStart.engine.snapshot().run.vote?.small, true);
    assert.equal(sStart.engine.snapshot().overlay.vote?.small, false);

    sStart.engine.pick(1);
    assert.equal(sStart.engine.snapshot().run.vote?.phase, 'result');
    assert.equal(sStart.engine.snapshot().run.vote?.small, true);
    assert.equal(sStart.engine.snapshot().overlay.vote?.small, false);

    // B. mini = 'button'：不自动缩小；手动 small(true/false) 立刻推送 run 与 overlay
    const sBtn = setup(makeProject(story, {
      vote: {...defVote(), seconds: 20, grace: 4, mini: 'button', miniAfter: 2},
    }));
    sBtn.engine.pop('a');
    assert.equal(sBtn.engine.snapshot().run.vote?.small, false);
    assert.equal(sBtn.engine.snapshot().overlay.vote?.small, false);
    sBtn.tick(5000);
    assert.equal(sBtn.engine.snapshot().run.vote?.small, false);

    const r0 = sBtn.runs.length;
    const o0 = sBtn.overlays.length;
    sBtn.engine.small(true);
    assert.equal(sBtn.runs.length, r0 + 1);
    assert.equal(sBtn.overlays.length, o0 + 1);
    assert.equal(sBtn.runs.at(-1)?.run.vote?.small, true);
    assert.equal(sBtn.overlays.at(-1)?.overlay.vote?.small, true);

    sBtn.engine.small(false);
    assert.equal(sBtn.runs.length, r0 + 2);
    assert.equal(sBtn.overlays.length, o0 + 2);
    assert.equal(sBtn.runs.at(-1)?.run.vote?.small, false);
    assert.equal(sBtn.overlays.at(-1)?.overlay.vote?.small, false);

    // C. mini = 'after'：从弹出那一刻算起 miniAfter 秒自动变 true 并立刻推送；暂停不影响计时
    const sAfter = setup(makeProject(story, {
      vote: {...defVote(), seconds: 20, grace: 4, mini: 'after', miniAfter: 3},
    }));
    sAfter.engine.pop('a');
    assert.equal(sAfter.engine.snapshot().run.vote?.small, false);
    sAfter.tick(TIMING.ask); // t=1000 进入 vote
    assert.equal(sAfter.engine.snapshot().run.vote?.small, false);
    // 暂停投票，自动缩小计时不受暂停影响
    sAfter.engine.pause(true);
    assert.equal(sAfter.engine.snapshot().run.vote?.paused, 'user');
    sAfter.tick(1999); // t=2999
    assert.equal(sAfter.engine.snapshot().run.vote?.small, false);
    const runsBeforeAuto = sAfter.runs.length;
    const overlaysBeforeAuto = sAfter.overlays.length;
    sAfter.tick(1); // t=3000 满 3 秒
    assert.equal(sAfter.runs.length, runsBeforeAuto + 1);
    assert.equal(sAfter.overlays.length, overlaysBeforeAuto + 1);
    assert.equal(sAfter.engine.snapshot().run.vote?.small, true);
    assert.equal(sAfter.engine.snapshot().overlay.vote?.small, true);

    // D. 手动按过之后，这次投票的自动计时取消
    const sManual = setup(makeProject(story, {
      vote: {...defVote(), seconds: 20, grace: 4, mini: 'after', miniAfter: 4},
    }));
    sManual.engine.pop('a');
    sManual.tick(1500);
    sManual.engine.small(true);
    sManual.engine.small(false);
    sManual.tick(5000);
    assert.equal(sManual.engine.snapshot().run.vote?.small, false);

    // 即使当前已经是 false，手动按 small(false) 也取消自动计时
    sManual.engine.pop('a');
    sManual.tick(1500);
    sManual.engine.small(false);
    sManual.tick(5000);
    assert.equal(sManual.engine.snapshot().run.vote?.small, false);

    // E. 超过 vote 阶段进入 count 后，miniAfter 到期不再把 small 变 true
    const sLate = setup(makeProject(story, {
      vote: {...defVote(), seconds: 2, grace: 6, mini: 'after', miniAfter: 5},
    }));
    sLate.engine.pop('a');
    sLate.tick(TIMING.ask + 2000); // t=3000 进入 count
    assert.equal(sLate.engine.snapshot().run.vote?.phase, 'count');
    sLate.tick(3000); // t=6000 越过 5 秒
    assert.equal(sLate.engine.snapshot().run.vote?.small, false);
    assert.equal(sLate.engine.snapshot().overlay.vote?.small, false);

    // F. 收起（hide）后旧计时器不会影响下一次投票
    const projHide = makeProject(story, {
      vote: {...defVote(), seconds: 20, grace: 4, mini: 'after', miniAfter: 4},
    });
    const sHide = setup(projHide);
    sHide.engine.pop('a');
    sHide.tick(2000);
    sHide.engine.hide();
    // 切换成 button 并立刻弹下一张，再过 5 秒不能被上一次残留计时器改小
    sHide.engine.update({...projHide, vote: {...projHide.vote, mini: 'button'}});
    sHide.engine.pop('b');
    sHide.tick(5000);
    assert.equal(sHide.engine.snapshot().run.vote?.card, 'b');
    assert.equal(sHide.engine.snapshot().run.vote?.small, false);

    // G. stop / restart / undo / load / dispose 全部清理自动计时器且不报错
    for (const action of ['stop', 'restart', 'undo', 'load', 'dispose'] as const) {
      const proj = makeProject(story, {
        vote: {...defVote(), seconds: 20, grace: 4, mini: 'after', miniAfter: 4},
      });
      const s = setup(proj);
      s.engine.start();
      s.engine.pop('a');
      s.tick(1500);
      assert.ok(s.pendingCount() >= 2);
      if (action === 'stop') s.engine.stop();
      else if (action === 'restart') s.engine.restart();
      else if (action === 'undo') s.engine.undo();
      else if (action === 'load') s.engine.load(proj);
      else s.engine.dispose();
      assert.equal(s.pendingCount(), 0, `${action} 后应清掉所有投票与自动缩小计时器`);
    }
  });

  it('22. OverlayState.vote.gifts 与 chat 规则及隐私保护', () => {
    const project = makeProject(
      {start: 10, cards: [makeAsk('a', 'rise', 90)], wires: []},
      {
        vote: {...defVote(), danmaku: true},
        gift: {
          votes: true,
          aff: true,
          table: [
            {id: 'g1', name: '小红花', icon: 'https://example.com/1.png', price: 10, votes: 5, aff: 0},
            {id: 'g2', name: '小星星', icon: 'https://example.com/2.png', price: 20, votes: 10, aff: 0},
            {id: 'g0', name: '零票礼', icon: 'https://example.com/0.png', price: 1, votes: 0, aff: 2},
          ],
          other: {votes: 0, aff: 0},
          pick: ['g1', 'g2'],
        },
      },
    );
    const {engine, tick} = setup(project);
    engine.pop('a');
    tick(TIMING.ask);

    // 正常两个代表礼物 + 弹幕投票开启
    let ov = engine.snapshot().overlay.vote!;
    assert.deepEqual(ov.gifts, [
      {name: '小红花', icon: 'https://example.com/1.png'},
      {name: '小星星', icon: 'https://example.com/2.png'},
    ]);
    assert.equal(ov.chat, true);

    // 投完票和礼物后，画面里不含观众名和提醒
    engine.feed(chat('u1', '秘密观众名', '1'));
    engine.feed(gift('u2', '另一个观众', 'g1', '小红花', 1, 't1'));
    const ovJson = JSON.stringify(engine.snapshot().overlay);
    assert.equal(ovJson.includes('秘密观众名'), false);
    assert.equal(ovJson.includes('另一个观众'), false);
    assert.equal(ovJson.includes('主播提醒'), false);

    // 没选一边 / id 不在 table 里
    engine.update({...project, gift: {...project.gift, pick: ['', 'missing']}});
    assert.deepEqual(engine.snapshot().overlay.vote?.gifts, [null, null]);

    // 规则 votes 为 0 时该边为 null
    engine.update({...project, gift: {...project.gift, pick: ['g0', 'g2']}});
    assert.deepEqual(engine.snapshot().overlay.vote?.gifts, [
      null,
      {name: '小星星', icon: 'https://example.com/2.png'},
    ]);

    // gift.votes 关了时两边都是 null
    engine.update({...project, gift: {...project.gift, votes: false, pick: ['g1', 'g2']}});
    assert.deepEqual(engine.snapshot().overlay.vote?.gifts, [null, null]);

    // vote.danmaku 关了时 chat=false
    engine.update({...project, vote: {...project.vote, danmaku: false}});
    assert.equal(engine.snapshot().overlay.vote?.chat, false);
  });
});
