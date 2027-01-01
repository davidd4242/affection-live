import test from 'node:test';
import assert from 'node:assert/strict';
import type { Project } from '../src/shared/types.ts';
import { LIMITS, defGift, defLook, defProgress, defVote, newProject } from '../src/shared/defaults.ts';
import {
  exportFile,
  readFile,
  validateGift,
  validateLook,
  validateProgress,
  validateStory,
  validateTitle,
  validateVote,
} from '../src/core/file.ts';

const PNG_DATA = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

const makeRichProject = (): Project => {
  const p = newProject('proj123', '晚间互动剧情');
  p.vote = {
    danmaku: false,
    seconds: 45,
    once: false,
    grace: 5,
    tie: 20,
    floor: 10,
    mini: 'after',
    miniAfter: 12,
  };
  p.gift = {
    votes: true,
    aff: false,
    table: [
      { id: 'g1', name: '小花', icon: 'https://example.com/flower.png', price: 10, votes: 5, aff: 2 },
      { id: 'g2', name: '星星', icon: 'https://example.com/star.png', price: 20, votes: 10, aff: 4 },
    ],
    other: { aff: 0 },
    pick: [['g1'], ['g2']],
  };
  p.look = {
    name: '测试角色',
    avatar: PNG_DATA,
    c1: '#112233',
    c2: '#aabbcc',
    base: 80,
    fill: 'right',
    layout: 'column',
    skin: 'glass',
    barStyle: 'card',
    barColor: '#223344',
    bar: 'right',
    place: 'low',
    side: 'left',
    scale: 115,
    showQuestion: false,
    showEnd: false,
    speed: 'fast',
  };
  p.progress = {
    aff: 35,
    wait: ['b'],
    done: ['a'],
    asked2: ['b'],
    path: [{ card: 'a', option: 0 }],
    over: '',
  };
  return p;
};

test('exportFile 导出模板：格式、缩进、文件名、清空备注且不含设置与敏感信息', () => {
  const p = makeRichProject();
  // 模拟对象上不小心混入的多余字段，确认不会导出
  const leaky = Object.assign({}, p, { room: '123456', cookie: 'secret=1', login: true });
  const { name, text } = exportFile(leaky, 'template');

  assert.match(name, /^晚间互动剧情-模板-\d{4}-\d{2}-\d{2}\.json$/);
  // 缩进 1 格
  assert.ok(text.includes('\n "format": "affection-timeline"'));

  const parsed = JSON.parse(text);
  assert.equal(parsed.format, 'affection-timeline');
  assert.equal(parsed.version, 3);
  assert.equal(parsed.kind, 'template');
  assert.equal(parsed.title, '晚间互动剧情');
  assert.equal(parsed.vote, undefined);
  assert.equal(parsed.gift, undefined);
  assert.equal(parsed.look, undefined);
  assert.equal(parsed.progress, undefined);
  assert.equal(parsed.id, undefined);
  assert.equal(parsed.updated, undefined);
  assert.equal(parsed.room, undefined);
  assert.equal(parsed.cookie, undefined);
  assert.equal(parsed.login, undefined);

  // 卡片 note 全部清空，且不修改原工程
  for (const c of parsed.cards) {
    assert.equal(c.note, '');
  }
  const origB = p.story.cards.find((c) => c.id === 'b');
  assert.equal(origB?.note, '换第二套衣服');
});

test('exportFile 导出工程：包含全部配置与备注，文件名过滤非法字符', () => {
  const p = makeRichProject();
  p.title = 'a/b:c*d?e"f<g>h|i\\j';
  const { name, text } = exportFile(p, 'project');

  assert.match(name, /^abcdefghij-工程-\d{4}-\d{2}-\d{2}\.json$/);
  const parsed = JSON.parse(text);
  assert.equal(parsed.kind, 'project');
  assert.deepStrictEqual(parsed.vote, p.vote);
  assert.deepStrictEqual(parsed.gift, p.gift);
  assert.deepStrictEqual(parsed.look, p.look);
  assert.deepStrictEqual(parsed.progress, p.progress);
  const exportedB = parsed.cards.find((c: { id: string }) => c.id === 'b');
  assert.equal(exportedB.note, '换第二套衣服');

  // 标题全是非法字符或点号时兜底为“剧情”
  p.title = '  .../?*  ';
  const fallback = exportFile(p, 'template');
  assert.match(fallback.name, /^剧情-模板-\d{4}-\d{2}-\d{2}\.json$/);
});

