import {describe, it} from 'node:test';
import assert from 'node:assert/strict';
import type {Clock, EngineEvents} from '../src/core/api.ts';
import {createEngine} from '../src/core/engine.ts';
import {parseLiveEvents} from '../src/core/bili/event.ts';
import {createSim} from '../src/core/sim.ts';
import {lookupGiftRule} from '../src/core/tally.ts';
import {matchGiftRule} from '../src/shared/aff.ts';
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

const gift = (
  uid: string,
  name: string,
  giftId: string,
  giftName: string,
  count: number,
  tid = '',
  box = '',
  sim = false,
  boxName?: string,
) => ({
  kind: 'gift' as const,
  uid,
  name,
  tid,
  gift: giftId,
  giftName,
  count,
  box,
  ...(boxName ? {boxName} : {}),
  sim,
});

/** 攒好感用的剧情：a 手动弹，b 涨到 16 才弹 */
const laterProject = (): Project => makeProject(
  {start: 10, cards: [makeAsk('a', 'rise', 90), makeAsk('b', 'rise', 16)], wires: []},
  {
    vote: {...defVote(), seconds: 10, grace: 4, tie: 0},
    gift: {
      votes: true,
      aff: true,
      table: [
        {id: 'p1', name: '红花', icon: '', price: 1, votes: 5, aff: 3},
        {id: 'p2', name: '蓝星', icon: '', price: 1, votes: 5, aff: 3},
        {id: 'norm', name: '糖果', icon: '', price: 1, votes: 4, aff: 0.1},
        {id: 'neg', name: '倒扣', icon: '', price: 1, votes: 0, aff: -0.05},
      ],
      other: {aff: 0.125},
      pick: [['p1'], ['p2']],
    },
  },
);

