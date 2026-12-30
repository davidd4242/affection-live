import {useEffect, useLayoutEffect, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import {
  ArrowLeft,
  ArrowRight,
  CircleCheck,
  Heart,
  Lightbulb,
  MessageSquare,
  Pointer,
  SkipForward,
  Star,
  X,
  type LucideIcon,
} from 'lucide-react';
import type {Card, Story, Wire} from '../../shared/types.ts';
import {Btn, I, Ico, toast} from './kit';
import {act, call, discard, edit, flush, get, useWorld, type World} from './net';

export type GuidePage = 'live' | 'line' | 'look' | 'link' | 'set';
export type GuideMode = 'welcome' | 'run';

type Box = {x: number; y: number; w: number; h: number};
type Pt = {x: number; y: number};
type Finger =
  | {kind: 'tap'; x: number; y: number; center?: boolean}
  | {kind: 'drag'; from: Pt; to: Pt};

type Ctx = {
  createdCardId: string;
  renameCardId: string;
  wireFromId: string;
  wireToId: string;
  createdWireId: string;
  cutWireId: string;
  baseCardIds: Set<string>;
  baseTitle: string;
  baseWireIds: Set<string>;
  baseWireCount: number;
  baseBarColor: string;
  baseVotes: number;
  subSmallOn: boolean;
  basePathLen: number;
  baseAff: number;
  copied: boolean;
  baseMini: string;
  basePick0: string;
};

type Step = {
  id: string;
  part: string;
  page: GuidePage;
  kind: 'see' | 'do';
  title: string;
  text: string;
  hint?: string;
  key?: boolean;
  targets: (ctx: Ctx) => Element[];
  finger?: (ctx: Ctx, box: Box) => Finger | null;
  enter?: (ctx: Ctx, w: World) => Promise<void> | void;
  check?: (ctx: Ctx, w: World) => boolean;
  skip?: (ctx: Ctx, w: World) => Promise<void> | void;
};

const HOW: [LucideIcon, string, string][] = [
  [MessageSquare, '观众投票', '发弹幕 1 或 2，也可以送礼物'],
  [Star, '票多的生效', '时间一到，画面显示选中的选项'],
  [Heart, '好感涨跌', '好感到了，就弹出下一个问题'],
];

const PAD = 8;
const GAP = 14;
const STUCK_MS = 15_000;
const AUTO_NEXT_MS = 600;
const RENAME_IDLE_MS = 1200;

export const openGuide = () => dispatchEvent(new Event('guide'));

const tlGuide = (detail: {sel?: string[]; fit?: boolean}) =>
  dispatchEvent(new CustomEvent('tl-guide', {detail}));

const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));

const qAll = (sel: string): Element[] =>
  [...document.querySelectorAll(sel)].filter(el => {
    const r = el.getBoundingClientRect();
    return r.width > 0 || r.height > 0;
  });

const qOne = (sel: string): Element | null => qAll(sel)[0] ?? null;

const sameBox = (a: Box | null, b: Box | null) =>
  a === b ||
  (!!a && !!b && (['x', 'y', 'w', 'h'] as const).every(k => Math.abs(a[k] - b[k]) < 0.5));

const sameFinger = (a: Finger | null, b: Finger | null) => {
  if (a === b) return true;
  if (!a || !b || a.kind !== b.kind) return false;
  if (a.kind === 'tap' && b.kind === 'tap') {
    return Math.abs(a.x - b.x) < 1 && Math.abs(a.y - b.y) < 1 && Boolean(a.center) === Boolean(b.center);
  }
  if (a.kind === 'drag' && b.kind === 'drag') {
    return (
      Math.abs(a.from.x - b.from.x) < 1 &&
      Math.abs(a.from.y - b.from.y) < 1 &&
      Math.abs(a.to.x - b.to.x) < 1 &&
      Math.abs(a.to.y - b.to.y) < 1
    );
  }
  return false;
};

const unionBox = (els: Element[], pad: number, whole = false): Box => {
  const valid = els.filter(e => {
    const r = e.getBoundingClientRect();
    return r.width > 0 || r.height > 0;
  });
  const list = valid.length ? valid : [document.querySelector('.app main') ?? document.body];
  const p = !valid.length || whole ? -PAD : pad;
  const rects = list.map(e => e.getBoundingClientRect());
  const l = Math.max(4, Math.min(...rects.map(r => r.left)) - p);
  const t = Math.max(4, Math.min(...rects.map(r => r.top)) - p);
  const r = Math.min(innerWidth - 4, Math.max(...rects.map(b => b.right)) + p);
  const b = Math.min(innerHeight - 4, Math.max(...rects.map(x => x.bottom)) + p);
  return {x: l, y: t, w: Math.max(24, r - l), h: Math.max(24, b - t)};
};

/** 优先把说明卡放在不遮住目标且不跑出屏幕的位置；实在放不下时选重叠面积最小的屏幕内位置 */
function beside(b: Box, w: number, h: number): Pt {
  const M = 12;
  const W = innerWidth;
  const H = innerHeight;
  const clampX = (x: number) => Math.max(M, Math.min(W - w - M, x));
  const clampY = (y: number) => Math.max(M, Math.min(H - h - M, y));
  const cx = clampX(b.x + b.w / 2 - w / 2);
  const cy = clampY(b.y + b.h / 2 - h / 2);

  if (b.x + b.w + GAP + w <= W - M) return {x: b.x + b.w + GAP, y: cy};
  if (b.x - GAP - w >= M) return {x: b.x - GAP - w, y: cy};
  if (b.y + b.h + GAP + h <= H - M) return {x: cx, y: b.y + b.h + GAP};
  if (b.y - GAP - h >= M) return {x: cx, y: b.y - GAP - h};

  const cands: Pt[] = [
    {x: clampX(W - w - M), y: clampY(H - h - M)},
    {x: clampX(M), y: clampY(H - h - M)},
    {x: clampX(W - w - M), y: clampY(M)},
    {x: clampX(M), y: clampY(M)},
  ];
  const overlap = (p: Pt) => {
    const ox = Math.max(0, Math.min(p.x + w, b.x + b.w) - Math.max(p.x, b.x));
    const oy = Math.max(0, Math.min(p.y + h, b.y + b.h) - Math.max(p.y, b.y));
    return ox * oy;
  };
  cands.sort((a, z) => overlap(a) - overlap(z));
  return cands[0];
}

const tapAt = (el: Element | null, box: Box): Finger => {
  if (el) {
    const r = el.getBoundingClientRect();
    if (r.width > 0 && r.height > 0) {
      return {
        kind: 'tap',
        x: Math.min(innerWidth - 28, r.left + r.width * 0.72),
        y: Math.min(innerHeight - 28, r.top + r.height * 0.78),
      };
    }
  }
  return {
    kind: 'tap',
    x: Math.min(innerWidth - 28, box.x + box.w - 18),
    y: Math.min(innerHeight - 28, box.y + box.h - 10),
  };
};