test('readFile 错误提示符合任务书规定', () => {
  assert.throws(() => readFile('{broken json'), { message: '文件打不开，请重新发一次' });
  assert.throws(() => readFile(''), { message: '文件打不开，请重新发一次' });

  assert.throws(() => readFile('null'), { message: '这不是剧情文件，请换一个' });
  assert.throws(() => readFile('[]'), { message: '这不是剧情文件，请换一个' });
  assert.throws(() => readFile(JSON.stringify({ format: 'other', version: 3 })), {
    message: '这不是剧情文件，请换一个',
  });

  assert.throws(
    () => readFile(JSON.stringify({ format: 'affection-timeline', version: 4, kind: 'template', title: '新' })),
    { message: '这个文件是新版本做的，请先更新软件' },
  );
  assert.throws(
    () => readFile(JSON.stringify({ format: 'affection-timeline', version: 3.5, kind: 'template', title: '新' })),
    { message: '这个文件是新版本做的，请先更新软件' },
  );

  // 内容不完整或结构损坏
  const brokenCases = [
    { format: 'affection-timeline', version: 1, kind: 'template', title: '旧', start: 0, cards: [], wires: [] },
    { format: 'affection-timeline', version: 3, kind: 'unknown', title: '坏', start: 0, cards: [], wires: [] },
    { format: 'affection-timeline', version: 3, kind: 'template', title: 123, start: 0, cards: [], wires: [] },
    { format: 'affection-timeline', version: 3, kind: 'template', title: '缺卡', start: 0, wires: [] },
    { format: 'affection-timeline', version: 3, kind: 'template', title: '缺线', start: 0, cards: [] },
    {
      format: 'affection-timeline',
      version: 3,
      kind: 'template',
      title: '选项不全',
      start: 0,
      cards: [{ id: 'a', kind: 'ask', when: 'rise', value: 10, x: 0, y: 0, title: '问', note: '', options: [{ text: '只有一项', delta: 1 }], again: false, seconds: 0 }],
      wires: [],
    },
    {
      format: 'affection-timeline',
      version: 3,
      kind: 'template',
      title: 'ask 不能 now',
      start: 0,
      cards: [{ id: 'a', kind: 'ask', when: 'now', value: 10, x: 0, y: 0, title: '问', note: '', options: [{ text: '一', delta: 1 }, { text: '二', delta: -1 }], again: false, seconds: 0 }],
      wires: [],
    },
    {
      format: 'affection-timeline',
      version: 3,
      kind: 'project',
      title: 'vote 坏了',
      start: 0,
      cards: [],
      wires: [],
      vote: 'bad',
    },
  ];
  for (const raw of brokenCases) {
    assert.throws(() => readFile(JSON.stringify(raw)), { message: '文件不完整，请重新发一次' });
  }
});

