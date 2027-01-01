import type {
  Card,
  FileV3,
  GiftRule,
  GiftSet,
  Look,
  Option,
  Progress,
  Project,
  Story,
  VoteSet,
  Wire,
} from '../shared/types.ts';
import { LIMITS, defGift, defLook, defProgress, defVote } from '../shared/defaults.ts';
import { clampAff, clampAffRange } from '../shared/aff.ts';

export type ImportedData = {
  story: Story;
  vote?: VoteSet;
  gift?: GiftSet;
  look?: Look;
  progress?: Progress;
};

export type ReadFileResult = {
  title: string;
  kind: 'template' | 'project';
  data: ImportedData;
};

const COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const AVATAR_RE = /^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/]+={0,2}$/;

const ERR_BAD_JSON = '文件打不开，请重新发一次';
const ERR_NOT_STORY = '这不是剧情文件，请换一个';
const ERR_TOO_NEW = '这个文件是新版本做的，请先更新软件';
const ERR_BROKEN = '文件不完整，请重新发一次';
const ERR_TOO_LARGE = '文件太大了，换小一点的试试';

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const isFiniteNum = (v: unknown): v is number =>
  typeof v === 'number' && Number.isFinite(v);

const clampInt = (v: number, min: number, max: number): number => {
  const n = Math.min(max, Math.max(min, Math.round(v)));
  return n === 0 ? 0 : n;
};

const clampNum = (v: number, min: number, max: number): number => {
  const n = Math.min(max, Math.max(min, v));
  return n === 0 ? 0 : n;
};

const truncate = (s: string, max: number): string => {
  if (s.length <= max) return s;
  let end = max;
  // 避免从 UTF-16 代理对中间截断
  if (end > 0) {
    const code = s.charCodeAt(end - 1);
    if (code >= 0xd800 && code <= 0xdbff) end -= 1;
  }
  return s.slice(0, end);
};

const validateColor = (raw: unknown, fallback: string): string =>
  typeof raw === 'string' && COLOR_RE.test(raw) ? raw : fallback;

const validateAvatar = (raw: unknown): string => {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > LIMITS.avatar) return '';
  return AVATAR_RE.test(raw) ? raw : '';
};

const validateGiftIcon = (raw: unknown): string => {
  if (typeof raw !== 'string') return '';
  if (!raw.startsWith('https://') || raw.length > 2048 || /[\s\x00-\x1f\x7f]/.test(raw)) return '';
  try {
    const u = new URL(raw);
    return u.protocol === 'https:' && u.hostname.length > 0 ? raw : '';
  } catch {
    return '';
  }
};

export function validateTitle(raw: unknown): string {
  if (typeof raw !== 'string') throw new Error('标题格式不对');
  return truncate(raw.trim(), LIMITS.title) || '未命名';
}

const cleanWires = (
  rawWires: unknown[],
  cardIds: Set<string>,
  askIds: Set<string>,
): Wire[] => {
  type DraftWire = { rawId: string; from: string; option: 0 | 1; to: string };
  const drafts: DraftWire[] = [];
  const seenEdges = new Set<string>();

  for (const item of rawWires) {
    if (!isRecord(item)) throw new Error('连线格式不对');
    if (typeof item.from !== 'string' || typeof item.to !== 'string') continue;
    if (item.option !== 0 && item.option !== 1) continue;
    if (!askIds.has(item.from) || !cardIds.has(item.to)) continue;
    if (item.from === item.to) continue;
    const key = `${item.from}\0${item.option}\0${item.to}`;
    if (seenEdges.has(key)) continue;
    seenEdges.add(key);
    const rawId = typeof item.id === 'string' ? item.id.trim() : '';
    drafts.push({ rawId, from: item.from, option: item.option, to: item.to });
    if (drafts.length >= LIMITS.wires) break;
  }

  // 先占位所有合法的原有编号，再给缺编号或冲突的连线补号，避免改动已有编号
  const usedIds = new Set<string>();
  const resolvedIds: string[] = drafts.map((d) => {
    if (d.rawId.length > 0 && d.rawId.length <= 60 && !usedIds.has(d.rawId)) {
      usedIds.add(d.rawId);
      return d.rawId;
    }
    return '';
  });

  let seq = 1;
  return drafts.map((d, i) => {
    let id = resolvedIds[i];
    if (!id) {
      while (usedIds.has(`w${seq}`)) seq += 1;
      id = `w${seq}`;
      seq += 1;
      usedIds.add(id);
    }
    return { id, from: d.from, option: d.option, to: d.to };
  });
};