const tapCenter = (el: Element | null, box: Box): Finger => {
  if (el) {
    const r = el.getBoundingClientRect();
    if (r.width > 0 && r.height > 0) {
      return {
        kind: 'tap',
        x: r.left + r.width / 2,
        y: r.top + r.height / 2,
        center: true,
      };
    }
  }
  return tapAt(null, box);
};

const pickWirePair = (story: Story, preferFrom: string): [string, string] => {
  const asks = story.cards.filter(c => c.kind === 'ask');
  const from =
    (preferFrom && asks.find(c => c.id === preferFrom)) ||
    asks.find(c => !story.wires.some(w => w.from === c.id && w.option === 0)) ||
    asks[0];
  if (!from) return ['', ''];
  // 避开 from 已连过的所有卡片，避免拖到已有连线时提示重复
  const linkedAll = new Set(story.wires.filter(w => w.from === from.id).map(w => w.to));
  const linkedOpt0 = new Set(
    story.wires.filter(w => w.from === from.id && w.option === 0).map(w => w.to),
  );
  const freshAll = story.cards.filter(c => c.id !== from.id && !linkedAll.has(c.id));
  const freshOpt0 = story.cards.filter(c => c.id !== from.id && !linkedOpt0.has(c.id));
  const pool = freshAll.length
    ? freshAll
    : freshOpt0.length
      ? freshOpt0
      : story.cards.filter(c => c.id !== from.id);
  const cx = (c: Card) => (c.when === 'now' ? c.x : c.value * 14);
  const fx = cx(from);
  const dist = (c: Card) => Math.hypot(cx(c) - fx, c.y - from.y);
  // 优先选在源卡片右侧且留有空隙的卡片，连线从左到右不穿卡，拖动和悬停剪断都顺手
  const rightClear = pool.filter(c => cx(c) >= fx + 220);
  const best = rightClear.length ? rightClear : pool;
  const sorted = [...best].sort((a, b) => dist(a) - dist(b));
  return [from.id, sorted[0]?.id ?? ''];
};

const wireMidScreen = (wireId: string): Pt | null => {
  const ln = wireId
    ? (qOne(`.app [data-wire="${wireId}"] path.ln`) as SVGPathElement | null)
    : null;
  if (!ln) return null;
  const ctm = ln.getScreenCTM();
  if (ctm && typeof ln.getTotalLength === 'function') {
    const len = ln.getTotalLength();
    if (len > 0) {
      const p = ln.getPointAtLength(len / 2);
      const sp = new DOMPoint(p.x, p.y).matrixTransform(ctm);
      return {x: sp.x, y: sp.y};
    }
  }
  const r = ln.getBoundingClientRect();
  return {x: r.left + r.width / 2, y: r.top + r.height / 2};
};

async function waitForVotePhase(wantNotAsk: boolean, timeoutMs = 1600) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const v = get().run?.vote;
    if (v && (!wantNotAsk || v.phase !== 'ask')) return v;
    await sleep(60);
  }
  return get().run?.vote ?? null;
}

async function ensureVoting() {
  const cur = get().run;
  if (!cur.on) await call('run.start', {});
  if (!get().run.vote) {
    const w = get();
    const cardId = w.run.next[0]?.card ?? w.project.story.cards.find(c => c.kind === 'ask')?.id;
    if (cardId) await call('run.pop', {card: cardId});
  }
  return waitForVotePhase(false);
}

const makeCtx = (): Ctx => ({
  createdCardId: '',
  renameCardId: '',
  wireFromId: '',
  wireToId: '',
  createdWireId: '',
  cutWireId: '',
  baseCardIds: new Set(),
  baseTitle: '',
  baseWireIds: new Set(),
  baseWireCount: 0,
  baseBarColor: '',
  baseVotes: 0,
  subSmallOn: false,
  basePathLen: 0,
  baseAff: 0,
  copied: false,
  baseMini: '',
  basePick0: '',
});

