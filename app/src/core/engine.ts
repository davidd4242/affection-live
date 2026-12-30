import type {Clock, CreateEngine, Engine, EngineEvents, LiveEvent} from './api.ts';
import {defGift, defLook, defProgress, defVote, LIMITS, TIMING} from '../shared/defaults.ts';
import type {
  Card,
  Fx,
  GiftRule,
  Log,
  Next,
  OverlayGift,
  OverlayState,
  Phase,
  Progress,
  Project,
  Run,
  Side,
  VoteRun,
} from '../shared/types.ts';
import {lookupGiftRule, parseVote, Tally, TidCache} from './tally.ts';

const THROTTLE_MS = 100;
const UNDO_LIMIT = 100;
const AFFECT_MERGE_MS = 800;
const GIFT_FX_LIMIT = 8;
const GIFT_FX_WINDOW = 1000;

type Watch = {
  armed: boolean;
  base: number;
  when: Card['when'];
};

type ActiveVote = {
  card: string;
  phase: Phase;
  tally: Tally;
  left: number;
  total: number;
  running: boolean;
  at: number;
  paused: '' | 'user' | 'offline';
  why: '' | 'tie' | 'none';
  winner: Side;
  small: boolean;
  tieExtended: boolean;
  resultApplied: boolean;
  /** 投票期间主播用 goto 指定的下一张，本次结果生效时优先保留 */
  gotoTarget: string | null;
};

type Throttle = {
  trigger(): void;
  flush(): void;
  cancel(): void;
  reset(): void;
};

function createThrottle(clock: Clock, intervalMs: number, emit: () => void): Throttle {
  let lastEmit = -Infinity;
  let timer: unknown = null;
  let dirty = false;

  const cancel = () => {
    if (timer !== null) {
      clock.clearTimeout(timer);
      timer = null;
    }
    dirty = false;
  };

  return {
    trigger() {
      const now = clock.now();
      if (timer === null && now - lastEmit >= intervalMs) {
        lastEmit = now;
        dirty = false;
        emit();
        return;
      }
      dirty = true;
      if (timer === null) {
        const wait = Math.max(0, intervalMs - (now - lastEmit));
        timer = clock.setTimeout(() => {
          timer = null;
          if (!dirty) return;
          dirty = false;
          lastEmit = clock.now();
          emit();
        }, wait);
      }
    },
    flush() {
      cancel();
      lastEmit = clock.now();
      emit();
    },
    cancel,
    reset() {
      cancel();
      lastEmit = -Infinity;
    },
  };
}