export function validateStory(raw: unknown): Story {
  if (!isRecord(raw)) throw new Error('剧情格式不对');
  if (!isFiniteNum(raw.start)) throw new Error('初始好感格式不对');
  if (!Array.isArray(raw.cards)) throw new Error('卡片列表格式不对');
  if (!Array.isArray(raw.wires)) throw new Error('连线列表格式不对');

  const start = clampInt(raw.start, 0, 100);
  const cards: Card[] = [];
  const cardIds = new Set<string>();
  const askIds = new Set<string>();

  for (const item of raw.cards.slice(0, LIMITS.cards)) {
    if (!isRecord(item)) throw new Error('卡片格式不对');
    if (typeof item.id !== 'string' || item.id.trim().length === 0 || item.id.length > 60) {
      throw new Error('卡片编号不对');
    }
    if (cardIds.has(item.id)) throw new Error('卡片编号重复');
    if (item.kind !== 'ask' && item.kind !== 'end') throw new Error('卡片类型不对');

    const kind = item.kind;
    let when: Card['when'];
    if (kind === 'ask') {
      if (item.when !== 'rise' && item.when !== 'fall') throw new Error('卡片触发条件不对');
      when = item.when;
    } else {
      if (item.when !== 'rise' && item.when !== 'fall' && item.when !== 'now') {
        throw new Error('结局触发条件不对');
      }
      when = item.when;
    }

    let value: number;
    if (when === 'now') {
      value = isFiniteNum(item.value) ? clampInt(item.value, 0, 100) : 0;
    } else {
      if (!isFiniteNum(item.value)) throw new Error('卡片数值不对');
      value = clampInt(item.value, 0, 100);
    }

    const x = isFiniteNum(item.x) ? clampNum(item.x, -100000, 100000) : 0;
    const y = isFiniteNum(item.y) ? clampNum(item.y, -100000, 100000) : 0;

    if (typeof item.title !== 'string') throw new Error('卡片标题不对');
    const title = truncate(item.title, LIMITS.title);

    if (item.note !== undefined && item.note !== null && typeof item.note !== 'string') {
      throw new Error('卡片备注不对');
    }
    const note = typeof item.note === 'string' ? truncate(item.note, LIMITS.note) : '';

    let options: Option[] = [];
    if (kind === 'ask') {
      if (!Array.isArray(item.options) || item.options.length !== 2) {
        throw new Error('卡片选项不完整');
      }
      options = item.options.map((o) => {
        if (!isRecord(o) || typeof o.text !== 'string' || !isFiniteNum(o.delta)) {
          throw new Error('选项内容不对');
        }
        return {
          text: truncate(o.text, LIMITS.option),
          delta: clampInt(o.delta, -100, 100),
        };
      });
    }

    const again = kind === 'ask' ? Boolean(item.again) : false;
    const seconds =
      kind === 'ask' && isFiniteNum(item.seconds) ? clampInt(item.seconds, 0, 3600) : 0;

    cardIds.add(item.id);
    if (kind === 'ask') askIds.add(item.id);
    cards.push({ id: item.id, kind, when, value, x, y, title, note, options, again, seconds });
  }

  const wires = cleanWires(raw.wires, cardIds, askIds);
  return { start, cards, wires };
}

export function validateVote(raw: unknown): VoteSet {
  if (!isRecord(raw)) throw new Error('投票设置格式不对');
  const def = defVote();
  return {
    danmaku: typeof raw.danmaku === 'boolean' ? raw.danmaku : def.danmaku,
    seconds: isFiniteNum(raw.seconds) ? clampInt(raw.seconds, 1, 3600) : def.seconds,
    once: typeof raw.once === 'boolean' ? raw.once : def.once,
    grace: isFiniteNum(raw.grace) ? clampInt(raw.grace, 0, 60) : def.grace,
    tie: isFiniteNum(raw.tie) ? clampInt(raw.tie, 0, 600) : def.tie,
    floor: isFiniteNum(raw.floor) ? clampInt(raw.floor, 0, 10000) : def.floor,
    mini:
      raw.mini === 'start' || raw.mini === 'after' || raw.mini === 'button'
        ? raw.mini
        : def.mini,
    miniAfter: isFiniteNum(raw.miniAfter) ? clampInt(raw.miniAfter, 1, 600) : def.miniAfter,
  };
}