const STEPS: Step[] = [
  // ───── 时间线 (1–5) ─────
  {
    id: 'tl-intro',
    part: '时间线',
    page: 'line',
    kind: 'see',
    title: '认识时间线',
    text: '每张卡片是一个问题，越靠右需要的好感越高，好感涨到那里就弹出来。',
    targets: () => qAll('.app main'),
    enter: () => {
      tlGuide({sel: [], fit: true});
    },
  },
  {
    id: 'tl-new',
    part: '时间线',
    page: 'line',
    kind: 'do',
    title: '新建一个问题',
    text: '点左边的“新建”，再选“涨到就弹”，加一张新卡片。',
    hint: '点画布左侧带“＋”号的黑色按钮，再点弹出菜单里的“涨到就弹”。',
    targets: () => [...qAll('.app #tl-new'), ...qAll('.pop-menu')],
    finger: (_ctx, box) => {
      const menu = qOne('.pop-menu button');
      if (menu) return tapCenter(menu, box);
      return tapAt(qOne('.app #tl-new'), box);
    },
    enter: (ctx, w) => {
      tlGuide({sel: []});
      ctx.baseCardIds = new Set(w.project.story.cards.map(c => c.id));
    },
    check: (ctx, w) => {
      const added = w.project.story.cards.find(c => !ctx.baseCardIds.has(c.id));
      if (!added) return false;
      ctx.createdCardId = added.id;
      return true;
    },
    skip: (ctx, w) => {
      const id = 'cg' + Date.now().toString(36);
      const c: Card = {
        id,
        kind: 'ask',
        when: 'rise',
        value: 45,
        x: 630,
        y: 210,
        title: '新问题',
        note: '',
        options: [
          {text: '选项一', delta: 5},
          {text: '选项二', delta: -3},
        ],
        again: false,
        seconds: 0,
      };
      edit({story: {...w.project.story, cards: [...w.project.story.cards, c]}});
      flush();
      ctx.createdCardId = id;
      tlGuide({sel: [id]});
    },
  },
  {
    id: 'tl-rename',
    part: '时间线',
    page: 'line',
    kind: 'do',
    title: '给它改个名字',
    text: '在右边输入框里，把名字改成别的，写完停一下、按回车或点旁边就行。',
    hint: '点右边面板里的名字输入框，删掉原字再输入新名字。',
    targets: () => {
      const input = qOne('.app #tl-title');
      const wrap = input?.closest('label');
      return wrap ? [wrap] : qAll('.app .insp');
    },
    finger: (_ctx, box) => tapAt(qOne('.app #tl-title'), box),
    enter: (ctx, w) => {
      const target =
        w.project.story.cards.find(c => c.id === ctx.createdCardId) ??
        w.project.story.cards.find(c => c.kind === 'ask') ??
        w.project.story.cards[0];
      ctx.renameCardId = target?.id ?? '';
      ctx.baseTitle = target?.title ?? '';
      if (target) tlGuide({sel: [target.id]});
    },
    check: (ctx, w) => {
      const c = w.project.story.cards.find(x => x.id === ctx.renameCardId);
      if (!c) return false;
      const now = c.title.trim();
      return now.length > 0 && now !== ctx.baseTitle.trim();
    },
    skip: (ctx, w) => {
      if (!ctx.renameCardId) return;
      const next = ctx.baseTitle.trim() === '周末去哪玩？' ? '今天开心吗？' : '周末去哪玩？';
      edit({
        story: {
          ...w.project.story,
          cards: w.project.story.cards.map(c => (c.id === ctx.renameCardId ? {...c, title: next} : c)),
        },
      });
      flush();
    },
  },
  {
    id: 'tl-wire',
    part: '时间线',
    page: 'line',
    kind: 'do',
    title: '把问题连起来',
    text: '从选项右边的 ⊕ 按住不放，拖一条线到另一张卡片上。',
    hint: '把鼠标放到卡片选项右边的 ⊕ 圆点上，按住左键拖到另一张卡片再松手。',
    targets: ctx => {
      const a = ctx.wireFromId ? qOne(`.app [data-card="${ctx.wireFromId}"]`) : null;
      const b = ctx.wireToId ? qOne(`.app [data-card="${ctx.wireToId}"]`) : null;
      const list = [a, b].filter(Boolean) as Element[];
      return list.length ? list : qAll('.app .cv');
    },
    finger: ctx => {
      const port = ctx.wireFromId
        ? qOne(`.app [data-card="${ctx.wireFromId}"] [data-out="0"]`)
        : null;
      const dest = ctx.wireToId ? qOne(`.app [data-card="${ctx.wireToId}"]`) : null;
      if (!port || !dest) return null;
      const pr = port.getBoundingClientRect();
      const dr = dest.getBoundingClientRect();
      return {
        kind: 'drag',
        from: {x: pr.left + pr.width / 2, y: pr.top + pr.height / 2},
        to: {x: dr.left + 22, y: dr.top + Math.min(34, dr.height / 2)},
      };
    },
    enter: async (ctx, w) => {
      const [fromId, toId] = pickWirePair(w.project.story, ctx.createdCardId);
      ctx.wireFromId = fromId;
      ctx.wireToId = toId;
      ctx.baseWireIds = new Set(w.project.story.wires.map(x => x.id));
      tlGuide({sel: [], fit: true});
      await sleep(120);
    },
    check: (ctx, w) => {
      const added = w.project.story.wires.find(x => !ctx.baseWireIds.has(x.id));
      if (!added) return false;
      ctx.createdWireId = added.id;
      return true;
    },
    skip: (ctx, w) => {
      const [fromId, toId] =
        ctx.wireFromId && ctx.wireToId
          ? [ctx.wireFromId, ctx.wireToId]
          : pickWirePair(w.project.story, ctx.createdCardId);
      if (!fromId || !toId) return;
      const wire: Wire = {id: 'wg' + Date.now().toString(36), from: fromId, option: 0, to: toId};
      edit({story: {...w.project.story, wires: [...w.project.story.wires, wire]}});
      flush();
      ctx.createdWireId = wire.id;
    },
  },
  {
    id: 'tl-snip',
    part: '时间线',
    page: 'line',
    kind: 'do',
    title: '剪断连线',
    text: '把鼠标放到连线上，点出现的剪刀按钮剪断它。',
    hint: '把鼠标慢慢停在连线中间，等带剪刀图标的“剪断”按钮冒出来后点一下。',
    targets: ctx => {
      const ln = ctx.cutWireId ? qOne(`.app [data-wire="${ctx.cutWireId}"] path.ln`) : null;
      const snip = qOne('.app .snip button');
      const list = [ln, snip].filter(Boolean) as Element[];
      return list.length ? list : qAll('.app .cv');
    },
    finger: (ctx, box) => {
      const snip = qOne('.app .snip button');
      if (snip) return tapAt(snip, box);
      const pt = wireMidScreen(ctx.cutWireId);
      if (pt) return {kind: 'tap', x: pt.x, y: pt.y};
      return tapAt(null, box);
    },
    enter: async (ctx, w) => {
      let wires = w.project.story.wires;
      let target =
        wires.find(x => x.id === ctx.createdWireId) ?? wires[wires.length - 1] ?? null;
      if (!target) {
        const [f, t] = pickWirePair(w.project.story, '');
        if (f && t) {
          target = {id: 'wg' + Date.now().toString(36), from: f, option: 0, to: t};
          edit({story: {...w.project.story, wires: [...wires, target]}});
          flush();
          wires = [...wires, target];
        }
      }
      ctx.cutWireId = target?.id ?? '';
      ctx.baseWireCount = wires.length;
      tlGuide({sel: [], fit: true});
      await sleep(120);
    },
    check: (ctx, w) => {
      if (!ctx.cutWireId) return false;
      return (
        w.project.story.wires.length < ctx.baseWireCount ||
        !w.project.story.wires.some(x => x.id === ctx.cutWireId)
      );
    },
    skip: (ctx, w) => {
      if (!ctx.cutWireId) return;
      edit({
        story: {
          ...w.project.story,
          wires: w.project.story.wires.filter(x => x.id !== ctx.cutWireId),
        },
      });
      flush();
    },
  },

  // ───── 外观 (6–7) ─────
  {
    id: 'lk-color',
    part: '外观',
    page: 'look',
    kind: 'do',
    title: '换一次横条颜色',
    text: '点一个别的横条颜色，看左边画面马上跟着变。',
    hint: '在右侧“横条颜色”这一行里，点任意一个其他颜色方块。',
    targets: () => qAll('.app #g-bar-color'),
    finger: (_ctx, box) => {
      const btn =
        qOne('.app #g-bar-color .pairs button[aria-pressed="false"]') ??
        qOne('.app #g-bar-color .pairs button');
      return tapAt(btn, box);
    },
    enter: (ctx, w) => {
      if (w.project.look.barStyle !== 'top') {
        edit({look: {...w.project.look, barStyle: 'top'}});
        flush();
      }
      ctx.baseBarColor = get().project.look.barColor;
    },
    check: (ctx, w) => w.project.look.barColor !== ctx.baseBarColor,
    skip: (_ctx, w) => {
      const next = w.project.look.barColor === '#8fa9cc' ? '#e3a3b5' : '#8fa9cc';
      edit({look: {...w.project.look, barStyle: 'top', barColor: next}});
      flush();
    },
  },
  {
    id: 'lk-profile',
    part: '外观',
    page: 'look',
    kind: 'see',
    title: '换头像和名字',
    text: '头像和名字在这里换，改完左边预览马上更新。',
    targets: () => qAll('.app #g-avatar, .app #g-name'),
  },

  // ───── 直播 (8–14) ─────
  {
    id: 'lv-start',
    part: '直播',
    page: 'live',
    kind: 'do',
    title: '点“开始”',
    text: '点右上角的“开始”，好感一到，问题就会自动弹出来。',
    hint: '点顶部右侧黑色“开始”按钮。',
    targets: () => qAll('.app #lv-start'),
    finger: (_ctx, box) => tapAt(qOne('.app #lv-start'), box),
    enter: async (_ctx, w) => {
      if (w.run.on) await call('run.stop', {});
    },
    check: (_ctx, w) => w.run.on === true,
    skip: async () => {
      await call('run.start', {});
    },
  },
  {
    id: 'lv-pop',
    part: '直播',
    page: 'live',
    kind: 'do',
    title: '弹出第一个问题',
    text: '想不等好感提前问，点这里的“弹出”，马上弹出第一个问题。',
    hint: '点“下一步”列表第一行右边的“弹出”按钮。',
    targets: () => qAll('.app #lv-pop'),
    finger: (_ctx, box) => tapAt(qOne('.app #lv-pop'), box),
    enter: async (_ctx, w) => {
      if (!w.run.on) await call('run.start', {});
      if (get().run.vote) await call('run.hide', {});
    },
    check: (_ctx, w) => w.run.vote !== null,
    skip: async () => {
      const w = get();
      const cardId = w.run.next[0]?.card ?? w.project.story.cards.find(c => c.kind === 'ask')?.id;
      if (cardId) await call('run.pop', {card: cardId});
    },
  },
  {
    id: 'lv-say',
    part: '直播',
    page: 'live',
    kind: 'do',
    title: '假装观众投一票',
    text: '观众发弹幕“1”就会给 1 号加票。点下面的按钮试一条，看票数涨起来。',
    hint: '点说明卡里的黑色按钮“假装观众发 1”，1 号选项票数就会加 1。',
    targets: () => qAll('.app .top > .box'),
    finger: () => null,
    enter: async ctx => {
      const v = await ensureVoting();
      ctx.baseVotes = v ? v.votes[0] + v.votes[1] : 0;
    },
    check: (ctx, w) => {
      const v = w.run.vote;
      return !!v && v.votes[0] + v.votes[1] > ctx.baseVotes;
    },
    skip: async () => {
      await ensureVoting();
      await waitForVotePhase(true);
      await call('sim.say', {side: 1});
    },
  },
  {
    id: 'lv-small',
    part: '直播',
    page: 'live',
    kind: 'do',
    title: '缩到旁边再回到中间',
    text: '点“缩到旁边”让开画面中间，再点一次“回到中间”。',
    hint: '点投票卡片下方的“缩到旁边”，缩过去后再点同一位置的“回到中间”。',
    targets: () => qAll('.app #v-small'),
    finger: (_ctx, box) => tapAt(qOne('.app #v-small'), box),
    enter: async ctx => {
      ctx.subSmallOn = false;
      const v = await ensureVoting();
      if (v && v.small) await call('run.small', {on: false});
    },
    check: (ctx, w) => {
      const v = w.run.vote;
      if (!v) return false;
      if (v.small) {
        ctx.subSmallOn = true;
        return false;
      }
      return ctx.subSmallOn && !v.small;
    },
    skip: async () => {
      await ensureVoting();
      await call('run.small', {on: true});
      await sleep(220);
      await call('run.small', {on: false});
    },
  },
  {
    id: 'lv-finish',
    part: '直播',
    page: 'live',
    kind: 'do',
    title: '提前结束投票',
    text: '点右下角的黑色圆按钮现在结束投票，看结果和好感变化。',
    hint: '点投票卡片右下角带方块图标的黑色圆按钮。',
    targets: () => qAll('.app #go'),
    finger: (_ctx, box) => tapAt(qOne('.app #go'), box),
    enter: async ctx => {
      ctx.basePathLen = get().run.path.length;
      const v = await ensureVoting();
      const ready = await waitForVotePhase(true);
      const cur = ready ?? v;
      if (cur && cur.votes[0] === cur.votes[1]) {
        await call('sim.say', {side: 1});
      }
    },
    check: (ctx, w) => w.run.path.length > ctx.basePathLen && w.run.canUndo,
    skip: async () => {
      const v = await ensureVoting();
      const ready = await waitForVotePhase(true);
      const cur = ready ?? v;
      if (cur && cur.votes[0] === cur.votes[1]) {
        await call('sim.say', {side: 1});
      }
      const before = get().run.path.length;
      await call('run.finish', {});
      const deadline = Date.now() + 2000;
      while (Date.now() < deadline) {
        if (get().run.path.length > before && get().run.canUndo) return;
        if (get().run.vote?.phase === 'choose') {
          await call('run.pick', {side: 1});
        }
        await sleep(80);
      }
    },
  },
  {
    id: 'lv-undo',
    part: '直播',
    page: 'live',
    kind: 'do',
    title: '点错了退回一步',
    text: '点顶部的“退回一步”，好感和刚才的结果都会撤回。',
    hint: '点顶部工具栏里的“退回一步”按钮。',
    targets: () => qAll('.app #lv-undo'),
    finger: (_ctx, box) => tapAt(qOne('.app #lv-undo'), box),
    enter: async ctx => {
      if (!get().run.canUndo) {
        await call('run.aff', {add: 5});
        await sleep(60);
      }
      const r = get().run;
      ctx.basePathLen = r.path.length;
      ctx.baseAff = r.aff;
    },
    check: (ctx, w) => w.run.path.length < ctx.basePathLen || w.run.aff !== ctx.baseAff,
    skip: async () => {
      await call('run.undo', {});
    },
  },
  {
    id: 'lv-stop',
    part: '直播',
    page: 'live',
    kind: 'do',
    title: '点“停止”',
    text: '下播时点右上角的“停止”，就不会再自动弹问题了。',
    hint: '点顶部最右边的“停止”按钮。',
    targets: () => qAll('.app #lv-stop'),
    finger: (_ctx, box) => tapAt(qOne('.app #lv-stop'), box),
    enter: async () => {
      if (!get().run.on) await call('run.start', {});
      if (get().run.vote) await call('run.hide', {});
    },
    check: (_ctx, w) => w.run.on === false,
    skip: async () => {
      if (get().run.vote) await call('run.hide', {});
      await call('run.stop', {});
    },
  },

  // ───── 连接 (15–17) ─────
  {
    id: 'cn-obs',
    part: '连接',
    page: 'link',
    kind: 'do',
    title: '复制 OBS 画面地址',
    text: '点“复制”拿到地址。去 OBS 里四步搞定：点“＋”选“浏览器”、粘贴到网址、宽 1920 高 1080、帧率 60。',
    hint: '点“画面地址”右边的黑色“复制”按钮。',
    targets: () => qAll('.app #g-obs'),
    finger: (_ctx, box) => tapAt(qOne('.app #cn-copy'), box),
    enter: ctx => {
      ctx.copied = false;
    },
    check: ctx => ctx.copied,
    skip: (ctx, w) => {
      ctx.copied = true;
      void navigator.clipboard?.writeText?.(w.app.overlayUrl).catch(() => {});
    },
  },
  {
    id: 'cn-room',
    part: '连接',
    page: 'link',
    kind: 'see',
    title: '连接直播间',
    text: '扫码登录，填直播间号，点“连接”，变绿点就好了。建议用小号；不登录收不到礼物。',
    targets: () => qAll('.app #g-room'),
  },
  {
    id: 'cn-sim',
    part: '连接',
    page: 'link',
    kind: 'see',
    title: '不开播也能试',
    text: '“模拟观众”不开播也能试，软件会假装有观众发弹幕和送礼物。',
    targets: () => qAll('.app #g-sim'),
  },

  // ───── 重要的设置 (18–22) ─────
  {
    id: 'st-vote',
    part: '重要的设置',
    page: 'set',
    kind: 'see',
    key: true,
    title: '一票怎么算，投多久',
    text: '默认每人只算一票，连发只算最后一次；每次投票的时长在这里改。',
    targets: () => qAll('.app #g-once, .app #g-time'),
  },
  {
    id: 'st-mini',
    part: '重要的设置',
    page: 'set',
    kind: 'do',
    key: true,
    title: '选项卡缩到旁边',
    text: '有三种选法：按按钮才缩、过几秒再缩、一开始就缩。选一个别的看看。',
    hint: '点“选项卡缩到旁边”这一行里任意一个还没选中的选项。',
    targets: () => qAll('.app #g-mini'),
    finger: (_ctx, box) => {
      const btn =
        qOne('.app #g-mini .seg button[aria-checked="false"]') ??
        qOne('.app #g-mini .seg button');
      return tapAt(btn, box);
    },
    enter: (ctx, w) => {
      ctx.baseMini = w.project.vote.mini;
    },
    check: (ctx, w) => w.project.vote.mini !== ctx.baseMini,
    skip: (_ctx, w) => {
      const next = w.project.vote.mini === 'after' ? 'start' : 'after';
      edit({vote: {...w.project.vote, mini: next}});
      flush();
    },
  },
  {
    id: 'st-gift-sw',
    part: '重要的设置',
    page: 'set',
    kind: 'see',
    key: true,
    title: '礼物加票和加好感',
    text: '礼物加票、礼物加好感默认都开着，不想让礼物影响结果就关掉。',
    targets: () => qAll('.app #g-gv, .app #g-ga'),
  },
  {
    id: 'st-pick',
    part: '重要的设置',
    page: 'set',
    kind: 'do',
    key: true,
    title: '选 1 号代表礼物',
    text: '给 1 号选一种代表礼物，观众送了就直接投 1 号，不用发弹幕。',
    hint: '点“代表 1 号的礼物”右边的下拉框，选“小花花”或“小星星”。',
    targets: () => qAll('.app #g-p1'),
    finger: (_ctx, box) => tapAt(qOne('.app #st-pick-1'), box),
    enter: (ctx, w) => {
      let gift = w.project.gift;
      if (!gift.votes || !gift.table.length) {
        const table = gift.table.length
          ? gift.table
          : [
              {id: 'guide-g1', name: '小花花', icon: '', price: 1, votes: 5, aff: 1},
              {id: 'guide-g2', name: '小星星', icon: '', price: 10, votes: 10, aff: 2},
            ];
        gift = {...gift, votes: true, table};
        edit({gift});
        flush();
      }
      ctx.basePick0 = gift.pick[0];
    },
    check: (ctx, w) => {
      const p0 = w.project.gift.pick[0];
      return p0 !== '' && p0 !== ctx.basePick0;
    },
    skip: (_ctx, w) => {
      const g = w.project.gift;
      const first = g.table.find(x => x.id !== g.pick[0]) ?? g.table[0];
      if (!first) return;
      const pick: [string, string] = [first.id, g.pick[1] === first.id ? '' : g.pick[1]];
      edit({
        gift: {
          ...g,
          votes: true,
          pick,
          table: g.table.map(x => (x.id === first.id ? {...x, votes: Math.max(1, x.votes)} : x)),
        },
      });
      flush();
    },
  },
  {
    id: 'st-table',
    part: '重要的设置',
    page: 'set',
    kind: 'see',
    key: true,
    title: '添加直播间礼物',
    text: '点“添加礼物”挑直播间的礼物，再填加几票、加多少好感；不填就不会加。',
    targets: () => qAll('.app #g-table-head, .app #g-table-add'),
  },
];

