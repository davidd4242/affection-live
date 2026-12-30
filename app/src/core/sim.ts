import type { Clock, LiveEvent } from './api.ts';
import type { GiftRule } from '../shared/types.ts';

const POOL_SIZE = 200;
const VOTE_RATE = 0.6;
const MIN_SPEED = 0.5;
const MAX_SPEED = 200;
const BATCH_TICK_MS = 20;

const IDLE_TEXTS = [
  '哈哈哈',
  '太难选了',
  '来了来了',
  '冲冲冲',
  '支持一下',
  '好纠结啊',
  '这个有意思',
  '看看大家怎么选',
  '我再想想',
  '绝了',
  '可以可以',
  '紧张起来了',
];

const defaultClock: Clock = {
  now: () => Date.now(),
  setTimeout: (f, ms) => setTimeout(f, ms),
  clearTimeout: (id) => clearTimeout(id as ReturnType<typeof setTimeout>),
};

export type SimOptions = {
  onEvent(e: LiveEvent): void;
  getGifts(): GiftRule[];
  clock?: Clock;
  random?: () => number;
};

export interface Sim {
  readonly running: boolean;
  start(speed: number): void;
  stop(): void;
  say(side: 1 | 2): void;
  gift(giftId: string, count: number): void;
  dispose(): void;
}

type Viewer = { uid: string; name: string };

const buildPool = (): Viewer[] => {
  const list: Viewer[] = [];
  for (let i = 1; i <= POOL_SIZE; i += 1) {
    const label = String(i).padStart(3, '0');
    list.push({ uid: `sim-${label}`, name: `观众 ${label}` });
  }
  return list;
};

export function createSim(options: SimOptions): Sim {
  const clock = options.clock ?? defaultClock;
  const rand = options.random ?? Math.random;
  const pool = buildPool();

  let running = false;
  let speed = 10;
  let timer: unknown = null;
  let manualSeq = 0;
  let phase = rand() * Math.PI * 2;
  let lastBiasAt = clock.now();
  let carry = 0;

  const nextGiftGap = (): number => 25 + Math.floor(rand() * 31);
  let chatsUntilGift = nextGiftGap();

  const clearTimer = (): void => {
    if (timer !== null) {
      clock.clearTimeout(timer);
      timer = null;
    }
  };

  const nextManualViewer = (): Viewer => {
    manualSeq += 1;
    const label = String(POOL_SIZE + manualSeq).padStart(3, '0');
    return { uid: `sim-m-${manualSeq}`, name: `观众 ${label}` };
  };

  const pickPoolViewer = (): Viewer => pool[Math.floor(rand() * pool.length)];

  const currentSide1Chance = (): number => {
    const now = clock.now();
    const dt = Math.max(0, now - lastBiasAt);
    lastBiasAt = now;
    // 用慢速正弦配合小幅随机抖动，让两边比例缓慢自然摆动
    phase += dt / 8000 + (rand() - 0.5) * 0.04;
    const raw = 0.5 + 0.25 * Math.sin(phase);
    return Math.max(0.2, Math.min(0.8, raw));
  };

  const emitAutoGift = (): void => {
    const gifts = options.getGifts();
    if (gifts.length === 0) return;
    const rule = gifts[Math.floor(rand() * gifts.length)];
    if (!rule || !rule.id) return;
    const viewer = pickPoolViewer();
    options.onEvent({
      kind: 'gift',
      uid: viewer.uid,
      name: viewer.name,
      tid: '',
      gift: rule.id,
      giftName: rule.name || '礼物',
      count: 1,
      box: '',
      sim: true,
    });
  };

  const emitAutoChat = (): void => {
    const viewer = pickPoolViewer();
    let text: string;
    if (rand() < VOTE_RATE) {
      text = rand() < currentSide1Chance() ? '1' : '2';
    } else {
      text = IDLE_TEXTS[Math.floor(rand() * IDLE_TEXTS.length)];
    }

    options.onEvent({
      kind: 'chat',
      uid: viewer.uid,
      name: viewer.name,
      text,
      sim: true,
    });

    chatsUntilGift -= 1;
    if (chatsUntilGift <= 0) {
      chatsUntilGift = nextGiftGap();
      emitAutoGift();
    }
  };

  const scheduleNext = (): void => {
    if (!running) return;
    const avgMs = 1000 / speed;
    if (avgMs >= BATCH_TICK_MS) {
      const delay = Math.max(5, Math.round(avgMs * (0.6 + 0.8 * rand())));
      timer = clock.setTimeout(() => {
        timer = null;
        if (!running) return;
        emitAutoChat();
        scheduleNext();
      }, delay);
      return;
    }

    // 高速模式下按固定步长批量发出，避免超短定时器被系统限频
    timer = clock.setTimeout(() => {
      timer = null;
      if (!running) return;
      carry += (speed * BATCH_TICK_MS) / 1000;
      const count = Math.floor(carry);
      carry -= count;
      for (let i = 0; i < count && running; i += 1) {
        emitAutoChat();
      }
      scheduleNext();
    }, BATCH_TICK_MS);
  };

  return {
    get running(): boolean {
      return running;
    },

    start(nextSpeed: number): void {
      const clamped = Math.max(MIN_SPEED, Math.min(MAX_SPEED, nextSpeed));
      speed = clamped;
      carry = 0;
      lastBiasAt = clock.now();
      clearTimer();
      running = true;
      scheduleNext();
    },

    stop(): void {
      running = false;
      carry = 0;
      clearTimer();
    },

    say(side: 1 | 2): void {
      const viewer = nextManualViewer();
      options.onEvent({
        kind: 'chat',
        uid: viewer.uid,
        name: viewer.name,
        text: side === 1 ? '1' : '2',
        sim: true,
      });
    },

    gift(giftId: string, count: number): void {
      const viewer = nextManualViewer();
      // 手动送礼前先投 1 号，确保礼物票能立刻生效而不是暂存
      options.onEvent({
        kind: 'chat',
        uid: viewer.uid,
        name: viewer.name,
        text: '1',
        sim: true,
      });
      const rule = options.getGifts().find((g) => g.id === giftId);
      options.onEvent({
        kind: 'gift',
        uid: viewer.uid,
        name: viewer.name,
        tid: '',
        gift: giftId,
        giftName: rule?.name || '礼物',
        count,
        box: '',
        sim: true,
      });
    },

    dispose(): void {
      running = false;
      carry = 0;
      clearTimer();
    },
  };
}