export function validateGift(raw: unknown): GiftSet {
  if (!isRecord(raw)) throw new Error('礼物设置格式不对');
  const def = defGift();

  if (raw.table !== undefined && !Array.isArray(raw.table)) {
    throw new Error('礼物列表格式不对');
  }
  if (raw.other !== undefined && !isRecord(raw.other)) {
    throw new Error('其他礼物设置格式不对');
  }

  const table: GiftRule[] = [];
  const seenIds = new Set<string>();
  if (Array.isArray(raw.table)) {
    for (const item of raw.table) {
      if (table.length >= LIMITS.gifts) break;
      if (!isRecord(item)) throw new Error('礼物条目格式不对');
      if (typeof item.id !== 'string') continue;
      const id = truncate(item.id.trim(), 60);
      if (!id || seenIds.has(id)) continue;
      seenIds.add(id);
      table.push({
        id,
        name: typeof item.name === 'string' ? truncate(item.name, LIMITS.name) : '',
        icon: validateGiftIcon(item.icon),
        price: isFiniteNum(item.price) ? clampNum(item.price, 0, 10_000_000) : 0,
        votes: isFiniteNum(item.votes) ? clampInt(item.votes, 0, 100000) : 0,
        aff: isFiniteNum(item.aff) ? clampAffRange(item.aff, -100, 100) : 0,
      });
    }
  }

  const rawOther = isRecord(raw.other) ? raw.other : {};
  // 0.6.0 及以前每边只有一种，存成一个字符串；现在每边是一串编号。同一种两边都有时算 1 号
  const pick: [string[], string[]] = [[], []];
  if (Array.isArray(raw.pick)) {
    const used = new Set<string>();
    for (const i of [0, 1] as const) {
      const ids: unknown[] = Array.isArray(raw.pick[i]) ? raw.pick[i] : [raw.pick[i]];
      for (const id of ids) {
        if (typeof id !== 'string' || !seenIds.has(id) || used.has(id)) continue;
        used.add(id);
        pick[i].push(id);
      }
    }
  }
  return {
    votes: typeof raw.votes === 'boolean' ? raw.votes : def.votes,
    aff: typeof raw.aff === 'boolean' ? raw.aff : def.aff,
    table,
    other: {
      aff: isFiniteNum(rawOther.aff) ? clampAffRange(rawOther.aff, -100, 100) : def.other.aff,
    },
    pick,
  };
}

export function validateLook(raw: unknown): Look {
  if (!isRecord(raw)) throw new Error('外观设置格式不对');
  const def = defLook();
  return {
    name: typeof raw.name === 'string' ? truncate(raw.name, LIMITS.name) : def.name,
    avatar: validateAvatar(raw.avatar),
    c1: validateColor(raw.c1, def.c1),
    c2: validateColor(raw.c2, def.c2),
    base: isFiniteNum(raw.base) ? clampInt(raw.base, 0, 100) : def.base,
    fill: raw.fill === 'up' || raw.fill === 'right' ? raw.fill : def.fill,
    layout: raw.layout === 'row' || raw.layout === 'column' ? raw.layout : def.layout,
    skin: raw.skin === 'soft' || raw.skin === 'glass' ? raw.skin : def.skin,
    barStyle: raw.barStyle === 'top' || raw.barStyle === 'card' ? raw.barStyle : def.barStyle,
    barColor: validateColor(raw.barColor, def.barColor),
    bar:
      raw.bar === 'left' || raw.bar === 'center' || raw.bar === 'right' || raw.bar === 'off'
        ? raw.bar
        : def.bar,
    place: raw.place === 'middle' || raw.place === 'low' ? raw.place : def.place,
    side: raw.side === 'left' || raw.side === 'right' ? raw.side : def.side,
    scale: isFiniteNum(raw.scale) ? clampInt(raw.scale, 70, 130) : def.scale,
    showQuestion: typeof raw.showQuestion === 'boolean' ? raw.showQuestion : def.showQuestion,
    showEnd: typeof raw.showEnd === 'boolean' ? raw.showEnd : def.showEnd,
    speed:
      raw.speed === 'slow' || raw.speed === 'normal' || raw.speed === 'fast'
        ? raw.speed
        : def.speed,
  };
}

const mapIdList = (
  raw: unknown,
  validIds: Set<string>,
  idMap?: Map<string, string>,
): string[] => {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const mapped = idMap ? idMap.get(item) : item;
    if (!mapped || !validIds.has(mapped) || seen.has(mapped)) continue;
    seen.add(mapped);
    out.push(mapped);
  }
  return out;
};