function clampAff(v: number): number {
  return Math.max(0, Math.min(100, Math.round(v)));
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function cloneProgress(p: Progress): Progress {
  return {
    aff: p.aff,
    wait: [...p.wait],
    done: [...p.done],
    asked2: [...p.asked2],
    path: p.path.map(step => ({card: step.card, option: step.option})),
    over: p.over,
  };
}

function sameList(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function progressEqual(a: Progress, b: Progress): boolean {
  if (a.aff !== b.aff || a.over !== b.over) return false;
  if (!sameList(a.wait, b.wait) || !sameList(a.done, b.done) || !sameList(a.asked2, b.asked2)) {
    return false;
  }
  if (a.path.length !== b.path.length) return false;
  for (let i = 0; i < a.path.length; i += 1) {
    if (a.path[i].card !== b.path[i].card || a.path[i].option !== b.path[i].option) return false;
  }
  return true;
}

function emptyProject(): Project {
  return {
    id: '',
    title: '',
    updated: 0,
    story: {start: 0, cards: [], wires: []},
    vote: defVote(),
    gift: defGift(),
    look: defLook(),
    progress: defProgress(0),
  };
}

function inTriggerZone(card: Card, aff: number): boolean {
  if (card.when === 'rise') return aff >= card.value;
  if (card.when === 'fall') return aff <= card.value;
  return true;
}

function compareTriggered(a: Card, b: Card, dir: number, waitSet: Set<string>): number {
  // 同组有其他满足条件时，now 结局后弹
  const aNow = a.when === 'now' ? 1 : 0;
  const bNow = b.when === 'now' ? 1 : 0;
  if (aNow !== bNow) return aNow - bNow;
  if (a.when !== b.when) {
    if (dir < 0) return a.when === 'fall' ? -1 : 1;
    return a.when === 'rise' ? -1 : 1;
  }
  if (a.when === 'fall' && a.value !== b.value) return b.value - a.value;
  if (a.when === 'rise' && a.value !== b.value) return a.value - b.value;
  const aWait = waitSet.has(a.id) ? 0 : 1;
  const bWait = waitSet.has(b.id) ? 0 : 1;
  return aWait - bWait;
}

export const createEngine: CreateEngine = (events: EngineEvents, clock: Clock): Engine => {
  let project: Project = emptyProject();
  let progress: Progress = defProgress(0);
  let cardMap = new Map<string, Card>();
  let incomingSet = new Set<string>();
  let giftMap = new Map<string, GiftRule>();

  let runOn = false;
  let startedOnce = false;
  let roomOnline = true;
  let disposed = false;

  let vote: ActiveVote | null = null;
  let phaseTimer: unknown = null;
  let resultAffTimer: unknown = null;
  let miniTimer: unknown = null;
  let gapTimer: unknown = null;
  let inGap = false;

  let watchMap = new Map<string, Watch>();
  let dueQueue: string[] = [];
  let lastDir = 0;

  let undoStack: Progress[] = [];
  let lastAffectAt = -Infinity;
  let lastUndoWasAffect = false;

  let logs: Log[] = [];
  let pendingLogs: Log[] = [];
  let nextLogId = 1;

  const tidCache = new TidCache(5000);

  // 礼物 fx 滑动窗口：每秒最多 8 个，超出按边合并
  let giftFxTimes: number[] = [];
  let pendingGiftFx: [null | {votes: number; text: string}, null | {votes: number; text: string}] = [null, null];
  let giftFxTimer: unknown = null;

  const rebuildIndexes = () => {
    cardMap = new Map();
    for (const c of project.story.cards) cardMap.set(c.id, c);

    incomingSet = new Set();
    for (const w of project.story.wires) {
      if (cardMap.has(w.from) && cardMap.has(w.to)) incomingSet.add(w.to);
    }

    giftMap = new Map();
    for (const rule of project.gift.table) {
      if (rule.id) giftMap.set(rule.id, rule);
    }
  };

  const clearVoteTimers = () => {
    if (phaseTimer !== null) {
      clock.clearTimeout(phaseTimer);
      phaseTimer = null;
    }
    if (resultAffTimer !== null) {
      clock.clearTimeout(resultAffTimer);
      resultAffTimer = null;
    }
  };

  const clearMiniTimer = () => {
    if (miniTimer !== null) {
      clock.clearTimeout(miniTimer);
      miniTimer = null;
    }
  };

  const clearGapTimer = () => {
    if (gapTimer !== null) {
      clock.clearTimeout(gapTimer);
      gapTimer = null;
    }
    inGap = false;
  };

  const startGap = () => {
    clearGapTimer();
    inGap = true;
    gapTimer = clock.setTimeout(() => {
      gapTimer = null;
      inGap = false;
      checkTriggers();
    }, TIMING.gap);
  };

  const logOfflinePause = () => {
    pushLog({
      who: '',
      kind: 'sys',
      text: '弹幕断开了，倒计时先停住',
      side: 0,
      votes: 0,
      aff: 0,
      tag: '',
      sim: false,
    }, true);
  };

  const clearGiftFxPending = () => {
    if (giftFxTimer !== null) {
      clock.clearTimeout(giftFxTimer);
      giftFxTimer = null;
    }
    pendingGiftFx = [null, null];
  };

  const buildVoteRun = (now: number): VoteRun | null => {
    if (!vote) return null;
    const left = vote.running ? Math.max(0, vote.left - (now - vote.at)) : vote.left;
    const at = vote.running ? now : vote.at;
    return {
      card: vote.card,
      phase: vote.phase,
      votes: vote.tally.votes,
      people: vote.tally.people,
      held: vote.tally.held,
      left,
      total: vote.total,
      running: vote.running,
      at,
      paused: vote.paused,
      why: vote.why,
      winner: vote.winner,
      small: vote.small,
    };
  };

  const getWaitingCards = (excludeVoting: boolean): {cards: Card[]; waitSet: Set<string>} => {
    const waitSet = new Set(progress.wait);
    if (progress.over) return {cards: [], waitSet};

    const doneSet = new Set(progress.done);
    const asked2Set = new Set(progress.asked2);
    const cards: Card[] = [];

    for (const c of project.story.cards) {
      if (excludeVoting && vote && c.id === vote.card) continue;
      const inWait = waitSet.has(c.id);
      const isFree = !incomingSet.has(c.id);
      const unpoppedFree = isFree && !doneSet.has(c.id) && !(c.kind === 'end' && c.when === 'now');
      const waitingAgain = c.kind === 'ask' && c.again && doneSet.has(c.id) && !asked2Set.has(c.id);
      if (inWait || unpoppedFree || waitingAgain) cards.push(c);
    }
    return {cards, waitSet};
  };

  const computeNext = (): Next[] => {
    if (progress.over) return [];
    const {cards, waitSet} = getWaitingCards(true);
    const dueSet = new Set(dueQueue);
    const aff = progress.aff;

    const items = cards.map((card, index) => {
      const w = watchMap.get(card.id);
      const inWait = waitSet.has(card.id);
      const free = !incomingSet.has(card.id);

      let need = 0;
      let prog = 1;
      if (card.when === 'rise') {
        need = Math.max(0, card.value - aff);
        const base = w ? w.base : aff;
        if (base >= card.value) prog = w && w.armed ? 1 : 0;
        else prog = clamp01((aff - base) / (card.value - base));
      } else if (card.when === 'fall') {
        need = Math.max(0, aff - card.value);
        const base = w ? w.base : aff;
        if (base <= card.value) prog = w && w.armed ? 1 : 0;
        else prog = clamp01((base - aff) / (base - card.value));
      }

      const satisfied = Boolean(w && w.armed && inTriggerZone(card, aff));
      const due = dueSet.has(card.id) || satisfied;

      return {
        next: {card: card.id, need, progress: prog, due, free} satisfies Next,
        inWait,
        index,
      };
    });

    items.sort((a, b) => {
      if (a.next.due !== b.next.due) return a.next.due ? -1 : 1;
      if (a.inWait !== b.inWait) return a.inWait ? -1 : 1;
      if (a.next.need !== b.next.need) return a.next.need - b.next.need;
      return a.index - b.index;
    });

    return items.map(x => x.next);
  };

  const buildRun = (): Run => ({
    on: runOn,
    aff: progress.aff,
    vote: buildVoteRun(clock.now()),
    next: computeNext(),
    done: [...progress.done],
    path: progress.path.map(step => ({card: step.card, option: step.option})),
    over: progress.over,
    canUndo: undoStack.length > 0,
  });

  const resolveOverlayGift = (id: string): OverlayGift | null => {
    if (!project.gift.votes || !id) return null;
    const rule = giftMap.get(id);
    if (!rule || rule.votes <= 0) return null;
    return {name: rule.name, icon: rule.icon};
  };

  const buildOverlay = (): OverlayState => {
    const v = buildVoteRun(clock.now());
    let overlayVote: OverlayState['vote'] = null;
    if (v) {
      const card = cardMap.get(v.card);
      overlayVote = {
        phase: v.phase,
        votes: v.votes,
        left: v.left,
        total: v.total,
        running: v.running,
        at: v.at,
        paused: v.paused,
        winner: v.winner,
        small: v.small && (v.phase === 'ask' || v.phase === 'vote'),
        question: card ? card.title : '',
        options: card && card.options.length >= 2 ? [card.options[0].text, card.options[1].text] : ['', ''],
        gifts: [
          resolveOverlayGift(project.gift.pick[0]),
          resolveOverlayGift(project.gift.pick[1]),
        ],
        chat: project.vote.danmaku,
      };
    }
    const endCard = progress.over ? cardMap.get(progress.over) : undefined;
    const ending = progress.over && project.look.showEnd && endCard ? endCard.title : '';
    return {
      look: {...project.look},
      aff: progress.aff,
      floor: project.vote.floor,
      vote: overlayVote,
      ending,
    };
  };

  const runThrottle = createThrottle(clock, THROTTLE_MS, () => {
    if (!disposed) events.run(buildRun());
  });
  const overlayThrottle = createThrottle(clock, THROTTLE_MS, () => {
    if (!disposed) events.overlay(buildOverlay());
  });
  const logThrottle = createThrottle(clock, THROTTLE_MS, () => {
    if (disposed || pendingLogs.length === 0) return;
    const batch = (pendingLogs.length > LIMITS.log ? pendingLogs.slice(-LIMITS.log) : pendingLogs).reverse();
    pendingLogs = [];
    events.log(batch, false);
  });

  const emitProgress = () => {
    if (!disposed) events.progress(cloneProgress(progress));
  };

  const emitFxImmediate = (fx: Fx) => {
    if (!disposed) events.fx(fx);
  };

  const pruneGiftFx = (now: number) => {
    while (giftFxTimes.length > 0 && now - giftFxTimes[0] >= GIFT_FX_WINDOW) {
      giftFxTimes.shift();
    }
  };

  const scheduleGiftFxFlush = (now: number) => {
    if (giftFxTimer !== null) return;
    const delay = giftFxTimes.length > 0 ? Math.max(1, GIFT_FX_WINDOW - (now - giftFxTimes[0])) : 0;
    giftFxTimer = clock.setTimeout(() => {
      giftFxTimer = null;
      flushGiftFx();
    }, delay);
  };

  const flushGiftFx = () => {
    if (disposed) return;
    const now = clock.now();
    pruneGiftFx(now);
    for (let i = 0; i < 2; i += 1) {
      const item = pendingGiftFx[i];
      if (item && giftFxTimes.length < GIFT_FX_LIMIT) {
        pendingGiftFx[i] = null;
        giftFxTimes.push(now);
        events.fx({type: 'gift', side: (i + 1) as 1 | 2, votes: item.votes, text: item.text});
      }
    }
    if (pendingGiftFx[0] || pendingGiftFx[1]) {
      scheduleGiftFxFlush(now);
    }
  };

  const emitGiftFx = (side: 1 | 2, votes: number, text: string) => {
    if (disposed || votes <= 0) return;
    const now = clock.now();
    pruneGiftFx(now);
    if (giftFxTimes.length < GIFT_FX_LIMIT && !pendingGiftFx[0] && !pendingGiftFx[1]) {
      giftFxTimes.push(now);
      events.fx({type: 'gift', side, votes, text});
      return;
    }
    const slot = side - 1;
    const prev = pendingGiftFx[slot];
    if (!prev) {
      pendingGiftFx[slot] = {votes, text};
    } else {
      prev.votes += votes;
      prev.text = '礼物';
    }
    scheduleGiftFxFlush(now);
  };

  const pushLog = (entry: Omit<Log, 'id' | 'at'>, immediate = false) => {
    const item: Log = {id: nextLogId++, at: clock.now(), ...entry};
    logs.push(item);
    if (logs.length > LIMITS.log * 2) {
      logs = logs.slice(-LIMITS.log);
    }
    pendingLogs.push(item);
    if (immediate) logThrottle.flush();
    else logThrottle.trigger();
  };

  const emitState = (immediate: boolean) => {
    if (immediate) {
      runThrottle.flush();
      overlayThrottle.flush();
    } else {
      runThrottle.trigger();
      overlayThrottle.trigger();
    }
  };

  const pushUndo = (isAffect: boolean, dedupTop = false) => {
    const now = clock.now();
    if (isAffect && lastUndoWasAffect && now - lastAffectAt <= AFFECT_MERGE_MS && undoStack.length > 0) {
      lastAffectAt = now;
      return;
    }
    if (dedupTop && undoStack.length > 0 && progressEqual(undoStack[undoStack.length - 1], progress)) {
      lastUndoWasAffect = false;
      return;
    }
    undoStack.push(cloneProgress(progress));
    if (undoStack.length > UNDO_LIMIT) undoStack.shift();
    lastUndoWasAffect = isAffect;
    if (isAffect) lastAffectAt = now;
  };

  const createWatchForCard = (card: Card, startAff: number, suppressIfInZone: boolean, isFreeUnstarted: boolean): Watch => {
    if (card.when === 'now') {
      return {armed: !suppressIfInZone, base: startAff, when: 'now'};
    }
    if (card.when === 'rise') {
      return {armed: suppressIfInZone ? startAff < card.value : true, base: startAff, when: 'rise'};
    }
    // fall：自由卡片在首次开播前还不算开始等
    if (isFreeUnstarted) {
      return {armed: false, base: startAff, when: 'fall'};
    }
    return {armed: startAff > card.value, base: startAff, when: 'fall'};
  };

  const initAllWatches = (suppressAll: boolean) => {
    watchMap = new Map();
    const {cards, waitSet} = getWaitingCards(false);
    const doneSet = new Set(progress.done);
    const aff = progress.aff;

    for (const c of cards) {
      const inWait = waitSet.has(c.id);
      const isAgain = !inWait && doneSet.has(c.id);
      const suppress = suppressAll || isAgain;
      const isFreeUnstarted = !inWait && !isAgain && !startedOnce;
      watchMap.set(c.id, createWatchForCard(c, aff, suppress, isFreeUnstarted));
    }
  };

  const syncWatchesWithWaiting = () => {
    const {cards, waitSet} = getWaitingCards(false);
    const doneSet = new Set(progress.done);
    const validIds = new Set(cards.map(c => c.id));
    const aff = progress.aff;

    for (const id of watchMap.keys()) {
      if (!validIds.has(id)) watchMap.delete(id);
    }
    for (const c of cards) {
      const prev = watchMap.get(c.id);
      if (!prev || prev.when !== c.when) {
        const inWait = waitSet.has(c.id);
        const isAgain = !inWait && doneSet.has(c.id);
        const isFreeUnstarted = !inWait && !isAgain && !startedOnce;
        watchMap.set(c.id, createWatchForCard(c, aff, isAgain, isFreeUnstarted));
      }
    }
    dueQueue = dueQueue.filter(id => validIds.has(id));
  };

  const updateWatchesForAff = (aff: number) => {
    const {cards, waitSet} = getWaitingCards(false);
    const doneSet = new Set(progress.done);

    for (const c of cards) {
      if (vote && !vote.resultApplied && c.id === vote.card) continue;
      const w = watchMap.get(c.id);
      if (!w) continue;
      const inWait = waitSet.has(c.id);
      const isFreeUnstarted = !inWait && !doneSet.has(c.id) && !startedOnce;

      if (c.when === 'rise') {
        if (aff < c.value) {
          w.armed = true;
          if (aff < w.base) w.base = aff;
        }
      } else if (c.when === 'fall') {
        if (aff > c.value) {
          if (!isFreeUnstarted) w.armed = true;
          if (aff > w.base) w.base = aff;
        }
      }
    }
  };

  const suppressCardAfterHide = (cardId: string) => {
    const card = cardMap.get(cardId);
    if (!card) return;
    dueQueue = dueQueue.filter(id => id !== cardId);
    const aff = progress.aff;
    if (card.when === 'rise') {
      watchMap.set(cardId, {armed: aff < card.value, base: aff, when: 'rise'});
    } else if (card.when === 'fall') {
      watchMap.set(cardId, {armed: aff > card.value, base: aff, when: 'fall'});
    }
  };

  const triggerEnding = (card: Card) => {
    progress.over = card.id;
    if (!progress.done.includes(card.id)) progress.done.push(card.id);
    if (progress.wait.includes(card.id)) {
      progress.wait = progress.wait.filter(id => id !== card.id);
    }
    dueQueue = [];
    watchMap.clear();
    emitProgress();
    emitState(true);
  };

  const startAskPhase = (card: Card) => {
    clearVoteTimers();
    clearMiniTimer();
    clearGapTimer();
    const voteSec = card.seconds > 0 ? card.seconds : project.vote.seconds;
    const voteMs = Math.max(0, voteSec) * 1000;
    const now = clock.now();

    vote = {
      card: card.id,
      phase: 'ask',
      tally: new Tally(project.vote.once),
      left: voteMs,
      total: voteMs,
      running: false,
      at: now,
      paused: '',
      why: '',
      winner: 0,
      small: project.vote.mini === 'start',
      tieExtended: false,
      resultApplied: false,
      gotoTarget: null,
    };

    emitState(true);
    phaseTimer = clock.setTimeout(() => {
      phaseTimer = null;
      if (vote && vote.phase === 'ask') {
        enterVote(vote.left, false);
      }
    }, TIMING.ask);

    if (project.vote.mini === 'after') {
      const miniMs = Math.max(0, project.vote.miniAfter) * 1000;
      miniTimer = clock.setTimeout(() => {
        miniTimer = null;
        if (disposed || !vote) return;
        if (vote.phase !== 'ask' && vote.phase !== 'vote') return;
        if (vote.small) return;
        vote.small = true;
        emitState(true);
      }, miniMs);
    }
  };

  const enterVote = (durationMs: number, resetTotal: boolean) => {
    if (disposed || !vote) return;
    clearVoteTimers();
    const now = clock.now();
    vote.phase = 'vote';
    vote.left = durationMs;
    if (resetTotal) vote.total = durationMs;
    vote.at = now;
    vote.why = '';

    // 断线期间新进入 vote（新弹、平票加时、count 加秒）直接以 offline 暂停
    if (!roomOnline) {
      vote.running = false;
      vote.paused = 'offline';
      logOfflinePause();
      emitState(true);
      return;
    }

    vote.running = true;
    vote.paused = '';
    emitState(true);
    phaseTimer = clock.setTimeout(() => {
      phaseTimer = null;
      onVoteTimeout();
    }, vote.left);
  };

  const onVoteTimeout = () => {
    if (disposed || !vote || vote.phase !== 'vote') return;
    const graceMs = Math.max(0, project.vote.grace) * 1000;
    if (graceMs === 0) {
      settleVote(true);
      return;
    }
    vote.phase = 'count';
    vote.left = 0;
    vote.running = false;
    vote.paused = '';
    vote.at = clock.now();

    emitState(true);
    phaseTimer = clock.setTimeout(() => {
      phaseTimer = null;
      settleVote(true);
    }, graceMs);
  };

  const settleVote = (allowTieOvertime: boolean) => {
    if (disposed || !vote) return;
    const [v1, v2] = vote.tally.votes;
    if (v1 > v2) {
      enterResultPhase(1);
      return;
    }
    if (v2 > v1) {
      enterResultPhase(2);
      return;
    }
    if (v1 === 0 && v2 === 0) {
      enterChoosePhase('none');
      return;
    }
    // 平票：未加时且 tie > 0 时回到 vote 加时一次，保留票数
    if (allowTieOvertime && !vote.tieExtended && project.vote.tie > 0) {
      const tieMs = project.vote.tie * 1000;
      vote.tieExtended = true;
      enterVote(tieMs, true);
      return;
    }
    enterChoosePhase('tie');
  };

  const enterChoosePhase = (why: 'tie' | 'none') => {
    if (disposed || !vote) return;
    clearVoteTimers();
    vote.phase = 'choose';
    vote.left = 0;
    vote.running = false;
    vote.paused = '';
    vote.why = why;
    vote.winner = 0;
    vote.at = clock.now();
    emitState(true);
  };

  const enterResultPhase = (winner: 1 | 2) => {
    if (disposed || !vote) return;
    clearVoteTimers();
    vote.phase = 'result';
    vote.left = 0;
    vote.running = false;
    vote.paused = '';
    vote.why = '';
    vote.winner = winner;
    vote.at = clock.now();

    emitState(true);

    resultAffTimer = clock.setTimeout(() => {
      resultAffTimer = null;
      applyVoteResult();
    }, TIMING.resultAff);

    phaseTimer = clock.setTimeout(() => {
      phaseTimer = null;
      finishResultPhase();
    }, TIMING.result);
  };

  const applyVoteResult = () => {
    if (disposed || !vote || vote.phase !== 'result' || vote.resultApplied) return;
    const card = cardMap.get(vote.card);
    if (!card || card.kind !== 'ask' || vote.winner === 0) return;

    const optionIdx = (vote.winner - 1) as 0 | 1;
    const opt = card.options[optionIdx];
    const delta = opt ? opt.delta : 0;

    pushUndo(false, true);
    vote.resultApplied = true;

    const preAff = progress.aff;
    const postAff = clampAff(preAff + delta);
    progress.aff = postAff;
    if (postAff > preAff) lastDir = 1;
    else if (postAff < preAff) lastDir = -1;

    progress.path.push({card: card.id, option: optionIdx});
    if (progress.done.includes(card.id)) {
      if (card.again && !progress.asked2.includes(card.id)) {
        progress.asked2.push(card.id);
      }
    } else {
      progress.done.push(card.id);
    }

    const gotoId = vote.gotoTarget;
    vote.gotoTarget = null;

    if (gotoId !== null) {
      // 投票期间主播手动 goto 指定的卡片优先于本次选项连线，只管这一次
      progress.wait = cardMap.has(gotoId) ? [gotoId] : [];
      if (gotoId === card.id) {
        if (card.when === 'fall') {
          watchMap.set(card.id, {armed: preAff > card.value || postAff > card.value, base: postAff, when: 'fall'});
        } else {
          watchMap.set(card.id, {armed: true, base: postAff, when: card.when});
        }
      }
    } else {
      const outgoing: string[] = [];
      const seenOut = new Set<string>();
      for (const w of project.story.wires) {
        if (w.from === card.id && w.option === optionIdx && cardMap.has(w.to) && !seenOut.has(w.to)) {
          seenOut.add(w.to);
          outgoing.push(w.to);
        }
      }

      const wasInWait = progress.wait.includes(card.id);
      if (outgoing.length > 0) {
        progress.wait = outgoing;
      } else if (wasInWait) {
        progress.wait = [];
      }

      // 新进入 wait 的卡片以选前好感判断 fall 是否曾越过阈值，进度条基线从选后好感起算
      for (const id of outgoing) {
        const target = cardMap.get(id);
        if (!target) continue;
        if (target.when === 'fall') {
          watchMap.set(id, {armed: preAff > target.value || postAff > target.value, base: postAff, when: 'fall'});
        } else {
          watchMap.set(id, {armed: true, base: postAff, when: target.when});
        }
      }
    }

    // 允许再问一次且未用掉时，从选后好感起观察是否离开触发区
    if (card.again && !progress.asked2.includes(card.id) && !progress.wait.includes(card.id)) {
      watchMap.set(card.id, {
        armed: card.when === 'rise' ? postAff < card.value : postAff > card.value,
        base: postAff,
        when: card.when,
      });
    }

    syncWatchesWithWaiting();
    updateWatchesForAff(postAff);

    if (postAff !== preAff) {
      emitFxImmediate({type: 'aff', delta: postAff - preAff});
    }

    emitProgress();
    checkTriggers();
    emitState(true);
  };

  const finishResultPhase = () => {
    if (disposed || !vote || vote.phase !== 'result') return;
    clearVoteTimers();
    clearMiniTimer();
    vote = null;
    emitState(true);
    startGap();
  };

  const checkTriggers = () => {
    if (disposed || progress.over) return;
    const {cards, waitSet} = getWaitingCards(true);
    const validIds = new Set(cards.map(c => c.id));
    dueQueue = dueQueue.filter(id => validIds.has(id));

    if (!runOn) return;

    const queuedSet = new Set(dueQueue);
    const newlyDue: Card[] = [];
    for (const c of cards) {
      if (queuedSet.has(c.id)) continue;
      const w = watchMap.get(c.id);
      if (w && w.armed && inTriggerZone(c, progress.aff)) {
        newlyDue.push(c);
      }
    }

    if (newlyDue.length > 0) {
      newlyDue.sort((a, b) => compareTriggered(a, b, lastDir, waitSet));
      for (const c of newlyDue) dueQueue.push(c.id);
    }

    if (vote !== null || inGap || dueQueue.length === 0) return;

    // 优先弹出非 now 卡片；同组只剩 now 结局时才弹结局
    let pickIdx = dueQueue.findIndex(id => cardMap.get(id)?.when !== 'now');
    if (pickIdx === -1) pickIdx = 0;
    const chosenId = dueQueue.splice(pickIdx, 1)[0];
    const chosen = cardMap.get(chosenId);
    if (!chosen) return;

    if (chosen.kind === 'end') {
      triggerEnding(chosen);
    } else {
      startAskPhase(chosen);
    }
  };

  const applyAffDelta = (nextAff: number, emitAffFx: boolean, immediateState: boolean) => {
    const preAff = progress.aff;
    const postAff = clampAff(nextAff);
    if (postAff === preAff) return false;

    progress.aff = postAff;
    lastDir = postAff > preAff ? 1 : -1;
    updateWatchesForAff(postAff);

    if (emitAffFx) {
      emitFxImmediate({type: 'aff', delta: postAff - preAff});
    }
    emitProgress();

    const beforeVote = vote;
    const beforeOver = progress.over;
    checkTriggers();
    const triggered = vote !== beforeVote || progress.over !== beforeOver;
    if (!triggered) {
      emitState(immediateState);
    }
    return true;
  };

  const cancelActiveVoteForHide = () => {
    if (!vote) return;
    const prev = vote;
    clearVoteTimers();
    clearMiniTimer();
    clearGiftFxPending();
    vote = null;
    if (!prev.resultApplied) {
      suppressCardAfterHide(prev.card);
      syncWatchesWithWaiting();
    }
  };

  const handleChat = (e: Extract<LiveEvent, {kind: 'chat'}>) => {
    if (!vote || !project.vote.danmaku) return;
    if (vote.phase !== 'vote' && vote.phase !== 'count' && vote.phase !== 'choose') return;

    const side = parseVote(e.text);
    if (side === 0) return;

    const res = vote.tally.vote(e.uid, side);
    pushLog({
      who: e.name,
      kind: 'chat',
      text: e.text.trim(),
      side,
      votes: res.repeat ? 0 : 1,
      aff: 0,
      tag: res.repeat ? 'repeat' : '',
      sim: e.sim,
    });

    if (res.released > 0) {
      emitGiftFx(side, res.released, res.releasedText);
    }
    if (res.changed) {
      emitState(false);
    }
  };

  const handleGift = (e: Extract<LiveEvent, {kind: 'gift'}>) => {
    if (tidCache.seen(e.tid)) return;
    if (!Number.isFinite(e.count) || e.count <= 0) return;

    const rule = lookupGiftRule(giftMap, project.gift.other, e.gift, e.box);
    const acceptingVote = vote !== null && (vote.phase === 'vote' || vote.phase === 'count' || vote.phase === 'choose');
    const giftVotes = project.gift.votes && acceptingVote ? Math.max(0, Math.round(e.count * rule.votes)) : 0;
    const giftAff = project.gift.aff && runOn ? Math.round(e.count * rule.aff) : 0;
    const text = `${e.giftName} ×${e.count}`;

    let pickSide: Side = 0;
    if (rule.id) {
      if (rule.id === project.gift.pick[0]) pickSide = 1;
      else if (rule.id === project.gift.pick[1]) pickSide = 2;
    }

    let side: Side = 0;
    let tag: Log['tag'] = '';
    let voteChanged = false;

    if (giftVotes > 0 && vote) {
      if (pickSide === 1 || pickSide === 2) {
        vote.tally.pickGift(e.uid, pickSide, giftVotes);
        side = pickSide;
        emitGiftFx(pickSide, giftVotes, text);
      } else {
        const res = vote.tally.gift(e.uid, giftVotes, text);
        side = res.side;
        if (res.held) {
          tag = 'held';
        } else if (res.side === 1 || res.side === 2) {
          emitGiftFx(res.side, giftVotes, text);
        }
      }
      voteChanged = true;
    } else if (giftVotes === 0 && giftAff === 0) {
      tag = 'off';
    }

    pushLog({
      who: e.name,
      kind: 'gift',
      text,
      side,
      votes: giftVotes,
      aff: giftAff,
      tag,
      sim: e.sim,
    });

    let affChanged = false;
    if (giftAff !== 0) {
      affChanged = applyAffDelta(progress.aff + giftAff, true, false);
    }
    if (voteChanged && !affChanged) {
      emitState(false);
    }
  };

  const engine: Engine = {
    load(p: Project) {
      clearVoteTimers();
      clearMiniTimer();
      clearGapTimer();
      clearGiftFxPending();
      giftFxTimes = [];
      runThrottle.reset();
      overlayThrottle.reset();
      logThrottle.reset();

      project = structuredClone(p);
      progress = cloneProgress(project.progress);
      progress.aff = clampAff(progress.aff);
      rebuildIndexes();

      runOn = false;
      startedOnce = false;
      vote = null;
      dueQueue = [];
      lastDir = 0;
      undoStack = [];
      lastUndoWasAffect = false;
      lastAffectAt = -Infinity;
      logs = [];
      pendingLogs = [];

      initAllWatches(false);

      if (!disposed) {
        events.log([], true);
        emitState(true);
      }
    },

    update(p: Project) {
      const next = structuredClone(p);
      project = {
        id: next.id,
        title: next.title,
        updated: next.updated,
        story: next.story,
        vote: next.vote,
        gift: next.gift,
        look: next.look,
        progress: project.progress,
      };
      rebuildIndexes();

      let cancelledVote = false;
      if (vote) {
        const currentCard = cardMap.get(vote.card);
        if (!currentCard || currentCard.kind !== 'ask' || currentCard.options.length < 2) {
          clearVoteTimers();
          clearMiniTimer();
          clearGiftFxPending();
          vote = null;
          cancelledVote = true;
        } else if (vote.gotoTarget && !cardMap.has(vote.gotoTarget)) {
          vote.gotoTarget = null;
        }
      }

      syncWatchesWithWaiting();

      if (cancelledVote) {
        emitState(true);
        if (runOn) startGap();
        return;
      }

      const beforeVote = vote;
      const beforeOver = progress.over;
      checkTriggers();
      if (vote === beforeVote && progress.over === beforeOver) {
        emitState(true);
      }
    },

    feed(e: LiveEvent) {
      if (disposed) return;
      if (e.kind === 'chat') handleChat(e);
      else if (e.kind === 'gift') handleGift(e);
    },

    online(on: boolean) {
      if (disposed) return;
      const wasOnline = roomOnline;
      roomOnline = on;
      if (wasOnline && !on) {
        if (vote && vote.phase === 'vote' && vote.paused === '') {
          const now = clock.now();
          vote.left = Math.max(0, vote.left - (now - vote.at));
          vote.at = now;
          vote.running = false;
          vote.paused = 'offline';
          clearVoteTimers();
          logOfflinePause();
          emitState(true);
        }
      } else if (!wasOnline && on) {
        if (vote && vote.phase === 'vote' && vote.paused === 'offline') {
          vote.paused = '';
          vote.running = true;
          vote.at = clock.now();
          phaseTimer = clock.setTimeout(() => {
            phaseTimer = null;
            onVoteTimeout();
          }, vote.left);
          emitState(true);
        }
      }
    },

    start() {
      if (disposed || runOn) return;
      runOn = true;
      if (!startedOnce) {
        startedOnce = true;
        // 自由卡片从首次开播这一刻开始算 fall 的初始状态
        const waitSet = new Set(progress.wait);
        const doneSet = new Set(progress.done);
        for (const c of project.story.cards) {
          if (!incomingSet.has(c.id) && !waitSet.has(c.id) && !doneSet.has(c.id) && c.when === 'fall') {
            watchMap.set(c.id, {armed: progress.aff > c.value, base: progress.aff, when: 'fall'});
          }
        }
      }
      const beforeVote = vote;
      const beforeOver = progress.over;
      checkTriggers();
      if (vote === beforeVote && progress.over === beforeOver) {
        runThrottle.flush();
      }
    },

    stop() {
      if (disposed || !runOn) return;
      runOn = false;
      clearMiniTimer();
      clearGapTimer();
      if (vote) {
        cancelActiveVoteForHide();
        emitState(true);
      } else {
        runThrottle.flush();
      }
    },

    restart() {
      if (disposed) return;
      pushUndo(false);
      clearVoteTimers();
      clearMiniTimer();
      clearGapTimer();
      clearGiftFxPending();
      vote = null;
      dueQueue = [];
      lastDir = 0;
      progress = defProgress(clampAff(project.story.start));
      startedOnce = runOn;
      initAllWatches(false);
      emitProgress();

      const beforeVote = vote;
      const beforeOver = progress.over;
      checkTriggers();
      if (vote === beforeVote && progress.over === beforeOver) {
        emitState(true);
      }
    },

    undo() {
      if (disposed || undoStack.length === 0) return;
      lastUndoWasAffect = false;
      clearVoteTimers();
      clearMiniTimer();
      clearGapTimer();
      clearGiftFxPending();
      vote = null;
      dueQueue = [];
      progress = undoStack.pop()!;
      // 撤销后按 hide 规则处理，防止立刻重新弹出
      initAllWatches(true);
      emitProgress();
      emitState(true);
    },

    affect(p: {add?: number; set?: number}) {
      if (disposed) return;
      const raw = p.set !== undefined ? p.set : progress.aff + (p.add ?? 0);
      if (!Number.isFinite(raw)) return;
      const target = clampAff(raw);
      if (target === progress.aff) return;
      pushUndo(true);
      applyAffDelta(target, true, false);
    },

    pop(cardId: string) {
      if (disposed) return;
      const card = cardMap.get(cardId);
      if (!card) return;

      pushUndo(false);
      clearGapTimer();
      cancelActiveVoteForHide();

      const hadOver = progress.over !== '';
      if (card.kind === 'end') {
        triggerEnding(card);
        return;
      }

      if (hadOver) {
        progress.over = '';
        // 结局后手动弹卡，其余等待卡按 undo 规则不立刻弹出
        initAllWatches(true);
        emitProgress();
      }
      dueQueue = dueQueue.filter(id => id !== cardId);
      startAskPhase(card);
    },

    goto(cardId: string) {
      if (disposed) return;
      const card = cardMap.get(cardId);
      if (!card) return;

      pushUndo(false);
      const hadOver = progress.over !== '';
      progress.wait = [cardId];
      progress.done = progress.done.filter(id => id !== cardId);
      progress.asked2 = progress.asked2.filter(id => id !== cardId);
      progress.over = '';

      if (hadOver) {
        initAllWatches(true);
      } else {
        syncWatchesWithWaiting();
      }
      if (vote && !vote.resultApplied) {
        vote.gotoTarget = cardId;
      }
      // 像刚开始等这张卡一样重新检查
      dueQueue = dueQueue.filter(id => id !== cardId);
      watchMap.set(cardId, createWatchForCard(card, progress.aff, false, false));
      emitProgress();

      const beforeVote = vote;
      const beforeOver = progress.over;
      checkTriggers();
      if (vote === beforeVote && progress.over === beforeOver) {
        emitState(true);
      }
    },

    hide() {
      if (disposed || !vote) return;
      cancelActiveVoteForHide();
      emitState(true);
      if (runOn) startGap();
    },

    pause(on: boolean) {
      if (disposed || !vote || vote.phase !== 'vote') return;
      if (on) {
        if (vote.paused === '') {
          const now = clock.now();
          vote.left = Math.max(0, vote.left - (now - vote.at));
          vote.at = now;
          vote.running = false;
          vote.paused = 'user';
          clearVoteTimers();
          emitState(true);
        } else if (vote.paused === 'offline') {
          // 用户主动暂停优先级高于断线暂停
          vote.paused = 'user';
          emitState(true);
        }
      } else if (vote.paused !== '') {
        vote.paused = '';
        vote.running = true;
        vote.at = clock.now();
        phaseTimer = clock.setTimeout(() => {
          phaseTimer = null;
          onVoteTimeout();
        }, vote.left);
        emitState(true);
      }
    },

    small(on: boolean) {
      if (disposed || !vote) return;
      clearMiniTimer();
      if (vote.small === on) return;
      vote.small = on;
      emitState(true);
    },

    extend(seconds: number) {
      if (disposed || !vote || !Number.isFinite(seconds) || seconds <= 0) return;
      const addMs = seconds * 1000;
      const now = clock.now();

      if (vote.phase === 'vote') {
        if (vote.running) {
          vote.left = Math.max(0, vote.left - (now - vote.at)) + addMs;
          vote.total += addMs;
          vote.at = now;
          clearVoteTimers();
          phaseTimer = clock.setTimeout(() => {
            phaseTimer = null;
            onVoteTimeout();
          }, vote.left);
        } else {
          vote.left += addMs;
          vote.total += addMs;
          vote.at = now;
        }
        emitState(true);
      } else if (vote.phase === 'count') {
        enterVote(addMs, true);
      }
    },

    finish() {
      if (disposed || !vote) return;
      if (vote.phase !== 'vote' && vote.phase !== 'count') return;
      clearVoteTimers();
      settleVote(false);
    },

    pick(side: 1 | 2) {
      if (disposed || !vote) return;
      if (vote.phase === 'result') return;
      enterResultPhase(side);
    },

    snapshot() {
      return {
        run: buildRun(),
        overlay: buildOverlay(),
        log: logs.slice(-LIMITS.log).reverse(),
      };
    },

    dispose() {
      disposed = true;
      clearVoteTimers();
      clearMiniTimer();
      clearGapTimer();
      clearGiftFxPending();
      runThrottle.cancel();
      overlayThrottle.cancel();
      logThrottle.cancel();
    },
  };

  rebuildIndexes();
  return engine;
};