describe('剧情和投票引擎', () => {
  it('1. 计票例子表逐行核对，以及全角、repeat、礼物票不跟着改投走、once 切换、danmaku 开关', () => {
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
          other: {aff: 0},
          pick: [['g10'], ['g100']],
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

    // 6. 丙没发过弹幕，送算 2 号的礼物 -> 马上 [21, 101]
    engine.feed(gift('u3', '丙', 'g100', '大花', 1));
    assert.deepEqual(engine.snapshot().run.vote?.votes, [21, 101]);
    assert.equal(engine.snapshot().run.vote?.people, 3);
    assert.equal(fxs.length, 3);
    assert.deepEqual(fxs[2].fx, {type: 'gift', side: 2, votes: 100, text: '大花 ×1'});

    // 7. 丙 再发 2 -> [21, 102]，人数不重复算
    engine.feed(chat('u3', '丙', '2'));
    assert.deepEqual(engine.snapshot().run.vote?.votes, [21, 102]);
    assert.equal(engine.snapshot().run.vote?.people, 3);

    // 8. 甲 改发 2 -> 只搬弹幕那 1 票，[20, 103]
    engine.feed(chat('u1', '甲', '2'));
    assert.deepEqual(engine.snapshot().run.vote?.votes, [20, 103]);
    assert.equal(engine.snapshot().run.vote?.people, 3);

    // 切换 once=false 在当前投票不生效，下一次投票生效
    engine.update({...project, vote: {...project.vote, once: false}});
    engine.feed(chat('u1', '甲', '2'));
    assert.deepEqual(engine.snapshot().run.vote?.votes, [20, 103]);

    // danmaku 关掉时弹幕不计票
    engine.update({...project, vote: {...project.vote, once: false, danmaku: false}});
    engine.feed(chat('u5', '戊', '1'));
    assert.deepEqual(engine.snapshot().run.vote?.votes, [20, 103]);

    // 重新开启弹幕并发起下一次投票，验证 once=false 时多次发言都计票
    engine.update({...project, vote: {...project.vote, once: false, danmaku: true}});
    engine.pop('a');
    tick(TIMING.ask);
    engine.feed(chat('u1', '甲', '1'));
    engine.feed(chat('u1', '甲', '1'));
    engine.feed(gift('u1', '甲', 'g10', '小花', 1));
    assert.deepEqual(engine.snapshot().run.vote?.votes, [12, 0]);
    // 改发 2：之前两条 1 保留，新发一条 2 加 1，礼物票不动
    engine.feed(chat('u1', '甲', '2'));
    assert.deepEqual(engine.snapshot().run.vote?.votes, [12, 1]);
    engine.feed(gift('u9', '游客', 'g100', '大花', 1));
    engine.finish();
    assert.equal(engine.snapshot().run.vote?.phase, 'result');
    assert.equal(engine.snapshot().run.vote?.winner, 2);
    assert.deepEqual(engine.snapshot().run.vote?.votes, [12, 101]);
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
      gift: {...defGift(), votes: true, table: [{id: 'g10', name: '花', icon: '', price: 10, votes: 10, aff: 0.5}]},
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

    // ask 阶段弹幕不计；没标哪边的礼物不算票，好感先攒着
    engine.feed(chat('u1', '甲', '1'));
    engine.feed(gift('u9', '路人', 'g10', '花', 1));
    assert.deepEqual(engine.snapshot().run.vote?.votes, [0, 0]);
    assert.equal(engine.snapshot().run.vote?.later, 0.5);

    // 1 秒后进入 vote，攒着的好感保留
    tick(TIMING.ask - 1);
    assert.equal(engine.snapshot().run.vote?.phase, 'ask');
    tick(1);
    v = engine.snapshot().run.vote!;
    assert.equal(v.phase, 'vote');
    assert.equal(v.running, true);
    assert.equal(v.left, 12000);
    assert.equal(v.later, 0.5);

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
    assert.equal(engine.snapshot().run.aff, 30.5);
    assert.deepEqual(fxs.filter(x => x.fx.type === 'aff').map(x => x.fx), [{type: 'aff', delta: 10.5}]);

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
          other: {aff: 1},
          pick: [['g1', 'box1'], []],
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

    // 盲盒查找：先找 gift，找不到再找 box，再找不到用 other；算票的礼物投票期间只加票
    engine.pop('a');
    tick(TIMING.ask);
    engine.feed(chat('u1', '甲', '1'));
    engine.feed(gift('u1', '甲', 'item-in-box', '开出物品', 2, 't2', 'box1'));
    assert.deepEqual(engine.snapshot().run.vote?.votes, [17, 0]); // 1 + 2*8
    assert.equal(engine.snapshot().run.aff, 18); // 投票期间不加好感

    // 找不到 gift 和 box -> 用 other：不算票，好感攒到投票后
    engine.feed(gift('u1', '甲', 'unknown', '未知礼物', 3, 't3', 'box-none'));
    assert.deepEqual(engine.snapshot().run.vote?.votes, [17, 0]);
    assert.equal(engine.snapshot().run.aff, 18);
    assert.equal(engine.snapshot().run.vote?.later, 3);
    assert.equal(engine.snapshot().log[0].later, 3);

    // 关闭 gift.votes：标了边的礼物也按只加好感处理，先攒着
    engine.update({...project, gift: {...project.gift, votes: false, aff: true}});
    engine.feed(gift('u1', '甲', 'g1', '直接礼物', 1, 't4'));
    assert.deepEqual(engine.snapshot().run.vote?.votes, [17, 0]);
    assert.equal(engine.snapshot().run.aff, 18);
    assert.equal(engine.snapshot().run.vote?.later, 5);

    // 关闭 gift.aff，只留 gift.votes
    engine.update({...project, gift: {...project.gift, votes: true, aff: false}});
    engine.feed(gift('u1', '甲', 'g1', '直接礼物', 1, 't5'));
    assert.deepEqual(engine.snapshot().run.vote?.votes, [22, 0]);
    assert.equal(engine.snapshot().run.aff, 18);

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
        other: {aff: 0},
        pick: [[], []],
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
        other: {aff: 0},
        pick: [[], []],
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

  it('20. 每边可以有多种算票的礼物：马上加边、不随弹幕搬家、人数去重、盲盒顺序、各阶段与开关', () => {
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
          other: {aff: 0},
          pick: [['p1', 'norm'], ['p2', 'zero']],
        },
      },
    );
    const {engine, tick, fxs} = setup(project);
    engine.start();

    // 没在投票：算票的礼物照常加好感，不加票
    engine.feed(gift('u0', '路人', 'p1', '红花', 1, 't0'));
    assert.equal(engine.snapshot().run.aff, 12);
    assert.equal(engine.snapshot().log[0].side, 0);
    assert.equal(engine.snapshot().log[0].votes, 0);
    assert.equal(fxs.filter(f => f.fx.type === 'gift').length, 0);

    // ask 阶段就开始算票
    engine.pop('a');
    engine.feed(gift('u0', '路人', 'p1', '红花', 1, 't-ask'));
    assert.deepEqual(engine.snapshot().run.vote?.votes, [10, 0]);
    assert.equal(engine.snapshot().run.aff, 12);
    tick(TIMING.ask);

    // 1 号的第二种礼物也马上加到 1 号，没发过弹幕也算
    engine.feed(gift('u1', '甲', 'norm', '糖果', 2, 't1'));
    assert.deepEqual(engine.snapshot().run.vote?.votes, [20, 0]);
    assert.equal(engine.snapshot().run.vote?.people, 2);
    assert.equal(engine.snapshot().log[0].side, 1);
    assert.equal(engine.snapshot().log[0].votes, 10);
    assert.equal(engine.snapshot().log[0].tag, '');
    assert.equal(engine.snapshot().log[0].later, undefined);
    assert.deepEqual(fxs.filter(f => f.fx.type === 'gift').at(-1)?.fx, {type: 'gift', side: 1, votes: 10, text: '糖果 ×2'});

    // 同一个人两边都送、发弹幕、改投：礼物票都不搬家，人数只算一次
    engine.feed(gift('u1', '甲', 'p2', '蓝星', 1, 't2'));
    engine.feed(chat('u1', '甲', '2'));
    assert.deepEqual(engine.snapshot().run.vote?.votes, [20, 21]);
    engine.feed(chat('u1', '甲', '1'));
    assert.deepEqual(engine.snapshot().run.vote?.votes, [21, 20]);
    assert.equal(engine.snapshot().run.vote?.people, 2);

    // 标了边但算 0 票的礼物按只加好感处理
    engine.feed(gift('u2', '乙', 'zero', '空气', 1, 't3'));
    assert.deepEqual(engine.snapshot().run.vote?.votes, [21, 20]);
    assert.equal(engine.snapshot().run.vote?.later, 1);

    // 盲盒：先找 gift 再找 box
    engine.feed(gift('u4', '丁', 'mystery-item', '盲盒开出', 1, 't7', 'p2'));
    assert.deepEqual(engine.snapshot().run.vote?.votes, [21, 40]);
    engine.feed(gift('u5', '戊', 'norm', '糖果', 1, 't8', 'p2'));
    assert.deepEqual(engine.snapshot().run.vote?.votes, [26, 40]);

    // 同一个 tid 只算一次
    engine.feed(gift('u5', '戊', 'norm', '糖果', 1, 't8', 'p2'));
    assert.deepEqual(engine.snapshot().run.vote?.votes, [26, 40]);

    // count 与 choose 阶段照常收
    tick(10_000);
    assert.equal(engine.snapshot().run.vote?.phase, 'count');
    engine.feed(gift('u6', '己', 'p1', '红花', 1, 't9'));
    assert.deepEqual(engine.snapshot().run.vote?.votes, [36, 40]);
    engine.feed(gift('u6', '己', 'norm', '糖果', 1, 't10'));
    for (const n of [1, 2, 3]) engine.feed(chat(`c${n}`, '观众', '2'));
    engine.feed(chat('c4', '观众', '1'));
    engine.feed(chat('c5', '观众', '1'));
    assert.deepEqual(engine.snapshot().run.vote?.votes, [43, 43]);
    tick(4000);
    assert.equal(engine.snapshot().run.vote?.phase, 'choose');
    engine.feed(gift('u8', '辛', 'p2', '蓝星', 1, 't11'));
    assert.deepEqual(engine.snapshot().run.vote?.votes, [43, 63]);

    // result 不再收票，按没投票处理：直接加好感
    engine.pick(2);
    engine.feed(gift('u9', '壬', 'p1', '红花', 1, 't12'));
    assert.deepEqual(engine.snapshot().run.vote?.votes, [43, 63]);
    assert.equal(engine.snapshot().run.aff, 14);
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
          other: {aff: 0},
          pick: [['g1'], ['g2']],
        },
      },
    );
    const {engine, tick} = setup(project);
    engine.pop('a');
    tick(TIMING.ask);

    // 每边一种礼物 + 弹幕投票开启
    let ov = engine.snapshot().overlay.vote!;
    assert.deepEqual(ov.gifts, [
      {list: [{name: '小红花', icon: 'https://example.com/1.png'}], more: 0},
      {list: [{name: '小星星', icon: 'https://example.com/2.png'}], more: 0},
    ]);
    assert.equal('later' in ov, false);
    assert.equal(ov.chat, true);

    // 投完票和礼物后，画面里不含观众名和提醒
    engine.feed(chat('u1', '秘密观众名', '1'));
    engine.feed(gift('u2', '另一个观众', 'g1', '小红花', 1, 't1'));
    const ovJson = JSON.stringify(engine.snapshot().overlay);
    assert.equal(ovJson.includes('秘密观众名'), false);
    assert.equal(ovJson.includes('另一个观众'), false);
    assert.equal(ovJson.includes('主播提醒'), false);

    const none = {list: [], more: 0};
    // 没选一边 / id 不在 table 里
    engine.update({...project, gift: {...project.gift, pick: [[], ['missing']]}});
    assert.deepEqual(engine.snapshot().overlay.vote?.gifts, [none, none]);

    // 算 0 票的礼物不列
    engine.update({...project, gift: {...project.gift, pick: [['g0'], ['g2']]}});
    assert.deepEqual(engine.snapshot().overlay.vote?.gifts, [
      none,
      {list: [{name: '小星星', icon: 'https://example.com/2.png'}], more: 0},
    ]);

    // 一边超过 4 种：列 4 种，其余只给数量，按标记的先后排
    const many = Array.from({length: 6}, (_, k) => ({id: `m${k}`, name: `礼物${k}`, icon: '', price: 1, votes: 1, aff: 0}));
    engine.update({...project, gift: {...project.gift, table: many, pick: [many.map(x => x.id).reverse(), []]}});
    const first = engine.snapshot().overlay.vote!.gifts[0];
    assert.deepEqual(first.list.map(x => x.name), ['礼物5', '礼物4', '礼物3', '礼物2']);
    assert.equal(first.more, 2);

    // gift.votes 关了时两边都不列
    engine.update({...project, gift: {...project.gift, votes: false, pick: [['g1'], ['g2']]}});
    assert.deepEqual(engine.snapshot().overlay.vote?.gifts, [none, none]);

    // vote.danmaku 关了时 chat=false
    engine.update({...project, vote: {...project.vote, danmaku: false}});
    assert.equal(engine.snapshot().overlay.vote?.chat, false);
  });

  it('23. 新旧礼物消息同一 tid 去重：先收 SEND_GIFT_V2 再收旧 SEND_GIFT 只算一次，同消息多礼物同 tid 全部保留', () => {
    const project = makeProject(
      {start: 10, cards: [makeAsk('a', 'rise', 90)], wires: []},
      {
        gift: {
          votes: true,
          aff: true,
          table: [
            {id: '34102', name: '人气票', icon: '', price: 1, votes: 5, aff: 2},
            {id: '31164', name: '粉丝团灯牌', icon: '', price: 1, votes: 8, aff: 3},
          ],
          other: {aff: 0},
          pick: [['34102'], ['31164']],
        },
      },
    );
    const {engine, tick} = setup(project);
    engine.start();
    engine.pop('a');
    tick(TIMING.ask);

    // 构造一个包含两个同 tid 礼物的 SEND_GIFT_V2 protobuf（手工编码）
    const encVarint = (v: bigint): Buffer => {
      const out: number[] = [];
      let n = v;
      do {
        let b = Number(n & 0x7fn);
        n >>= 7n;
        if (n > 0n) b |= 0x80;
        out.push(b);
      } while (n > 0n);
      return Buffer.from(out);
    };
    const fVar = (f: number, v: number | bigint) => Buffer.concat([encVarint(BigInt(f << 3)), encVarint(BigInt(v))]);
    const fBuf = (f: number, b: Buffer) => Buffer.concat([encVarint(BigInt((f << 3) | 2)), encVarint(BigInt(b.length)), b]);
    const fStr = (f: number, s: string) => fBuf(f, Buffer.from(s, 'utf8'));
    const mkItem = (id: number, name: string, num: number, tid: string) =>
      Buffer.concat([fVar(1, id), fStr(2, name), fVar(3, num), fStr(8, 'gold'), fStr(9, tid)]);

    const pb = Buffer.concat([
      fVar(1, 501),
      fStr(2, '观众甲'),
      fBuf(10, mkItem(34102, '人气票', 1, 'shared-tid')),
      fBuf(10, mkItem(31164, '粉丝团灯牌', 1, 'shared-tid')),
      fVar(11, 1),
    ]);

    const v2Events = parseLiveEvents({cmd: 'SEND_GIFT_V2', data: {pb: pb.toString('base64')}});
    const legacyEvents = parseLiveEvents({
      cmd: 'SEND_GIFT',
      data: {giftId: 34102, giftName: '人气票', num: 1, uid: 501, uname: '观众甲', tid: 'shared-tid'},
    });
    assert.equal(v2Events.length, 2);
    assert.equal(legacyEvents.length, 1);

    for (const ev of v2Events) engine.feed(ev);
    for (const ev of legacyEvents) engine.feed(ev);

    // 两个 V2 礼物都算入（1 号 +5，2 号 +8），旧消息的同 tid 被去重不重复加票
    assert.deepEqual(engine.snapshot().run.vote?.votes, [5, 8]);
    assert.equal(engine.snapshot().log.filter(l => l.kind === 'gift').length, 2);

    // 反过来：先收旧 SEND_GIFT，再收同 tid 单礼物 SEND_GIFT_V2 也只算一次
    const pb2 = Buffer.concat([
      fVar(1, 502),
      fStr(2, '观众乙'),
      fBuf(10, mkItem(34102, '人气票', 1, 'shared-tid-2')),
      fVar(11, 1),
    ]);
    for (const ev of parseLiveEvents({
      cmd: 'SEND_GIFT',
      data: {giftId: 34102, giftName: '人气票', num: 1, uid: 502, uname: '观众乙', tid: 'shared-tid-2'},
    })) {
      engine.feed(ev);
    }
    for (const ev of parseLiveEvents({cmd: 'SEND_GIFT_V2', data: {pb: pb2.toString('base64')}})) {
      engine.feed(ev);
    }
    assert.deepEqual(engine.snapshot().run.vote?.votes, [10, 8]);
  });

  it('24. 同名礼物匹配优先级、同名取表里第一条、同名不同编号跟着表里那条算票与未设置标 unset', () => {
    // 1. 直接测 lookupGiftRule 五级顺序：礼物编号 > 盲盒编号 > 礼物名（去首尾空格） > 盲盒名 > 其他礼物
    const rules = [
      {id: 'id-gift', name: '重名礼物', icon: '', price: 1, votes: 11, aff: 1},
      {id: 'id-dup', name: ' 重名礼物 ', icon: '', price: 1, votes: 22, aff: 2},
      {id: 'id-box', name: '心动盲盒', icon: '', price: 10, votes: 33, aff: 3},
      {id: 'id-box2', name: '星空盲盒', icon: '', price: 20, votes: 44, aff: 4},
    ];
    const table = new Map(rules.map(r => [r.id, r]));
    const other = {aff: 0.5};

    // 礼物编号最优先（即使盲盒编号、名字都能命中）
    assert.equal(lookupGiftRule(table, other, 'id-gift', 'id-box', '星空盲盒', '心动盲盒').id, 'id-gift');
    // 盲盒编号其次（高于礼物名）
    assert.equal(lookupGiftRule(table, other, 'other-id', 'id-box', '重名礼物', '星空盲盒').id, 'id-box');
    // 礼物名去首尾空格完全一致，同名多条取表里第一条
    assert.equal(lookupGiftRule(table, other, 'other-id', 'other-box', '  重名礼物  ', '星空盲盒').id, 'id-gift');
    // 礼物名未命中时按盲盒名去首尾空格匹配
    assert.equal(lookupGiftRule(table, other, 'other-id', 'other-box', '未登记开出物', ' 星空盲盒 ').id, 'id-box2');
    // 都不命中用 other
    assert.deepEqual(lookupGiftRule(table, other, 'x', 'y', '无', '无盒'), {id: '', votes: 0, aff: 0.5, icon: ''});

    // 2. 引擎中：34102“人气票”算 1 号，观众送了不同编号 33988 同名“人气票” -> 也给 1 号加票
    const project = makeProject(
      {start: 10, cards: [makeAsk('a', 'rise', 90)], wires: []},
      {
        gift: {
          votes: true,
          aff: true,
          table: [
            {id: '34102', name: '人气票', icon: '', price: 1, votes: 5, aff: 1},
            {id: '31164', name: '粉丝团灯牌', icon: '', price: 1, votes: 10, aff: 2},
          ],
          other: {aff: 0},
          pick: [['34102'], ['31164']],
        },
      },
    );
    const {engine, tick} = setup(project);
    engine.start();
    engine.pop('a');
    tick(TIMING.ask);

    // 观众甲没发弹幕，送 33988（同名“人气票”）-> 直接给 1 号加票且不随改投搬家
    engine.feed(gift('u1', '甲', '33988', ' 人气票 ', 2, 'alias-1'));
    assert.deepEqual(engine.snapshot().run.vote?.votes, [10, 0]);
    assert.equal(engine.snapshot().run.vote?.people, 1);
    assert.equal(engine.snapshot().log[0].side, 1);
    assert.equal(engine.snapshot().log[0].tag, '');

    engine.feed(chat('u1', '甲', '2'));
    assert.deepEqual(engine.snapshot().run.vote?.votes, [10, 1]);
    assert.equal(engine.snapshot().run.vote?.people, 1);

    // 盲盒名命中算 2 号的礼物
    engine.feed(gift('u2', '乙', '99991', '随机小物件', 1, 'alias-2', '99992', false, '粉丝团灯牌'));
    assert.deepEqual(engine.snapshot().run.vote?.votes, [10, 11]);
    assert.equal(engine.snapshot().run.vote?.people, 2);
    assert.equal(engine.snapshot().log[0].side, 2);

    // 没设置过的礼物（不在表里且 other 为 0/0）-> 日志 tag='unset'
    engine.feed(gift('u3', '丙', '88888', '路过礼物', 1, 'unset-1'));
    assert.equal(engine.snapshot().log[0].tag, 'unset');
    assert.equal(engine.snapshot().log[0].votes, 0);
    assert.equal(engine.snapshot().log[0].aff, 0);
  });

  it('25. 投票期间送只加好感的礼物：不加票、好感先攒着，结果生效后一次补加，只飘一次，再检查下一个问题', () => {
    const {engine, tick, fxs} = setup(laterProject());
    engine.start();
    engine.feed(gift('u0', '甲', 'norm', '糖果', 1, 'idle'));
    assert.equal(engine.snapshot().run.aff, 10.1);

    engine.pop('a');
    engine.feed(gift('u1', '甲', 'norm', '糖果', 1, 'k1')); // ask
    tick(TIMING.ask);
    engine.feed(gift('u2', '乙', 'norm', '糖果', 2, 'k2')); // vote
    engine.feed(gift('u2', '乙', 'norm', '糖果', 2, 'k2')); // 同一条不重复攒
    engine.feed(gift('u3', '丙', 'neg', '倒扣', 1, 'k3'));
    engine.feed(gift('u4', '丁', 'else', '路过礼物', 1, 'k4')); // 其他礼物
    engine.feed(gift('u5', '戊', 'p1', '红花', 1, 'k5')); // 算票的只加票，事后也不补好感
    let run = engine.snapshot().run;
    assert.deepEqual(run.vote?.votes, [5, 0]);
    assert.equal(run.aff, 10.1);
    assert.equal(run.vote?.later, 0.375); // 0.1×3 - 0.05 + 0.125，没有长尾数
    const kept = engine.snapshot().log.find(l => l.text === '糖果 ×2')!;
    assert.deepEqual([kept.later, kept.aff, kept.votes, kept.tag], [0.2, 0, 0, '']);

    tick(10_000); // count
    engine.feed(gift('u6', '己', 'norm', '糖果', 1, 'k6'));
    assert.equal(engine.snapshot().run.vote?.later, 0.475);
    tick(4000);
    assert.equal(engine.snapshot().run.vote?.phase, 'result');
    assert.equal(engine.snapshot().run.aff, 10.1);

    // 选项 +5 先生效，再补 0.475；画面只飘一次合计
    fxs.length = 0;
    tick(TIMING.resultAff);
    run = engine.snapshot().run;
    assert.equal(run.aff, 15.575);
    assert.equal(run.vote?.later, 0);
    assert.deepEqual(fxs.filter(f => f.fx.type === 'aff').map(f => f.fx), [{type: 'aff', delta: 5.475}]);
    const [add, end] = engine.snapshot().log;
    assert.ok(end.text.includes('投票结束') && end.affNow === 15.1);
    assert.deepEqual([add.kind, add.text, add.aff, add.affNow], ['sys', '补加投票时礼物的好感', 0.475, 15.575]);

    // 15.575 还没到 16，不弹下一个
    tick(TIMING.result + TIMING.gap);
    assert.equal(engine.snapshot().run.vote, null);

    // 退回一步：选项和补加的好感一起撤销
    engine.undo();
    assert.equal(engine.snapshot().run.aff, 10.1);
  });

  it('25b. 补加后才跨过触发值：选项没到、加上礼物到了，收起后只弹一次', () => {
    const {engine, tick} = setup(laterProject());
    engine.start();
    engine.pop('a');
    tick(TIMING.ask);
    engine.feed(gift('u1', '甲', 'norm', '糖果', 10, 'k1')); // 攒 1，10 + 5 + 1 = 16
    engine.pick(1);
    tick(TIMING.resultAff);
    assert.equal(engine.snapshot().run.aff, 16);
    assert.equal(engine.snapshot().run.vote?.card, 'a');
    tick(TIMING.result - TIMING.resultAff + TIMING.gap);
    assert.equal(engine.snapshot().run.vote?.card, 'b');
    engine.hide();
    tick(TIMING.gap * 3);
    assert.equal(engine.snapshot().run.vote, null);
  });

  it('25c. 攒着的好感：收起、停止、删卡、弹别的、退回一步都马上补上；重来清掉；换剧情前 settle 加进原剧情；到顶时不超过 100', () => {
    const begin = () => {
      const k = setup(laterProject());
      k.engine.start();
      k.engine.pop('a');
      k.tick(TIMING.ask);
      k.engine.feed(gift('u1', '甲', 'norm', '糖果', 3, 'k1'));
      assert.equal(k.engine.snapshot().run.vote?.later, 0.3);
      assert.equal(k.engine.snapshot().run.aff, 10);
      return k;
    };
    for (const [name, act] of [
      ['收起', k => k.engine.hide()],
      ['停止', k => k.engine.stop()],
      ['删掉正在投的卡片', k => { const p = laterProject(); k.engine.update({...p, story: {...p.story, cards: p.story.cards.slice(1)}}); }],
      ['弹别的问题', k => k.engine.pop('b')],
      ['退回一步', k => k.engine.undo()],
    ] as [string, (k: ReturnType<typeof begin>) => void][]) {
      const k = begin();
      act(k);
      assert.equal(k.engine.snapshot().run.aff, 10.3, name);
      assert.equal(k.progresses.at(-1)?.p.aff, 10.3, name + '要存档');
      assert.equal(k.engine.snapshot().run.vote?.later ?? 0, 0, name);
      assert.equal(k.engine.snapshot().log.filter(l => l.text.includes('补加')).length, 1, name);
      k.tick(20_000 + TIMING.ask);
      assert.equal(k.engine.snapshot().log.filter(l => l.text.includes('补加')).length, 1, name + '不重复加');
    }

    // 停止时就算补加后到了触发值，也不会弹新问题
    const stop = begin();
    stop.engine.feed(gift('u1', '甲', 'norm', '糖果', 100, 'k2'));
    stop.engine.stop();
    assert.equal(stop.engine.snapshot().run.aff, 20.3);
    assert.equal(stop.engine.snapshot().run.vote, null);

    // 弹别的问题之后退回一步，补加的好感还在
    const pop = begin();
    pop.engine.pop('b');
    pop.engine.undo();
    assert.equal(pop.engine.snapshot().run.aff, 10.3);

    // 重来：清掉，不补
    const again = begin();
    again.engine.restart();
    again.tick(5000);
    assert.equal(again.engine.snapshot().run.aff, 10);

    // 换剧情、关软件之前：settle 先存进原来的剧情，load 后不带过去
    const sw = begin();
    sw.engine.settle();
    assert.equal(sw.progresses.at(-1)?.p.aff, 10.3);
    sw.engine.load(laterProject());
    assert.equal(sw.engine.snapshot().run.aff, 10);
    sw.engine.settle();
    assert.equal(sw.engine.snapshot().run.aff, 10);

    // 到顶
    const top = begin();
    top.engine.affect({set: 99.9});
    top.engine.hide();
    assert.equal(top.engine.snapshot().run.aff, 100);
    assert.equal(top.engine.snapshot().log[0].aff, 0.1);
    assert.ok(top.engine.snapshot().log[0].text.includes('+0.3') && top.engine.snapshot().log[0].text.includes('最高'));
  });

  it('25d. 两个礼物开关与没开播：关加票时标了边的也攒好感，关加好感时不加也不攒', () => {
    const p = laterProject();
    const {engine, tick} = setup(p);
    engine.pop('a'); // 没按开始，手动弹出
    tick(TIMING.ask);
    engine.feed(gift('u1', '甲', 'p1', '红花', 1, 'k0'));
    engine.feed(gift('u1', '甲', 'norm', '糖果', 1, 'k1'));
    assert.deepEqual(engine.snapshot().run.vote?.votes, [5, 0]);
    assert.equal(engine.snapshot().run.vote?.later, 0);
    engine.start();

    engine.update({...p, gift: {...p.gift, votes: false}});
    engine.feed(gift('u1', '甲', 'p1', '红花', 1, 'k2'));
    assert.deepEqual(engine.snapshot().run.vote?.votes, [5, 0]);
    assert.equal(engine.snapshot().run.vote?.later, 3);

    engine.update({...p, gift: {...p.gift, aff: false}});
    engine.feed(gift('u1', '甲', 'norm', '糖果', 1, 'k3'));
    assert.equal(engine.snapshot().run.vote?.later, 3);
    assert.deepEqual([engine.snapshot().log[0].tag, engine.snapshot().log[0].why], ['off', 'aff_off']);
    engine.feed(gift('u1', '甲', 'p1', '红花', 1, 'k4'));
    assert.deepEqual(engine.snapshot().run.vote?.votes, [10, 0]);

    // 模拟观众送礼走同一套规则，不再先替人投 1 号
    engine.update(p);
    const sim = createSim({onEvent: ev => engine.feed(ev), getGifts: () => p.gift.table});
    sim.gift('p2', 1);
    assert.deepEqual(engine.snapshot().run.vote?.votes, [10, 5]);
    sim.dispose();
  });

  it('26. 日志详单：每种结果与原因、icon、counts 与 affNow、系统日志、clearLog 不影响票数、500 条上限', () => {
    assert.equal(LIMITS.log, 500);
    const project = makeProject(
      {
        start: 20,
        cards: [makeAsk('a', 'rise', 90, [{text: '去吃火锅', delta: 5}, {text: '回家睡觉', delta: -3}])],
        wires: [],
      },
      {
        vote: {...defVote(), seconds: 20, grace: 4, tie: 0},
        gift: {
          votes: true,
          aff: true,
          table: [
            {id: 'g-icon', name: '小花花', icon: 'https://example.com/flower.png', price: 1, votes: 5, aff: 3},
            {id: 'g-neg', name: '恶作剧', icon: '', price: 1, votes: 0, aff: -2},
            {id: 'g-vote', name: '纯票礼', icon: '', price: 1, votes: 4, aff: 0},
          ],
          other: {aff: 0},
          pick: [['g-icon'], ['g-vote']],
        },
      },
    );
    const {engine, tick} = setup(project);
    engine.start();

    // 1. 没在投票时：纯票礼 -> tag='off', why='no_vote', 无 counts
    engine.feed(gift('u1', '甲', 'g-vote', '纯票礼', 1, 'no-vote-1'));
    let top = engine.snapshot().log[0];
    assert.equal(top.tag, 'off');
    assert.equal(top.why, 'no_vote');
    assert.equal(top.counts, undefined);
    assert.equal(top.affNow, 20);
    assert.equal(top.icon, undefined);

    // 2. 没在投票时：带图标礼物加好感 -> aff=+3, affNow=23, 带 icon, 无 counts
    engine.feed(gift('u1', '甲', 'g-icon', '小花花', 1, 'aff-plus-1'));
    top = engine.snapshot().log[0];
    assert.equal(top.aff, 3);
    assert.equal(top.affNow, 23);
    assert.equal(top.icon, 'https://example.com/flower.png');
    assert.equal(top.counts, undefined);
    assert.equal(top.tag, '');
    assert.equal(top.why, undefined);

    // 3. 没在投票时：负好感礼物 -> aff=-2, affNow=21
    engine.feed(gift('u1', '甲', 'g-neg', '恶作剧', 1, 'aff-neg-1'));
    top = engine.snapshot().log[0];
    assert.equal(top.aff, -2);
    assert.equal(top.affNow, 21);

    // 4. 关掉礼物加好感：有好感的礼物 -> tag='off', why='aff_off'
    engine.update({...project, gift: {...project.gift, aff: false}});
    engine.feed(gift('u1', '甲', 'g-icon', '小花花', 1, 'aff-off-1'));
    top = engine.snapshot().log[0];
    assert.equal(top.tag, 'off');
    assert.equal(top.why, 'aff_off');
    assert.equal(top.affNow, 21);
    engine.update({...project, gift: {...project.gift, aff: true}});

    // 5. 手动改好感 -> sys 日志，含变化前后与 affNow
    engine.affect({set: 30});
    top = engine.snapshot().log[0];
    assert.equal(top.kind, 'sys');
    assert.ok(top.text.includes('手动改好感') && top.text.includes('21') && top.text.includes('30'));
    assert.equal(top.aff, 9);
    assert.equal(top.affNow, 30);

    // 6. 退回一步 -> sys 日志
    engine.undo();
    top = engine.snapshot().log[0];
    assert.equal(top.kind, 'sys');
    assert.ok(top.text.includes('退回一步'));
    assert.equal(top.aff, -9);
    assert.equal(top.affNow, 21);

    // 7. 弹出问题 -> sys 日志（带标题、counts=[0,0]）
    engine.pop('a');
    top = engine.snapshot().log[0];
    assert.equal(top.kind, 'sys');
    assert.ok(top.text.includes('弹出问题') && top.text.includes('a'));
    assert.deepEqual(top.counts, [0, 0]);
    assert.equal(top.affNow, 21);
    tick(TIMING.ask);

    // 8. 弹幕 1 号、重复弹幕、弹幕 2 号 -> counts 与 tag 准确且重复不写 why
    engine.feed(chat('u1', '甲', '1'));
    top = engine.snapshot().log[0];
    assert.equal(top.side, 1);
    assert.equal(top.votes, 1);
    assert.deepEqual(top.counts, [1, 0]);
    assert.equal(top.affNow, 21);

    engine.feed(chat('u1', '甲', '1'));
    top = engine.snapshot().log[0];
    assert.equal(top.tag, 'repeat');
    assert.equal(top.why, undefined);
    assert.deepEqual(top.counts, [1, 0]);

    engine.feed(chat('u2', '乙', '2'));
    top = engine.snapshot().log[0];
    assert.equal(top.side, 2);
    assert.deepEqual(top.counts, [1, 1]);

    // 9. 只加好感的礼物 -> later 有值、不加票、counts 不变
    engine.feed(gift('u3', '丙', 'g-neg', '恶作剧', 1, 'later-1'));
    top = engine.snapshot().log[0];
    assert.equal(top.tag, '');
    assert.equal(top.why, undefined);
    assert.equal(top.later, -2);
    assert.equal(top.votes, 0);
    assert.deepEqual(top.counts, [1, 1]);

    // 10. 算 1 号的礼物 -> side=1, votes=5, icon 有值, counts=[6, 1]
    engine.feed(gift('u4', '丁', 'g-icon', '小花花', 1, 'pick-1'));
    top = engine.snapshot().log[0];
    assert.equal(top.side, 1);
    assert.equal(top.votes, 5);
    assert.equal(top.icon, 'https://example.com/flower.png');
    assert.deepEqual(top.counts, [6, 1]);

    // 11. 未设置礼物 -> tag='unset', why=undefined, 带 giftId 与 giftName
    engine.feed(gift('u5', '戊', '99999', '神秘棒棒糖', 2, 'unset-1'));
    top = engine.snapshot().log[0];
    assert.equal(top.tag, 'unset');
    assert.equal(top.why, undefined);
    assert.equal(top.giftId, '99999');
    assert.equal(top.giftName, '神秘棒棒糖');
    assert.deepEqual(top.counts, [6, 1]);

    // 12. 关掉礼物加票 -> tag='off', why='votes_off'
    engine.update({...project, gift: {...project.gift, votes: false}});
    engine.feed(gift('u6', '己', 'g-vote', '纯票礼', 1, 'votes-off-1'));
    top = engine.snapshot().log[0];
    assert.equal(top.tag, 'off');
    assert.equal(top.why, 'votes_off');
    assert.deepEqual(top.counts, [6, 1]);
    engine.update({...project, gift: {...project.gift, votes: true}});

    // 13. clearLog 只清日志，不影响当前票数与好感
    engine.clearLog();
    assert.equal(engine.snapshot().log.length, 0);
    assert.deepEqual(engine.snapshot().run.vote?.votes, [6, 1]);
    assert.equal(engine.snapshot().run.aff, 21);

    // 14. 结束投票出结果 -> sys 日志包含赢家、几比几、好感变化和更新后的 affNow
    engine.finish();
    tick(TIMING.resultAff);
    assert.equal(engine.snapshot().run.aff, 24); // 21 + 5 - 攒着的 2
    top = engine.snapshot().log[1];
    assert.equal(top.kind, 'sys');
    assert.ok(top.text.includes('投票结束') && top.text.includes('1 号') && top.text.includes('6 : 1') && top.text.includes('+5'));
    assert.equal(top.aff, 5);
    assert.deepEqual(top.counts, [6, 1]);
    assert.equal(top.affNow, 26);

    // 15. 上限 500 条：连续写入 600 条后只留最新 500 条
    tick(TIMING.result - TIMING.resultAff + TIMING.gap);
    engine.pop('a');
    tick(TIMING.ask);
    for (let i = 1; i <= 600; i += 1) {
      engine.feed(chat(`cap-${i}`, `观众${i}`, i % 2 === 0 ? '2' : '1'));
    }
    const capped = engine.snapshot().log;
    assert.equal(capped.length, 500);
    assert.equal(capped[0].who, '观众600');
    assert.equal(capped[499].who, '观众101');
  });

  it('27. 礼物好感支持三位小数：一万次 0.001、0.1+0.2、数量×小数、负数、上下限、24.999/25 触发、投票期间不加、退回恢复准确值', () => {
    // A. 连续加一万次 0.001 必须正好是 10（无浮点漂移）
    const p1 = makeProject(
      {start: 0, cards: [], wires: []},
      {
        gift: {
          votes: true,
          aff: true,
          table: [{id: 'tiny', name: '微尘', icon: '', price: 1, votes: 1, aff: 0.001}],
          other: {aff: 0},
          pick: [[], []],
        },
      },
    );
    const s1 = setup(p1);
    s1.engine.start();
    for (let i = 0; i < 10_000; i += 1) {
      s1.engine.feed(gift(`u-${i}`, '观众', 'tiny', '微尘', 1, ''));
    }
    assert.equal(s1.engine.snapshot().run.aff, 10);

    // B. 0.1 + 0.2 = 0.3、数量×小数、负数、上下限（0 到 100）
    const p2 = makeProject(
      {start: 0, cards: [], wires: []},
      {
        gift: {
          votes: true,
          aff: true,
          table: [
            {id: 'g01', name: '零点一', icon: '', price: 1, votes: 1, aff: 0.1},
            {id: 'g02', name: '零点二', icon: '', price: 2, votes: 1, aff: 0.2},
            {id: 'g005', name: '小星星', icon: '', price: 1, votes: 1, aff: 0.005},
            {id: 'gneg', name: '捣蛋', icon: '', price: 1, votes: 0, aff: -0.25},
          ],
          other: {aff: 0.125},
          pick: [[], []],
        },
      },
    );
    const s2 = setup(p2);
    s2.engine.start();
    s2.engine.feed(gift('u1', '甲', 'g01', '零点一', 1, 't1'));
    s2.engine.feed(gift('u1', '甲', 'g02', '零点二', 1, 't2'));
    assert.equal(s2.engine.snapshot().run.aff, 0.3);

    // 一次送多个：3 × 0.005 = 0.015，累计 0.315
    s2.engine.feed(gift('u2', '乙', 'g005', '小星星', 3, 't3'));
    assert.equal(s2.engine.snapshot().run.aff, 0.315);
    assert.equal(s2.engine.snapshot().log[0].aff, 0.015);
    assert.equal(s2.engine.snapshot().log[0].affNow, 0.315);

    // 其他礼物好感小数：2 × 0.125 = 0.25 -> 0.565
    s2.engine.feed(gift('u2', '乙', 'unknown', '路过礼物', 2, 't4'));
    assert.equal(s2.engine.snapshot().run.aff, 0.565);

    // 负数礼物：-0.25 -> 0.315；再送 3 个 (-0.75) 夹到下限 0
    s2.engine.feed(gift('u3', '丙', 'gneg', '捣蛋', 1, 't5'));
    assert.equal(s2.engine.snapshot().run.aff, 0.315);
    assert.equal(s2.engine.snapshot().log[0].aff, -0.25);
    s2.engine.feed(gift('u3', '丙', 'gneg', '捣蛋', 3, 't6'));
    assert.equal(s2.engine.snapshot().run.aff, 0);
    assert.equal(s2.fxs.at(-1)?.fx.type, 'aff');
    assert.equal((s2.fxs.at(-1)?.fx as {type: 'aff'; delta: number}).delta, -0.315);

    // 上限 100：从 99.995 加 0.01 -> 100，fx.delta 精确为 0.005
    s2.engine.affect({set: 99.995});
    assert.equal(s2.engine.snapshot().run.aff, 99.995);
    s2.engine.feed(gift('u4', '丁', 'g005', '小星星', 2, 't7'));
    assert.equal(s2.engine.snapshot().run.aff, 100);
    assert.equal((s2.fxs.at(-1)?.fx as {type: 'aff'; delta: number}).delta, 0.005);

    // C. 触发判断：24.999 不能触发“涨到 25”，25 才触发且只弹一次；还差不出现长尾数；跌到同理
    const story: Story = {
      start: 24,
      cards: [
        makeAsk('rise25', 'rise', 25),
        makeAsk('fall20', 'fall', 20),
      ],
      wires: [],
    };
    const p3 = makeProject(story, {
      gift: {
        votes: true,
        aff: true,
        table: [
          {id: 'g001', name: '一丝', icon: '', price: 1, votes: 2, aff: 0.001},
          {id: 'gm001', name: '微扣', icon: '', price: 1, votes: 0, aff: -0.001},
        ],
        other: {aff: 0},
        pick: [[], []],
      },
    });
    const s3 = setup(p3);
    s3.engine.start();

    // 累加到 24.999：不触发 rise25，且 next.need 精确为 0.001
    s3.engine.affect({set: 24.998});
    s3.engine.feed(gift('u1', '甲', 'g001', '一丝', 1, 'tr1'));
    assert.equal(s3.engine.snapshot().run.aff, 24.999);
    assert.equal(s3.engine.snapshot().run.vote, null);
    const riseNext = s3.engine.snapshot().run.next.find(n => n.card === 'rise25')!;
    assert.equal(riseNext.need, 0.001);

    // 再加 0.001 跨到 25 -> 弹出 rise25
    s3.engine.feed(gift('u1', '甲', 'g001', '一丝', 1, 'tr2'));
    assert.equal(s3.engine.snapshot().run.aff, 25);
    assert.equal(s3.engine.snapshot().run.vote?.card, 'rise25');

    // 投票期间送的小数礼物不算票、先不加好感
    s3.engine.feed(gift('u1', '甲', 'g001', '一丝', 5, 'tr-ask'));
    assert.equal(s3.engine.snapshot().run.aff, 25);
    s3.tick(TIMING.ask);
    s3.engine.feed(chat('u1', '甲', '1'));
    s3.engine.feed(gift('u1', '甲', 'g001', '一丝', 3, 'tr-vote'));
    assert.equal(s3.engine.snapshot().run.aff, 25);
    assert.deepEqual(s3.engine.snapshot().run.vote?.votes, [1, 0]);
    assert.equal(s3.engine.snapshot().run.vote?.later, 0.008);

    // 完成 rise25（1 号 +5，补加 0.008 -> 30.008）后继续加小数，不会再次弹出 rise25
    s3.engine.finish();
    s3.tick(TIMING.result + TIMING.gap);
    assert.equal(s3.engine.snapshot().run.aff, 30.008);
    s3.engine.feed(gift('u2', '乙', 'g001', '一丝', 1, 'tr-after'));
    assert.equal(s3.engine.snapshot().run.aff, 30.009);
    assert.equal(s3.engine.snapshot().run.vote, null);

    // 跌到 20.001 不触发 fall20，再减 0.001 到 20 才触发
    s3.tick(1000);
    s3.engine.affect({set: 20.002});
    s3.engine.feed(gift('u3', '丙', 'gm001', '微扣', 1, 'tf1'));
    assert.equal(s3.engine.snapshot().run.aff, 20.001);
    assert.equal(s3.engine.snapshot().run.vote, null);
    const fallNext = s3.engine.snapshot().run.next.find(n => n.card === 'fall20')!;
    assert.equal(fallNext.need, 0.001);

    s3.engine.feed(gift('u3', '丙', 'gm001', '微扣', 1, 'tf2'));
    assert.equal(s3.engine.snapshot().run.aff, 20);
    assert.equal(s3.engine.snapshot().run.vote?.card, 'fall20');

    // D. 退回一步恢复准确小数
    s3.engine.hide();
    s3.tick(1000);
    s3.engine.affect({set: 12.345});
    s3.tick(1000);
    s3.engine.affect({set: 45.678});
    assert.equal(s3.engine.snapshot().run.aff, 45.678);
    s3.engine.undo();
    assert.equal(s3.engine.snapshot().run.aff, 12.345);
    assert.equal(s3.engine.snapshot().log[0].aff, -33.333);
    assert.equal(s3.engine.snapshot().log[0].affNow, 12.345);
  });

  it('28. matchGiftRule 同名同价判断：编号相同或去空格同名同价算已添加，同价不同名/同名不同价不算', () => {
    const table = [
      {id: '34102', name: '人气票', icon: '', price: 1, votes: 1, aff: 0.005},
      {id: '31164', name: ' 粉丝团灯牌 ', icon: '', price: 1, votes: 1, aff: 0.01},
    ];
    // 编号相同命中
    assert.equal(matchGiftRule(table, {id: '34102', name: '别的名字', price: 99})?.id, '34102');
    // 编号不同但名字（去首尾空格）和价格相同命中
    assert.equal(matchGiftRule(table, {id: '33988', name: ' 人气票 ', price: 1})?.id, '34102');
    assert.equal(matchGiftRule(table, {id: '34001', name: '粉丝团灯牌', price: 1})?.id, '31164');
    // 同名但价格不同不命中
    assert.equal(matchGiftRule(table, {id: '99999', name: '人气票', price: 10}), undefined);
    // 表里那条不知道价格（从日志加进来的，价格是 0）时只看名字
    const fromLog = [{id: '1', name: '饭团', icon: '', price: 0, votes: 1, aff: 0.1}];
    assert.equal(matchGiftRule(fromLog, {id: '2', name: '饭团', price: 10})?.id, '1');
    // 同价但名字不同不命中
    assert.equal(matchGiftRule(table, {id: '88888', name: '小花花', price: 1}), undefined);
  });
});