const validateProgressInternal = (
  raw: unknown,
  story: Story,
  idMap?: Map<string, string>,
): Progress => {
  if (!isRecord(raw)) throw new Error('进度数据格式不对');
  const cardIds = new Set(story.cards.map((c) => c.id));
  const askIds = new Set(story.cards.filter((c) => c.kind === 'ask').map((c) => c.id));
  const endIds = new Set(story.cards.filter((c) => c.kind === 'end').map((c) => c.id));

  const aff = isFiniteNum(raw.aff) ? clampAff(raw.aff) : story.start;
  const wait = mapIdList(raw.wait, cardIds, idMap);
  const done = mapIdList(raw.done, cardIds, idMap);
  const asked2 = mapIdList(raw.asked2, askIds, idMap);

  const path: Progress['path'] = [];
  if (Array.isArray(raw.path)) {
    for (const item of raw.path) {
      if (path.length >= LIMITS.cards * 2) break;
      if (!isRecord(item)) continue;
      if (typeof item.card !== 'string' || (item.option !== 0 && item.option !== 1)) continue;
      const mapped = idMap ? idMap.get(item.card) : item.card;
      if (!mapped || !askIds.has(mapped)) continue;
      path.push({ card: mapped, option: item.option });
    }
  }

  let over = '';
  if (typeof raw.over === 'string') {
    const mapped = idMap ? idMap.get(raw.over) : raw.over;
    if (mapped && endIds.has(mapped)) over = mapped;
  }

  return { aff, wait, done, asked2, path, over };
};

export function validateProgress(raw: unknown, story: Story): Progress {
  return validateProgressInternal(raw, story);
}

const renumberStory = (story: Story): { story: Story; idMap: Map<string, string> } => {
  const idMap = new Map<string, string>();
  const cards: Card[] = story.cards.map((c, idx) => {
    const id = `c${idx + 1}`;
    idMap.set(c.id, id);
    return {
      ...c,
      id,
      options: c.options.map((o) => ({ text: o.text, delta: o.delta })),
    };
  });
  const wires: Wire[] = story.wires.map((w, idx) => ({
    id: `w${idx + 1}`,
    from: idMap.get(w.from)!,
    option: w.option,
    to: idMap.get(w.to)!,
  }));
  return { story: { start: story.start, cards, wires }, idMap };
};

const formatDate = (d: Date): string => {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
};