test('readFile 数值夹紧、字符串截断、颜色/头像/图标校验、清理连线与重新编号', () => {
  const longEmojiTitle = '测'.repeat(59) + '😀😀';
  const raw = {
    format: 'affection-timeline',
    version: 3,
    kind: 'project',
    title: '  ' + '标'.repeat(80) + '  ',
    start: 150,
    cards: [
      {
        id: 'old-ask-1',
        kind: 'ask',
        when: 'rise',
        value: -20,
        x: 999999,
        y: -999999,
        title: longEmojiTitle,
        note: '备'.repeat(250),
        options: [
          { text: '选'.repeat(60), delta: 999 },
          { text: '二', delta: -999 },
        ],
        again: 1,
        seconds: 99999,
      },
      {
        id: 'old-end-1',
        kind: 'end',
        when: 'now',
        value: 50,
        x: 500,
        y: 200,
        title: '终点',
        note: '',
        options: [{ text: '多余', delta: 1 }],
        again: true,
        seconds: 30,
      },
    ],
    wires: [
      { id: 'x1', from: 'old-ask-1', option: 0, to: 'old-end-1' },
      // 重复线
      { id: 'x2', from: 'old-ask-1', option: 0, to: 'old-end-1' },
      // 自环
      { id: 'x3', from: 'old-ask-1', option: 1, to: 'old-ask-1' },
      // 指向不存在的卡片
      { id: 'x4', from: 'old-ask-1', option: 1, to: 'missing' },
      // 从结局出发的线
      { id: 'x5', from: 'old-end-1', option: 0, to: 'old-ask-1' },
    ],
    vote: { danmaku: true, seconds: 0, once: true, grace: -5, tie: 9999, floor: -10 },
    gift: {
      votes: true,
      aff: true,
      table: [
        { id: 'ok', name: '名'.repeat(30), icon: 'https://cdn.example.com/a.png', price: -5, votes: -2, aff: 500 },
        { id: 'badicon1', name: '二', icon: 'http://cdn.example.com/a.png', price: 1, votes: 1, aff: -500 },
        { id: 'badicon2', name: '三', icon: 'javascript:alert(1)', price: 1, votes: 1, aff: 0 },
        { id: 'ok', name: '重复', icon: 'https://cdn.example.com/b.png', price: 9, votes: 9, aff: 9 },
      ],
      other: { votes: 999999, aff: -200 },
    },
    look: {
      name: '角'.repeat(30),
      avatar: 'data:image/svg+xml;base64,PHN2Zz4=',
      c1: '#fff',
      c2: '#12ABef',
      base: 200,
      fill: 'invalid',
      layout: 'column',
      skin: 'glass',
      bar: 'nope',
      place: 'low',
      scale: 20,
      showQuestion: true,
      showEnd: false,
      speed: 'turbo',
    },
    progress: {
      aff: -50,
      wait: ['old-ask-1', 'old-ask-1', 'nonexistent'],
      done: ['old-ask-1'],
      asked2: ['old-ask-1', 'old-end-1'],
      path: [
        { card: 'old-ask-1', option: 0 },
        { card: 'old-end-1', option: 0 },
        { card: 'missing', option: 1 },
      ],
      over: 'old-end-1',
    },
  };

  const res = readFile(JSON.stringify(raw));
  assert.equal(res.title.length, LIMITS.title);
  assert.equal(res.kind, 'project');

  const { story, vote, gift, look, progress } = res.data;
  assert.equal(story.start, 100);
  assert.equal(story.cards.length, 2);
  // 卡片重新编号
  assert.equal(story.cards[0].id, 'c1');
  assert.equal(story.cards[1].id, 'c2');
  assert.equal(story.cards[0].value, 0);
  assert.equal(story.cards[0].x, 100000);
  assert.equal(story.cards[0].y, -100000);
  assert.ok(story.cards[0].title.length <= LIMITS.title);
  // 不把代理对截成半个字符
  assert.equal(story.cards[0].title, '测'.repeat(59));
  assert.equal(story.cards[0].note.length, LIMITS.note);
  assert.equal(story.cards[0].options[0].text.length, LIMITS.option);
  assert.equal(story.cards[0].options[0].delta, 100);
  assert.equal(story.cards[0].options[1].delta, -100);
  assert.equal(story.cards[0].again, true);
  assert.equal(story.cards[0].seconds, 3600);
  assert.deepStrictEqual(story.cards[1].options, []);
  assert.equal(story.cards[1].again, false);
  assert.equal(story.cards[1].seconds, 0);

  // 连线只剩一条有效线，并重新编号
  assert.deepStrictEqual(story.wires, [{ id: 'w1', from: 'c1', option: 0, to: 'c2' }]);

  // 投票设置夹紧
  assert.deepStrictEqual(vote, {
    danmaku: true,
    seconds: 1,
    once: true,
    grace: 0,
    tie: 600,
    floor: 0,
    mini: 'button',
    miniAfter: 3,
  });

  // 礼物规则清洗
  assert.equal(gift?.table.length, 3);
  assert.equal(gift?.table[0].name.length, LIMITS.name);
  assert.equal(gift?.table[0].icon, 'https://cdn.example.com/a.png');
  assert.equal(gift?.table[0].price, 0);
  assert.equal(gift?.table[0].votes, 0);
  assert.equal(gift?.table[0].aff, 100);
  assert.equal(gift?.table[1].icon, '');
  assert.equal(gift?.table[1].aff, -100);
  assert.equal(gift?.table[2].icon, '');
  assert.deepStrictEqual(gift?.other, { aff: -100 });

  // 外观清洗
  const def = defLook();
  assert.equal(look?.name.length, LIMITS.name);
  assert.equal(look?.avatar, ''); // svg 被拒绝
  assert.equal(look?.c1, def.c1); // #fff 被拒绝回退默认
  assert.equal(look?.c2, '#12ABef');
  assert.equal(look?.base, 100);
  assert.equal(look?.fill, def.fill);
  assert.equal(look?.layout, 'column');
  assert.equal(look?.skin, 'glass');
  assert.equal(look?.bar, def.bar);
  assert.equal(look?.place, 'low');
  assert.equal(look?.scale, 70);
  assert.equal(look?.showEnd, false);
  assert.equal(look?.speed, def.speed);

  // progress 编号跟着换，且过滤无效项
  assert.deepStrictEqual(progress, {
    aff: 0,
    wait: ['c1'],
    done: ['c1'],
    asked2: ['c1'],
    path: [{ card: 'c1', option: 0 }],
    over: 'c2',
  });
});