const PARTS = [...new Set(STEPS.map(s => s.part))];

const FOCUSABLE =
  'button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), a[href], [tabindex]:not([tabindex="-1"])';

const isVisible = (el: HTMLElement) => {
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden';
};

export function Guide({
  initialMode,
  go,
  close,
}: {
  initialMode: GuideMode;
  go: (p: GuidePage) => void;
  close: (to?: GuidePage) => void;
}) {
  const world = useWorld(w => w);
  const [mode, setMode] = useState<'welcome' | 'run' | 'done'>(initialMode);
  const [idx, setIdx] = useState(0);
  const [armed, setArmed] = useState(false);
  const [stepOk, setStepOk] = useState(false);
  const [stuck, setStuck] = useState(false);
  const [busy, setBusy] = useState(false);
  const [askExit, setAskExit] = useState(false);
  const [smallHalf, setSmallHalf] = useState(false);
  const [pendingSay, setPendingSay] = useState(false);
  const [box, setBox] = useState<Box | null>(null);
  const [pos, setPos] = useState<Pt | null>(null);
  const [finger, setFinger] = useState<Finger | null>(null);

  const cardRef = useRef<HTMLDivElement>(null);
  const exitRef = useRef<HTMLDivElement>(null);
  const ctxRef = useRef<Ctx>(makeCtx());
  const nextTimerRef = useRef(0);
  const renameTimerRef = useRef(0);
  const stuckTimerRef = useRef(0);
  const runGenRef = useRef(0);
  const armedRef = useRef(false);
  const stepOkRef = useRef(false);
  const composingRef = useRef(false);
  const liveTargetsRef = useRef<Element[]>([]);

  const step = mode === 'run' ? STEPS[idx] : undefined;

  const clearTimers = () => {
    clearTimeout(nextTimerRef.current);
    clearTimeout(renameTimerRef.current);
    clearTimeout(stuckTimerRef.current);
  };

  // 第 4 步拖线时给壳加上 guide-wire 类，让 ⊕ 端口常显
  useEffect(() => {
    const shell = document.querySelector('.shell');
    const active = mode === 'run' && step?.id === 'tl-wire';
    shell?.classList.toggle('guide-wire', active);
    return () => {
      shell?.classList.remove('guide-wire');
    };
  }, [mode, step?.id]);

  // 切换步骤：切页面、跑前提准备、设 15 秒卡住计时
  useLayoutEffect(() => {
    if (mode !== 'run' || !step) return;
    go(step.page);
  }, [mode, idx]);

  useEffect(() => {
    clearTimers();
    stepOkRef.current = false;
    composingRef.current = false;
    setStepOk(false);
    setStuck(false);
    setSmallHalf(false);
    setPendingSay(false);
    if (mode !== 'run' || !step) {
      armedRef.current = false;
      setArmed(false);
      return;
    }

    const gen = ++runGenRef.current;
    armedRef.current = false;
    setArmed(false);

    void (async () => {
      // 等页面切换渲染完成
      await sleep(60);
      if (runGenRef.current !== gen) return;
      try {
        await step.enter?.(ctxRef.current, get());
      } catch {
        // 准备出错时不卡死教程，用户仍可手动操作或跳过
      }
      if (runGenRef.current !== gen) return;
      armedRef.current = true;
      setArmed(true);
      if (step.kind === 'do' && step.hint) {
        stuckTimerRef.current = window.setTimeout(() => {
          if (runGenRef.current === gen) setStuck(true);
        }, STUCK_MS);
      }
    })();

    return () => {
      clearTimers();
    };
  }, [mode, idx]);

  // 第 10 步：用户刚点“假装观众发 1”时若还在 ask 阶段，一进入 vote 就立刻发出
  useEffect(() => {
    if (!pendingSay || mode !== 'run' || step?.id !== 'lv-say') return;
    const v = world.run?.vote;
    if (v && v.phase !== 'ask') {
      setPendingSay(false);
      void act('sim.say', {side: 1});
    }
  }, [pendingSay, mode, step?.id, world.run?.vote?.phase]);

  // 第 10、11 步防止 20 秒倒计时中途走完导致按钮灰掉卡死
  useEffect(() => {
    if (mode !== 'run' || !armed || stepOk) return;
    if (step?.id !== 'lv-say' && step?.id !== 'lv-small') return;
    const timer = window.setInterval(() => {
      const v = get().run?.vote;
      if (!v) return;
      if (v.phase === 'count') {
        void call('run.extend', {seconds: 20}).catch(() => {});
        return;
      }
      if (v.phase === 'vote' && v.running) {
        const left = v.left - (Date.now() - v.at);
        if (left < 5000) {
          void call('run.extend', {seconds: 20}).catch(() => {});
        }
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [mode, armed, stepOk, step?.id]);

  // 第 12 步兜底：万一进入 choose（平票/没人投），立刻补结果避免卡死
  useEffect(() => {
    if (mode !== 'run' || !armed || stepOk || step?.id !== 'lv-finish') return;
    if (world.run?.vote?.phase === 'choose') {
      void call('run.pick', {side: 1}).catch(() => {});
    }
  }, [mode, armed, stepOk, step?.id, world.run?.vote?.phase]);

  // 监听“复制”事件完成第 15 步
  useEffect(() => {
    if (mode !== 'run' || step?.id !== 'cn-obs') return;
    const onCopied = () => {
      if (!armedRef.current || stepOkRef.current) return;
      ctxRef.current.copied = true;
      finishStep();
    };
    addEventListener('guide-copied', onCopied);
    return () => removeEventListener('guide-copied', onCopied);
  }, [mode, step?.id]);

  const advance = (nextIdx: number) => {
    runGenRef.current += 1;
    armedRef.current = false;
    stepOkRef.current = false;
    clearTimers();
    if (nextIdx >= STEPS.length) {
      void finishGuide();
      return;
    }
    setIdx(Math.max(0, nextIdx));
  };

  const finishStep = () => {
    if (stepOkRef.current || !armedRef.current) return;
    clearTimers();
    stepOkRef.current = true;
    setStuck(false);
    setStepOk(true);
    const cur = idx;
    nextTimerRef.current = window.setTimeout(() => {
      advance(cur + 1);
    }, AUTO_NEXT_MS);
  };

  const scheduleRenameFinish = () => {
    clearTimeout(renameTimerRef.current);
    if (composingRef.current || !armedRef.current || stepOkRef.current) return;
    if (!step || step.id !== 'tl-rename' || !step.check?.(ctxRef.current, get())) return;
    renameTimerRef.current = window.setTimeout(() => {
      if (!composingRef.current && step.check?.(ctxRef.current, get())) {
        finishStep();
      }
    }, RENAME_IDLE_MS);
  };

  // 检测真实状态变化，判定“按对了”
  useEffect(() => {
    if (mode !== 'run' || !step || !armed || stepOk || step.kind !== 'do' || !step.check) return;
    if (step.id === 'tl-rename') {
      scheduleRenameFinish();
      return;
    }
    const ok = step.check(ctxRef.current, world);
    if (step.id === 'lv-small') {
      setSmallHalf(ctxRef.current.subSmallOn);
    }
    if (!ok) return;
    finishStep();
  }, [mode, idx, armed, stepOk, world.project, world.run]);

  // 第 3 步：处理输入法组字、停止输入 1.2 秒、回车或离开输入框
  useEffect(() => {
    if (mode !== 'run' || !armed || stepOk || step?.id !== 'tl-rename') return;
    const isTitle = (t: EventTarget | null) => (t as HTMLElement | null)?.id === 'tl-title';
    const checkNow = () => {
      if (composingRef.current) return;
      if (step.check?.(ctxRef.current, get())) finishStep();
    };
    const onCompStart = (e: Event) => {
      if (!isTitle(e.target)) return;
      composingRef.current = true;
      clearTimeout(renameTimerRef.current);
    };
    const onCompEnd = (e: Event) => {
      if (!isTitle(e.target)) return;
      composingRef.current = false;
      window.setTimeout(scheduleRenameFinish, 0);
    };
    const onInput = (e: Event) => {
      if (!isTitle(e.target)) return;
      if (composingRef.current) {
        clearTimeout(renameTimerRef.current);
        return;
      }
      window.setTimeout(scheduleRenameFinish, 0);
    };
    const onBlur = (e: FocusEvent) => {
      if (isTitle(e.target)) checkNow();
    };
    const onKey = (e: KeyboardEvent) => {
      if (isTitle(e.target) && e.key === 'Enter' && !e.isComposing && !composingRef.current) {
        checkNow();
      }
    };
    addEventListener('compositionstart', onCompStart, true);
    addEventListener('compositionend', onCompEnd, true);
    addEventListener('input', onInput, true);
    addEventListener('focusout', onBlur, true);
    addEventListener('keydown', onKey, true);
    return () => {
      composingRef.current = false;
      removeEventListener('compositionstart', onCompStart, true);
      removeEventListener('compositionend', onCompEnd, true);
      removeEventListener('input', onInput, true);
      removeEventListener('focusout', onBlur, true);
      removeEventListener('keydown', onKey, true);
    };
  }, [mode, armed, stepOk, step?.id]);

  // 实时跟踪圈住目标的位置、说明卡位置、手指图标位置
  useEffect(() => {
    if (mode !== 'run' || !step) {
      setBox(null);
      setPos(null);
      setFinger(null);
      liveTargetsRef.current = [];
      return;
    }
    let raf = 0;
    let scrolled = false;
    const loop = () => {
      raf = requestAnimationFrame(loop);
      const pageReady = document.querySelector(`main[data-page="${step.page}"]`);
      const targets = step.targets(ctxRef.current);
      // 若应用中弹出非教程自身的确认对话框，自动包含进去避免卡死
      const appDlg = document.querySelector('.shell > .veil .dlg');
      const all = appDlg ? [...targets, appDlg] : targets;
      liveTargetsRef.current = all;

      if (!scrolled && pageReady && targets.length) {
        scrolled = true;
        if (step.page !== 'line' && step.id !== 'tl-intro') {
          targets[0].scrollIntoView({block: 'center', inline: 'nearest'});
        }
      }

      const whole = step.id === 'tl-intro';
      const pad = step.id === 'tl-wire' || step.id === 'tl-snip' ? 22 : PAD;
      const b = unionBox(all, pad, whole);
      setBox(o => (sameBox(o, b) ? o : b));

      const f = step.kind === 'do' && !stepOk ? (step.finger?.(ctxRef.current, b) ?? null) : null;
      setFinger(o => (sameFinger(o, f) ? o : f));

      const c = cardRef.current;
      if (c) {
        // 第 2 步右侧会弹出新建菜单，说明卡预先让出菜单宽度，不挡用户手快连点
        const avoid =
          step.id === 'tl-new'
            ? {x: b.x, y: b.y, w: Math.max(b.w, 224), h: Math.max(b.h, 120)}
            : b;
        const p = beside(avoid, c.offsetWidth, c.offsetHeight);
        setPos(o => (o && Math.abs(o.x - p.x) < 0.5 && Math.abs(o.y - p.y) < 0.5 ? o : p));
      }
    };
    loop();
    return () => cancelAnimationFrame(raf);
  }, [mode, idx, stepOk]);

  // 切步骤或模式时聚焦合适按钮
  useEffect(() => {
    if (askExit) {
      exitRef.current?.querySelector<HTMLElement>('[data-first]')?.focus({preventScroll: true});
      return;
    }
    if (mode === 'welcome' || mode === 'done') {
      cardRef.current?.querySelector<HTMLElement>('[data-first]')?.focus({preventScroll: true});
      return;
    }
    if (mode === 'run' && step?.kind === 'see') {
      cardRef.current?.querySelector<HTMLElement>('[data-first]')?.focus({preventScroll: true});
    } else if (mode === 'run' && step?.id === 'lv-say') {
      cardRef.current?.querySelector<HTMLElement>('#gd-say1')?.focus({preventScroll: true});
    }
  }, [mode, idx, askExit]);

  // 键盘约束：焦点只能留在圈里的控件和说明卡上；Esc 弹出退出确认
  useEffect(() => {
    const allowed = (): HTMLElement[] => {
      if (askExit) {
        return [...(exitRef.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])].filter(isVisible);
      }
      const out: HTMLElement[] = [];
      const seen = new Set<HTMLElement>();
      const push = (el: HTMLElement) => {
        if (!seen.has(el) && isVisible(el)) {
          seen.add(el);
          out.push(el);
        }
      };
      if (mode === 'run' && step?.kind === 'do') {
        for (const t of liveTargetsRef.current) {
          if (t instanceof HTMLElement && t.matches(FOCUSABLE)) push(t);
          t.querySelectorAll<HTMLElement>(FOCUSABLE).forEach(push);
        }
      }
      cardRef.current?.querySelectorAll<HTMLElement>(FOCUSABLE).forEach(push);
      return out;
    };

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        if (askExit) {
          setAskExit(false);
        } else if (mode === 'run') {
          setAskExit(true);
        } else if (mode === 'welcome') {
          void handleWelcomeSkip();
        } else {
          close();
        }
        return;
      }
      if (e.key === 'Tab') {
        const list = allowed();
        if (!list.length) {
          e.preventDefault();
          return;
        }
        const cur = document.activeElement as HTMLElement | null;
        const posIdx = cur ? list.indexOf(cur) : -1;
        const next = e.shiftKey
          ? list[(posIdx <= 0 ? list.length : posIdx) - 1]
          : list[(posIdx + 1) % list.length];
        e.preventDefault();
        next.focus({preventScroll: true});
      }
    };

    const onFocus = (e: FocusEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;
      // 放行应用自身确认对话框（如意外弹出）
      if (target.closest('.shell > .veil')) return;
      const list = allowed();
      if (list.length && !list.includes(target)) {
        list[list.length - 1]?.focus({preventScroll: true});
      }
    };

    addEventListener('keydown', onKey, true);
    addEventListener('focusin', onFocus, true);
    return () => {
      removeEventListener('keydown', onKey, true);
      removeEventListener('focusin', onFocus, true);
    };
  }, [mode, idx, askExit]);

  const handleWelcomeSkip = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await call('guide.end', {});
      close();
    } catch (e) {
      toast((e as Error).message, true);
    } finally {
      setBusy(false);
    }
  };

  const handleStartPractice = async () => {
    if (busy) return;
    setBusy(true);
    flush();
    try {
      await call('guide.start', {});
      ctxRef.current = makeCtx();
      setIdx(0);
      setMode('run');
    } catch (e) {
      toast((e as Error).message, true);
      close();
    } finally {
      setBusy(false);
    }
  };

  const finishGuide = async () => {
    if (busy) return;
    setBusy(true);
    clearTimers();
    discard();
    try {
      await call('guide.end', {});
      setMode('done');
    } catch (e) {
      toast((e as Error).message, true);
    } finally {
      setBusy(false);
    }
  };

  const confirmExit = async () => {
    if (busy) return;
    setBusy(true);
    clearTimers();
    discard();
    try {
      await call('guide.end', {});
      close();
    } catch (e) {
      toast((e as Error).message, true);
      setAskExit(false);
    } finally {
      setBusy(false);
    }
  };

  const handleSkipStep = async () => {
    if (busy || !step) return;
    setBusy(true);
    armedRef.current = false;
    setArmed(false);
    clearTimers();
    try {
      await step.skip?.(ctxRef.current, get());
      advance(idx + 1);
    } catch (e) {
      toast((e as Error).message, true);
      armedRef.current = true;
      setArmed(true);
    } finally {
      setBusy(false);
    }
  };

  const sayOne = () => {
    const v = get().run?.vote;
    if (!v) return;
    if (v.phase === 'ask') {
      setPendingSay(true);
      return;
    }
    void act('sim.say', {side: 1});
  };

  const clipPath = box
    ? `polygon(evenodd, 0 0, 100% 0, 100% 100%, 0 100%, 0 0, ${box.x}px ${box.y}px, ${box.x}px ${box.y + box.h}px, ${box.x + box.w}px ${box.y + box.h}px, ${box.x + box.w}px ${box.y}px, ${box.x}px ${box.y}px)`
    : undefined;

  const isFinishingResult =
    step?.id === 'lv-finish' && world.run?.vote?.phase === 'result' && !stepOk;

  return createPortal(
    <div className={'guide' + (mode === 'run' ? ' live-guide' : ' mid')}>
      {mode === 'run' && box && (
        <>
          <div className="gmask" style={{clipPath}} aria-hidden="true"/>
          {step?.kind === 'see' && (
            <div
              className="gblock"
              style={{left: box.x, top: box.y, width: box.w, height: box.h}}
              aria-hidden="true"
            />
          )}
          <i
            className={'hole' + (stepOk ? ' ok' : '')}
            style={{left: box.x, top: box.y, width: box.w, height: box.h}}
            aria-hidden="true"
          />
        </>
      )}

      {mode === 'run' && finger && !stepOk && !askExit && (
        finger.kind === 'tap' ? (
          <div
            className={'gfinger tap' + (finger.center ? ' center' : '')}
            style={{left: finger.x, top: finger.y}}
            aria-hidden="true"
          >
            <i><I of={Pointer} size={18}/></i>
            <span>按这里</span>
          </div>
        ) : (
          <div
            className="gfinger drag"
            style={
              {
                '--fx1': `${finger.from.x}px`,
                '--fy1': `${finger.from.y}px`,
                '--fx2': `${finger.to.x}px`,
                '--fy2': `${finger.to.y}px`,
              } as React.CSSProperties
            }
            aria-hidden="true"
          >
            <i><I of={Pointer} size={18}/></i>
            <span>按住拖过去</span>
          </div>
        )
      )}

      <div
        className={'gcard' + (mode === 'run' ? '' : ' big')}
        role="dialog"
        aria-modal="true"
        aria-label="新手教程"
        ref={cardRef}
        style={
          mode === 'run'
            ? {left: pos?.x ?? 0, top: pos?.y ?? 0, visibility: pos ? 'visible' : 'hidden'}
            : undefined
        }
      >
        {mode === 'welcome' && (
          <>
            <i className="logo">
              <Heart size={26} fill="currentColor" strokeWidth={0}/>
            </i>
            <h2>欢迎使用好感度互动</h2>
            <ol>
              {HOW.map(([icon, a, b]) => (
                <li key={a}>
                  <i><I of={icon} size={18}/></i>
                  <b>{a}</b>
                  <small>{b}</small>
                </li>
              ))}
            </ol>
            <p>用一份练习剧情亲手按一遍，做完后界面恢复原样，不会改动你的内容。</p>
            <footer>
              <Btn id="gd-no" disabled={busy} onClick={() => void handleWelcomeSkip()}>
                跳过
              </Btn>
              <Btn
                kind="primary"
                id="gd-go"
                data-first
                disabled={busy}
                onClick={() => void handleStartPractice()}
              >
                开始练习
              </Btn>
            </footer>
          </>
        )}

        {mode === 'run' && step && (
          <>
            <header>
              <span className="parts">
                {PARTS.map(p => (
                  <button
                    type="button"
                    key={p}
                    aria-current={p === step.part ? 'step' : undefined}
                    onClick={() => advance(STEPS.findIndex(x => x.part === p))}
                  >
                    {p}
                  </button>
                ))}
              </span>
              <Ico
                icon={X}
                label="退出练习"
                side="down"
                id="gd-exit"
                onClick={() => setAskExit(true)}
              />
            </header>

            <div className="say" key={step.id}>
              <h2>
                {step.title}
                {step.key && <em>重要</em>}
              </h2>
              <p>{step.text}</p>

              {step.id === 'lv-small' && smallHalf && !stepOk && (
                <p className="gsub">
                  <I of={CircleCheck} size={14}/>
                  很好！再点一次“回到中间”
                </p>
              )}

              {step.id === 'lv-say' && !stepOk && (
                <div className="gact">
                  <Btn
                    kind="primary"
                    icon={MessageSquare}
                    id="gd-say1"
                    disabled={busy || pendingSay}
                    onClick={sayOne}
                  >
                    {pendingSay ? '正在投票…' : '假装观众发 1'}
                  </Btn>
                </div>
              )}

              {isFinishingResult && (
                <p className="gsub">正在看结果和好感变化…</p>
              )}

              {stepOk && (
                <p className="gdone">
                  <I of={CircleCheck} size={15}/>
                  按对了
                </p>
              )}

              {stuck && !stepOk && step.hint && (
                <p className="ghint">
                  <I of={Lightbulb} size={14}/>
                  {step.hint}
                </p>
              )}
            </div>

            <footer>
              <small>
                {idx + 1} / {STEPS.length}
              </small>
              {idx > 0 && (
                <Btn
                  kind="ghost"
                  icon={ArrowLeft}
                  id="gd-back"
                  disabled={busy}
                  onClick={() => advance(idx - 1)}
                >
                  上一步
                </Btn>
              )}
              {step.kind === 'see' ? (
                <Btn
                  kind="primary"
                  icon={ArrowRight}
                  id="gd-next"
                  data-first
                  disabled={busy}
                  onClick={() => advance(idx + 1)}
                >
                  {idx === STEPS.length - 1 ? '完成练习' : '下一步'}
                </Btn>
              ) : (
                <Btn
                  kind="ghost"
                  icon={SkipForward}
                  id="gd-skip-step"
                  disabled={busy || stepOk || isFinishingResult}
                  onClick={() => void handleSkipStep()}
                >
                  跳过这步
                </Btn>
              )}
            </footer>
          </>
        )}

        {mode === 'done' && (
          <>
            <i className="logo ok">
              <CircleCheck size={28} strokeWidth={1.8}/>
            </i>
            <h2>练习完成，界面已经恢复原样。</h2>
            <p>接下来可以去连上 OBS，或者直接进入直播页开始使用。</p>
            <footer>
              <Btn id="gd-start-use" onClick={() => close('live')}>
                开始用
              </Btn>
              <Btn kind="primary" id="gd-link" data-first onClick={() => close('link')}>
                去连接 OBS
              </Btn>
            </footer>
          </>
        )}
      </div>

      {askExit && (
        <div
          className="gveil"
          onPointerDown={e => {
            if (e.target === e.currentTarget) setAskExit(false);
          }}
        >
          <div
            className="dlg"
            role="dialog"
            aria-modal="true"
            aria-label="退出练习？"
            ref={exitRef}
          >
            <h2>退出练习？</h2>
            <p>退出后会马上恢复原来的内容，不会改动任何设置。以后随时可以在“设置”里重新看。</p>
            <footer>
              <Btn id="gd-keep" data-first disabled={busy} onClick={() => setAskExit(false)}>
                继续练习
              </Btn>
              <Btn kind="primary" id="gd-leave" disabled={busy} onClick={() => void confirmExit()}>
                退出练习
              </Btn>
            </footer>
          </div>
        </div>
      )}
    </div>,
    document.querySelector('.shell')!,
  );
}