const safeFilename = (title: string): string => {
  const cleaned = title
    .replace(/[<>:"/\\|?*\x00-\x1f\x7f]/g, '')
    .trim()
    .replace(/^\.+|\.+$/g, '')
    .trim();
  return cleaned || '剧情';
};

export function exportFile(
  p: Project,
  kind: 'template' | 'project',
): { name: string; text: string } {
  // 逐项挑出需要导出的字段，避免把直播间号、登录信息或多余属性带出去
  const file: FileV3 = {
    format: 'affection-timeline',
    version: 3,
    kind,
    title: p.title,
    start: p.story.start,
    cards: p.story.cards.map((c) => ({
      id: c.id,
      kind: c.kind,
      when: c.when,
      value: c.value,
      x: c.x,
      y: c.y,
      title: c.title,
      note: kind === 'template' ? '' : c.note,
      options: c.options.map((o) => ({ text: o.text, delta: o.delta })),
      again: c.again,
      seconds: c.seconds,
    })),
    wires: p.story.wires.map((w) => ({
      id: w.id,
      from: w.from,
      option: w.option,
      to: w.to,
    })),
  };

  if (kind === 'project') {
    file.vote = {
      danmaku: p.vote.danmaku,
      seconds: p.vote.seconds,
      once: p.vote.once,
      grace: p.vote.grace,
      tie: p.vote.tie,
      floor: p.vote.floor,
      mini: p.vote.mini,
      miniAfter: p.vote.miniAfter,
    };
    file.gift = {
      votes: p.gift.votes,
      aff: p.gift.aff,
      table: p.gift.table.map((g) => ({
        id: g.id,
        name: g.name,
        icon: g.icon,
        price: g.price,
        votes: g.votes,
        aff: g.aff,
      })),
      other: { aff: p.gift.other.aff },
      pick: [[...p.gift.pick[0]], [...p.gift.pick[1]]],
    };
    file.look = {
      name: p.look.name,
      avatar: p.look.avatar,
      c1: p.look.c1,
      c2: p.look.c2,
      base: p.look.base,
      fill: p.look.fill,
      layout: p.look.layout,
      skin: p.look.skin,
      barStyle: p.look.barStyle,
      barColor: p.look.barColor,
      bar: p.look.bar,
      place: p.look.place,
      side: p.look.side,
      scale: p.look.scale,
      showQuestion: p.look.showQuestion,
      showEnd: p.look.showEnd,
      speed: p.look.speed,
    };
    file.progress = {
      aff: p.progress.aff,
      wait: [...p.progress.wait],
      done: [...p.progress.done],
      asked2: [...p.progress.asked2],
      path: p.progress.path.map((item) => ({ card: item.card, option: item.option })),
      over: p.progress.over,
    };
  }

  const label = kind === 'template' ? '模板' : '工程';
  const name = `${safeFilename(p.title)}-${label}-${formatDate(new Date())}.json`;
  return { name, text: JSON.stringify(file, null, 1) };
}

const parseV3 = (raw: Record<string, unknown>, title: string, kind: 'template' | 'project'): ReadFileResult => {
  const checkedStory = validateStory({
    start: raw.start,
    cards: raw.cards,
    wires: raw.wires,
  });
  const { story, idMap } = renumberStory(checkedStory);

  if (kind === 'template') {
    return { title, kind, data: { story } };
  }

  const vote = raw.vote !== undefined ? validateVote(raw.vote) : defVote();
  const gift = raw.gift !== undefined ? validateGift(raw.gift) : defGift();
  const look = raw.look !== undefined ? validateLook(raw.look) : defLook();
  const progress =
    raw.progress !== undefined
      ? validateProgressInternal(raw.progress, story, idMap)
      : defProgress(story.start);

  return { title, kind, data: { story, vote, gift, look, progress } };
};

const convertV2Look = (raw: unknown): Look => {
  if (!isRecord(raw)) throw new Error('外观设置格式不对');
  const def = defLook();
  return {
    ...def,
    name: typeof raw.name === 'string' ? truncate(raw.name, LIMITS.name) : def.name,
    avatar: validateAvatar(raw.avatar),
    showQuestion: typeof raw.showQuestion === 'boolean' ? raw.showQuestion : def.showQuestion,
    place: typeof raw.lowOptions === 'boolean' ? (raw.lowOptions ? 'low' : 'middle') : def.place,
  };
};

const parseV2 = (raw: Record<string, unknown>, title: string, kind: 'template' | 'project'): ReadFileResult => {
  if (!Array.isArray(raw.cards)) throw new Error('卡片列表格式不对');

  let startValue: number | undefined = isFiniteNum(raw.start) ? clampInt(raw.start, 0, 100) : undefined;
  const startTargets: string[] = [];
  const rawCards: unknown[] = [];
  const rawWires: unknown[] = [];
  const seenOldIds = new Set<string>();

  for (const item of raw.cards) {
    if (!isRecord(item)) throw new Error('卡片格式不对');
    if (typeof item.id !== 'string' || item.id.trim().length === 0 || item.id.length > 60) {
      throw new Error('卡片编号不对');
    }
    if (seenOldIds.has(item.id)) throw new Error('卡片编号重复');
    seenOldIds.add(item.id);

    if (item.kind === 'start') {
      if (startValue === undefined && isFiniteNum(item.value)) {
        startValue = clampInt(item.value, 0, 100);
      }
      if (Array.isArray(item.options)) {
        for (const opt of item.options) {
          if (isRecord(opt) && Array.isArray(opt.next)) {
            for (const target of opt.next) {
              if (typeof target === 'string') startTargets.push(target);
            }
          }
        }
      }
      continue;
    }

    if (item.kind === 'question') {
      if (!Array.isArray(item.options) || item.options.length !== 2) {
        throw new Error('卡片选项不完整');
      }
      const options: unknown[] = [];
      for (let optIdx = 0; optIdx < 2; optIdx += 1) {
        const opt = item.options[optIdx];
        if (!isRecord(opt)) throw new Error('选项内容不对');
        options.push({ text: opt.text, delta: opt.delta });
        if (Array.isArray(opt.next)) {
          for (const target of opt.next) {
            if (typeof target === 'string') {
              rawWires.push({ from: item.id, option: optIdx, to: target });
            }
          }
        }
      }
      rawCards.push({
        id: item.id,
        kind: 'ask',
        when: item.trigger,
        value: item.value,
        x: isFiniteNum(item.x) ? item.x : 0,
        y: isFiniteNum(item.y) ? item.y : 0,
        title: item.title,
        note: item.note ?? '',
        options,
        again: Boolean(item.askAgain),
        seconds: isFiniteNum(item.seconds) ? item.seconds : 0,
      });
      continue;
    }

    if (item.kind === 'ending') {
      rawCards.push({
        id: item.id,
        kind: 'end',
        when: item.trigger,
        value: item.value,
        x: isFiniteNum(item.x) ? item.x : 0,
        y: isFiniteNum(item.y) ? item.y : 0,
        title: item.title,
        note: item.note ?? '',
        options: [],
        again: false,
        seconds: 0,
      });
      continue;
    }

    throw new Error('卡片类型不对');
  }

  const checkedStory = validateStory({
    start: startValue ?? 0,
    cards: rawCards,
    wires: rawWires,
  });
  const { story, idMap } = renumberStory(checkedStory);

  // 旧版 start 指向的卡片如果还有别的线接进来，在新版里不会自动算自由卡片，需要放进 wait
  const hasIncoming = new Set(story.wires.map((w) => w.to));
  const startWait: string[] = [];
  const seenWait = new Set<string>();
  for (const oldTarget of startTargets) {
    const mapped = idMap.get(oldTarget);
    if (!mapped || !hasIncoming.has(mapped) || seenWait.has(mapped)) continue;
    seenWait.add(mapped);
    startWait.push(mapped);
  }

  if (kind === 'template') {
    const data: ImportedData = { story };
    if (startWait.length > 0) {
      const progress = defProgress(story.start);
      progress.wait = startWait;
      data.progress = progress;
    }
    return { title, kind, data };
  }

  const look = raw.look !== undefined ? convertV2Look(raw.look) : defLook();
  const progress = defProgress(story.start);
  progress.wait = startWait;

  if (raw.progress !== undefined) {
    if (!isRecord(raw.progress)) throw new Error('进度数据格式不对');
    const askIds = new Set(story.cards.filter((c) => c.kind === 'ask').map((c) => c.id));
    const endIds = new Set(story.cards.filter((c) => c.kind === 'end').map((c) => c.id));

    if (isFiniteNum(raw.progress.aff)) {
      progress.aff = clampAff(raw.progress.aff);
    }
    if (Array.isArray(raw.progress.path)) {
      const doneSet = new Set<string>();
      const asked2Set = new Set<string>();
      for (const entry of raw.progress.path) {
        if (progress.path.length >= LIMITS.cards * 2) break;
        if (!Array.isArray(entry) || entry.length < 2) continue;
        const [oldId, opt] = entry;
        if (typeof oldId !== 'string' || (opt !== 0 && opt !== 1)) continue;
        const mapped = idMap.get(oldId);
        if (!mapped || !askIds.has(mapped)) continue;
        progress.path.push({ card: mapped, option: opt });
        if (doneSet.has(mapped)) asked2Set.add(mapped);
        else doneSet.add(mapped);
      }
      progress.done = [...doneSet];
      progress.asked2 = [...asked2Set];
    }
    if (typeof raw.progress.over === 'string') {
      const mapped = idMap.get(raw.progress.over);
      if (mapped && endIds.has(mapped)) progress.over = mapped;
    }
  }

  return {
    title,
    kind,
    data: {
      story,
      vote: defVote(),
      gift: defGift(),
      look,
      progress,
    },
  };
};

export function readFile(text: string): ReadFileResult {
  if (typeof text !== 'string') throw new Error(ERR_BAD_JSON);
  if (Buffer.byteLength(text, 'utf8') > LIMITS.file) throw new Error(ERR_TOO_LARGE);

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error(ERR_BAD_JSON);
  }

  if (!isRecord(parsed) || parsed.format !== 'affection-timeline') {
    throw new Error(ERR_NOT_STORY);
  }

  if (isFiniteNum(parsed.version) && parsed.version > 3) {
    throw new Error(ERR_TOO_NEW);
  }
  if (parsed.version !== 2 && parsed.version !== 3) {
    throw new Error(ERR_BROKEN);
  }

  if (parsed.kind !== 'template' && parsed.kind !== 'project') {
    throw new Error(ERR_BROKEN);
  }
  if (typeof parsed.title !== 'string') {
    throw new Error(ERR_BROKEN);
  }
  const title = validateTitle(parsed.title);

  try {
    return parsed.version === 3
      ? parseV3(parsed, title, parsed.kind)
      : parseV2(parsed, title, parsed.kind);
  } catch {
    throw new Error(ERR_BROKEN);
  }
}