test('readFile 头像允许 png/jpeg/webp/gif 且超限拒绝', () => {
  const validTypes = [
    'data:image/png;base64,AAAA',
    'data:image/jpeg;base64,/9j/4AAQ',
    'data:image/webp;base64,UklGRg==',
    'data:image/gif;base64,R0lGODlh',
  ];
  for (const avatar of validTypes) {
    assert.equal(validateLook({ avatar }).avatar, avatar);
  }
  const invalidAvatars = [
    'data:image/svg+xml;base64,PHN2Zz4=',
    'data:image/png;base64,',
    'https://example.com/a.png',
    'data:image/png;base64,not valid!',
    'data:image/png;base64,' + 'A'.repeat(LIMITS.avatar),
  ];
  for (const avatar of invalidAvatars) {
    assert.equal(validateLook({ avatar }).avatar, '');
  }
});

test('readFile 导入旧版 v2：start 去掉且含入线的起手卡进 wait、look 与 progress 转换', () => {
  const v2 = {
    format: 'affection-timeline',
    version: 2,
    kind: 'project',
    title: '旧版测试剧情',
    cards: [
      {
        id: 'start-node',
        kind: 'start',
        value: 15,
        y: 100,
        options: [{ next: ['q-free', 'q-shared'] }],
      },
      {
        id: 'q-free',
        kind: 'question',
        trigger: 'rise',
        title: '第一问',
        note: '开场提醒',
        askAgain: true,
        value: 25,
        y: 120,
        options: [
          { text: '继续', delta: 10, next: ['q-shared'] },
          { text: '结束', delta: -10, next: ['end-bad'] },
        ],
      },
      {
        id: 'q-shared',
        kind: 'question',
        trigger: 'fall',
        title: '第二问',
        value: 40,
        y: 220,
        options: [
          { text: '好选', delta: 5, next: ['end-good'] },
          { text: '坏选', delta: -5, next: ['end-bad'] },
        ],
      },
      {
        id: 'end-good',
        kind: 'ending',
        trigger: 'rise',
        title: '好结局',
        value: 80,
        y: 80,
      },
      {
        id: 'end-bad',
        kind: 'ending',
        trigger: 'fall',
        title: '坏结局',
        value: 10,
        y: 300,
      },
    ],
    look: {
      name: '旧角色',
      avatar: PNG_DATA,
      color: '#ff00ff',
      showQuestion: false,
      lowOptions: true,
    },
    progress: {
      aff: 42,
      path: [
        ['q-free', 0],
        ['missing-id', 1],
      ],
      over: 'end-good',
    },
  };

  const res = readFile(JSON.stringify(v2));
  assert.equal(res.title, '旧版测试剧情');
  assert.equal(res.kind, 'project');

  const { story, look, progress } = res.data;
  assert.equal(story.start, 15);
  // start 卡片被去掉，剩 4 张
  assert.equal(story.cards.length, 4);
  assert.deepStrictEqual(
    story.cards.map((c) => [c.id, c.kind, c.when, c.title, c.again]),
    [
      ['c1', 'ask', 'rise', '第一问', true],
      ['c2', 'ask', 'fall', '第二问', false],
      ['c3', 'end', 'rise', '好结局', false],
      ['c4', 'end', 'fall', '坏结局', false],
    ],
  );
  assert.equal(story.cards[0].note, '开场提醒');

  // start 的 next 不变成线，只有 question 的 next 变成线
  assert.deepStrictEqual(story.wires, [
    { id: 'w1', from: 'c1', option: 0, to: 'c2' },
    { id: 'w2', from: 'c1', option: 1, to: 'c4' },
    { id: 'w3', from: 'c2', option: 0, to: 'c3' },
    { id: 'w4', from: 'c2', option: 1, to: 'c4' },
  ]);

  // look 转换且丢掉 color
  const def = defLook();
  assert.equal(look?.name, '旧角色');
  assert.equal(look?.avatar, PNG_DATA);
  assert.equal(look?.c1, def.c1);
  assert.equal(look?.c2, def.c2);
  assert.equal(look?.barStyle, def.barStyle);
  assert.equal(look?.barColor, def.barColor);
  assert.equal(look?.side, def.side);
  assert.equal(look?.showQuestion, false);
  assert.equal(look?.place, 'low');
  assert.deepStrictEqual(res.data.vote, defVote());
  assert.deepStrictEqual(res.data.gift, defGift());

  // q-free 无其他入线不进 wait；q-shared 既有 start 指向又有 c1->c2 入线，进 wait
  assert.deepStrictEqual(progress, {
    aff: 42,
    wait: ['c2'],
    done: ['c1'],
    asked2: [],
    path: [{ card: 'c1', option: 0 }],
    over: 'c3',
  });
});

test('导入、导出、再导入内容一致（工程、模板、v2 转换后）', () => {
  // 1. 工程往返
  const orig = makeRichProject();
  const exp1 = exportFile(orig, 'project');
  const imp1 = readFile(exp1.text);
  const p1: Project = {
    id: 'p1',
    title: imp1.title,
    updated: 1,
    story: imp1.data.story,
    vote: imp1.data.vote ?? defVote(),
    gift: imp1.data.gift ?? defGift(),
    look: imp1.data.look ?? defLook(),
    progress: imp1.data.progress ?? defProgress(imp1.data.story.start),
  };
  const exp2 = exportFile(p1, 'project');
  const imp2 = readFile(exp2.text);
  assert.deepStrictEqual(imp2, imp1);

  // 2. 模板往返
  const tpl1 = exportFile(orig, 'template');
  const impTpl1 = readFile(tpl1.text);
  const pTpl: Project = newProject('p2', impTpl1.title, impTpl1.data.story);
  const tpl2 = exportFile(pTpl, 'template');
  const impTpl2 = readFile(tpl2.text);
  assert.deepStrictEqual(impTpl2, impTpl1);
  assert.equal(impTpl2.data.vote, undefined);
  assert.equal(impTpl2.data.look, undefined);

  // 3. v2 导入 -> v3 导出 -> 再导入
  const v2 = {
    format: 'affection-timeline',
    version: 2,
    kind: 'project',
    title: '老工程',
    cards: [
      { id: 's', kind: 'start', value: 10, y: 0, options: [{ next: ['q1'] }] },
      {
        id: 'q1',
        kind: 'question',
        trigger: 'rise',
        title: '问一',
        value: 20,
        y: 50,
        options: [
          { text: '一', delta: 5, next: ['e1'] },
          { text: '二', delta: -5, next: [] },
        ],
      },
      { id: 'e1', kind: 'ending', trigger: 'rise', title: '结局', value: 50, y: 50 },
    ],
    look: { name: '角色', avatar: '', color: '#000000', showQuestion: true, lowOptions: false },
    progress: { aff: 20, path: [['q1', 0]], over: '' },
  };
  const v2Imp1 = readFile(JSON.stringify(v2));
  const v2Proj: Project = {
    id: 'p3',
    title: v2Imp1.title,
    updated: 1,
    story: v2Imp1.data.story,
    vote: v2Imp1.data.vote!,
    gift: v2Imp1.data.gift!,
    look: v2Imp1.data.look!,
    progress: v2Imp1.data.progress!,
  };
  const v2Exp = exportFile(v2Proj, 'project');
  const v2Imp2 = readFile(v2Exp.text);
  assert.deepStrictEqual(v2Imp2, v2Imp1);
});

test('导出给 project.patch 的校验函数保留原卡片与连线 id', () => {
  const p = makeRichProject();
  const dirtyStory = {
    ...p.story,
    start: -5,
    wires: [
      ...p.story.wires,
      // 重复、自环、不存在的目标应被去掉，合法原线保留原 id
      { id: 'dup', from: 'a', option: 0, to: 'b' },
      { id: 'self', from: 'a', option: 0, to: 'a' },
      { id: 'gone', from: 'a', option: 0, to: 'nope' },
    ],
  };

  const checked = validateStory(dirtyStory);
  assert.equal(checked.start, 0);
  assert.deepStrictEqual(
    checked.cards.map((c) => c.id),
    ['a', 'b', 'c', 'x', 'z'],
  );
  assert.deepStrictEqual(
    checked.wires.map((w) => w.id),
    ['w1', 'w2', 'w3', 'w4', 'w5', 'w6'],
  );

  assert.equal(validateTitle('标题'.repeat(50)).length, LIMITS.title);
  assert.equal(validateTitle('   '), '未命名');
  assert.throws(() => validateTitle(123));
  assert.equal(validateVote({ seconds: 10, grace: 0 }).seconds, 10);
  assert.equal(validateGift({ votes: false, aff: true, table: [], other: { votes: 3, aff: -2 } }).other.aff, -2);
  assert.equal(validateProgress({ aff: 200, wait: ['b', 'missing'], done: [], asked2: [], path: [], over: 'a' }, checked).over, '');
  assert.deepStrictEqual(validateProgress({ aff: 50, wait: ['b', 'missing'], done: [], asked2: [], path: [], over: 'x' }, checked).wait, ['b']);
});

test('readFile 超过大小上限拒绝，且卡片与礼物条目按 LIMITS 截断', () => {
  const huge = ' '.repeat(LIMITS.file + 10);
  assert.throws(() => readFile(huge), { message: '文件太大了，换小一点的试试' });

  const manyCards = Array.from({ length: LIMITS.cards + 20 }, (_, i) => ({
    id: `k${i}`,
    kind: 'end',
    when: 'now',
    value: 0,
    x: i,
    y: 0,
    title: `结局${i}`,
    note: '',
    options: [],
    again: false,
    seconds: 0,
  }));
  const manyGifts = Array.from({ length: LIMITS.gifts + 15 }, (_, i) => ({
    id: `g${i}`,
    name: `礼${i}`,
    icon: '',
    price: 1,
    votes: 1,
    aff: 0,
  }));
  const raw = {
    format: 'affection-timeline',
    version: 3,
    kind: 'project',
    title: '超限测试',
    start: 0,
    cards: manyCards,
    wires: [],
    gift: { votes: true, aff: true, table: manyGifts, other: { votes: 0, aff: 0 } },
  };
  const res = readFile(JSON.stringify(raw));
  assert.equal(res.data.story.cards.length, LIMITS.cards);
  assert.equal(res.data.gift?.table.length, LIMITS.gifts);
});

test('validateLook 校验 barStyle 与 barColor', () => {
  const def = defLook();

  // 合法值原样保留
  assert.equal(validateLook({ barStyle: 'top' }).barStyle, 'top');
  assert.equal(validateLook({ barStyle: 'card' }).barStyle, 'card');
  assert.equal(validateLook({ barColor: '#12abEF' }).barColor, '#12abEF');
  assert.equal(validateLook({ barColor: '#000000' }).barColor, '#000000');

  // barStyle 非法值与缺字段回到默认
  assert.equal(validateLook({}).barStyle, def.barStyle);
  assert.equal(validateLook({ barStyle: 'xxx' }).barStyle, def.barStyle);
  assert.equal(validateLook({ barStyle: 123 }).barStyle, def.barStyle);

  // barColor 非法值与缺字段回到默认
  assert.equal(validateLook({}).barColor, def.barColor);
  assert.equal(validateLook({ barColor: 'xxx' }).barColor, def.barColor);
  assert.equal(validateLook({ barColor: 123 }).barColor, def.barColor);
  assert.equal(validateLook({ barColor: 'red' }).barColor, def.barColor);
  assert.equal(validateLook({ barColor: '#fff' }).barColor, def.barColor);
  assert.equal(validateLook({ barColor: 'javascript:1' }).barColor, def.barColor);
});

test('exportFile 与 readFile 往返保留 barStyle 与 barColor，模板导出不含 look', () => {
  const p = makeRichProject();
  p.look.barStyle = 'card';
  p.look.barColor = '#3a7b9c';

  const exp = exportFile(p, 'project');
  const raw = JSON.parse(exp.text);
  assert.equal(raw.look.barStyle, 'card');
  assert.equal(raw.look.barColor, '#3a7b9c');

  const imp = readFile(exp.text);
  assert.equal(imp.data.look?.barStyle, 'card');
  assert.equal(imp.data.look?.barColor, '#3a7b9c');
  assert.deepStrictEqual(imp.data.look, p.look);

  const tpl = exportFile(p, 'template');
  assert.equal('look' in JSON.parse(tpl.text), false);
  assert.equal(readFile(tpl.text).data.look, undefined);
});

test('readFile 导入缺少 barStyle 与 barColor 的旧 v3 整个工程文件，补默认值且其他外观不变', () => {
  const p = makeRichProject();
  const exp = exportFile(p, 'project');
  const raw = JSON.parse(exp.text);
  const { barStyle: _s, barColor: _c, ...legacyLook } = raw.look;
  raw.look = legacyLook;

  const imp = readFile(JSON.stringify(raw));
  const def = defLook();
  assert.deepStrictEqual(imp.data.look, {
    ...legacyLook,
    barStyle: def.barStyle,
    barColor: def.barColor,
  });
});

test('validateVote 校验 mini 与 miniAfter，validateLook 校验 side，validateGift 校验 pick', () => {
  const dv = defVote();
  assert.equal(validateVote({ mini: 'start' }).mini, 'start');
  assert.equal(validateVote({ mini: 'after' }).mini, 'after');
  assert.equal(validateVote({ mini: 'button' }).mini, 'button');
  assert.equal(validateVote({}).mini, dv.mini);
  assert.equal(validateVote({ mini: 'auto' }).mini, dv.mini);
  assert.equal(validateVote({ mini: 1 }).mini, dv.mini);

  assert.equal(validateVote({ miniAfter: 1 }).miniAfter, 1);
  assert.equal(validateVote({ miniAfter: 600 }).miniAfter, 600);
  assert.equal(validateVote({ miniAfter: 5.6 }).miniAfter, 6);
  assert.equal(validateVote({ miniAfter: 0 }).miniAfter, 1);
  assert.equal(validateVote({ miniAfter: -10 }).miniAfter, 1);
  assert.equal(validateVote({ miniAfter: 999 }).miniAfter, 600);
  assert.equal(validateVote({}).miniAfter, dv.miniAfter);
  assert.equal(validateVote({ miniAfter: '5' }).miniAfter, dv.miniAfter);
  assert.equal(validateVote({ miniAfter: Number.NaN }).miniAfter, dv.miniAfter);

  const dl = defLook();
  assert.equal(validateLook({ side: 'left' }).side, 'left');
  assert.equal(validateLook({ side: 'right' }).side, 'right');
  assert.equal(validateLook({}).side, dl.side);
  assert.equal(validateLook({ side: 'center' }).side, dl.side);
  assert.equal(validateLook({ side: 1 }).side, dl.side);

  const table = [
    { id: 'g1', name: '花', icon: '', price: 10, votes: 5, aff: 0 },
    { id: 'g2', name: '星', icon: '', price: 20, votes: 10, aff: 0 },
  ];
  // 每边可以有多种，顺序保留
  table.push({ id: 'g3', name: '月', icon: '', price: 30, votes: 15, aff: 0 });
  const pickOf = (pick: unknown) => validateGift({ table, pick }).pick;
  assert.deepStrictEqual(pickOf([['g3', 'g1'], ['g2']]), [['g3', 'g1'], ['g2']]);
  // 旧版每边一个字符串，自动转过来；空的就是没有
  assert.deepStrictEqual(pickOf(['g1', 'g2']), [['g1'], ['g2']]);
  assert.deepStrictEqual(pickOf(['', 'g2']), [[], ['g2']]);
  // 已删掉的、重复的清掉；两边都有时算 1 号
  assert.deepStrictEqual(pickOf([['deleted', 'g1', 'g1'], ['g1', 'g2']]), [['g1'], ['g2']]);
  assert.deepStrictEqual(pickOf(['g1', 'g1']), [['g1'], []]);
  // 坏数据不报错，认得的部分留下
  for (const bad of [undefined, null, 'g1', {}, [], [1, {}], [[null, 2], [{}]]]) {
    assert.deepStrictEqual(pickOf(bad), [[], []]);
  }
  assert.deepStrictEqual(pickOf([1, 'g2']), [[], ['g2']]);
  // 旧版“其他礼物”的票数读到就忽略，礼物自己的票数和好感不变
  const old = validateGift({ votes: true, aff: true, table, other: { votes: 3, aff: 2 }, pick: ['g1', ''] });
  assert.deepStrictEqual(old.other, { aff: 2 });
  assert.deepStrictEqual(old.table.map((x) => x.votes), [5, 10, 15]);
});

test('exportFile 与 readFile 往返保留 mini/miniAfter/pick/side，旧 v3 缺这些字段时补默认且保留其他设置', () => {
  const p = makeRichProject();
  const exp = exportFile(p, 'project');
  const parsed = JSON.parse(exp.text);
  assert.equal(parsed.vote.mini, 'after');
  assert.equal(parsed.vote.miniAfter, 12);
  assert.deepStrictEqual(parsed.gift.pick, [['g1'], ['g2']]);
  assert.equal(parsed.look.side, 'left');

  const imp = readFile(exp.text);
  assert.deepStrictEqual(imp.data.vote, p.vote);
  assert.deepStrictEqual(imp.data.gift, p.gift);
  assert.deepStrictEqual(imp.data.look, p.look);

  // 模板导出不含设置
  const tpl = JSON.parse(exportFile(p, 'template').text);
  assert.equal('vote' in tpl, false);
  assert.equal('gift' in tpl, false);
  assert.equal('look' in tpl, false);

  // 旧 v3 缺少 mini / miniAfter / pick / side 时补默认，其他设置不变
  const legacy = JSON.parse(exp.text);
  const { mini: _m, miniAfter: _ma, ...legacyVote } = legacy.vote;
  const { pick: _pk, ...legacyGift } = legacy.gift;
  const { side: _sd, ...legacyLook } = legacy.look;
  legacy.vote = legacyVote;
  legacy.gift = legacyGift;
  legacy.look = legacyLook;

  const impLegacy = readFile(JSON.stringify(legacy));
  const dv = defVote();
  const dg = defGift();
  const dl = defLook();
  assert.deepStrictEqual(impLegacy.data.vote, { ...legacyVote, mini: dv.mini, miniAfter: dv.miniAfter });
  assert.deepStrictEqual(impLegacy.data.gift, { ...legacyGift, pick: dg.pick });
  assert.deepStrictEqual(impLegacy.data.look, { ...legacyLook, side: dl.side });
});

test('礼物好感与进度好感支持三位小数：校验归整、导出再导入保留小数、旧整数文件不变、票数等仍为整数', () => {
  const checkedGift = validateGift({
    votes: true,
    aff: true,
    table: [
      { id: 'g1', name: '微光', icon: '', price: 1, votes: 2.6, aff: 0.005 },
      { id: 'g2', name: '倒扣', icon: '', price: 2, votes: 1, aff: -0.25 },
      { id: 'g3', name: '截断', icon: '', price: 3, votes: 1, aff: 0.1236 },
      { id: 'g4', name: '超上限', icon: '', price: 4, votes: 1, aff: 150.999 },
      { id: 'g5', name: '超下限', icon: '', price: 5, votes: 1, aff: -150.5 },
    ],
    other: { votes: 1.4, aff: -0.0054 },
    pick: ['', ''],
  });
  assert.equal(checkedGift.table[0].votes, 3);
  assert.equal(checkedGift.table[0].aff, 0.005);
  assert.equal(checkedGift.table[1].aff, -0.25);
  assert.equal(checkedGift.table[2].aff, 0.124);
  assert.equal(checkedGift.table[3].aff, 100);
  assert.equal(checkedGift.table[4].aff, -100);
  assert.equal(checkedGift.other.aff, -0.005);

  // 进度好感保留三位并限制在 0..100
  const p = makeRichProject();
  assert.equal(validateProgress({ aff: 24.999, wait: [], done: [], asked2: [], path: [], over: '' }, p.story).aff, 24.999);
  assert.equal(validateProgress({ aff: 24.9996, wait: [], done: [], asked2: [], path: [], over: '' }, p.story).aff, 25);
  assert.equal(validateProgress({ aff: -1.5, wait: [], done: [], asked2: [], path: [], over: '' }, p.story).aff, 0);
  assert.equal(validateProgress({ aff: 100.5, wait: [], done: [], asked2: [], path: [], over: '' }, p.story).aff, 100);

  // 导出再导入保留三位小数
  p.gift.table[0].aff = 0.005;
  p.gift.table[1].aff = -0.25;
  p.gift.other.aff = 1.5;
  p.progress.aff = 24.999;
  const exp = exportFile(p, 'project');
  const imp = readFile(exp.text);
  assert.equal(imp.data.gift?.table[0].aff, 0.005);
  assert.equal(imp.data.gift?.table[1].aff, -0.25);
  assert.equal(imp.data.gift?.other.aff, 1.5);
  assert.equal(imp.data.progress?.aff, 24.999);

  // 旧整数工程文件导入结果完全不变
  const pInt = makeRichProject();
  pInt.gift.table[0].aff = 2;
  pInt.gift.other.aff = -1;
  pInt.progress.aff = 42;
  const impInt = readFile(exportFile(pInt, 'project').text);
  assert.equal(impInt.data.gift?.table[0].aff, 2);
  assert.equal(impInt.data.gift?.other.aff, -1);
  assert.equal(impInt.data.progress?.aff, 42);
});
