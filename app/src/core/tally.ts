import type {GiftRule, GiftSet, Pair, Side} from '../shared/types.ts';

const RE_ONE = /^[1１]+$/;
const RE_TWO = /^[2２]+$/;

export function parseVote(text: string): Side {
  const s = text.trim();
  if (RE_ONE.test(s)) return 1;
  if (RE_TWO.test(s)) return 2;
  return 0;
}

type Voter = {side: Side; counted: boolean};

export class Tally {
  readonly once: boolean;
  #voters = new Map<string, Voter>();
  #counts: Pair = [0, 0];
  #people = 0;

  constructor(once: boolean) {
    this.once = once;
  }

  get votes(): Pair {
    return [this.#counts[0], this.#counts[1]];
  }

  get people(): number {
    return this.#people;
  }

  #voter(uid: string): Voter {
    let v = this.#voters.get(uid);
    if (!v) {
      v = {side: 0, counted: false};
      this.#voters.set(uid, v);
    }
    if (!v.counted) {
      v.counted = true;
      this.#people += 1;
    }
    return v;
  }

  /** 弹幕投票；每人只算一票时，重复发返回 false，改投会把原来那票搬过去 */
  vote(uid: string, side: 1 | 2): boolean {
    const v = this.#voter(uid);
    if (this.once) {
      if (v.side === side) return false;
      if (v.side !== 0) this.#counts[v.side - 1] -= 1;
    }
    v.side = side;
    this.#counts[side - 1] += 1;
    return true;
  }

  /** 礼物票固定加在礼物自己那一边，不跟着弹幕改投走 */
  gift(uid: string, side: 1 | 2, votes: number): void {
    this.#voter(uid);
    this.#counts[side - 1] += votes;
  }
}

export class TidCache {
  #set = new Set<string>();
  #limit: number;

  constructor(limit = 5000) {
    this.#limit = limit;
  }

  seen(tid: string): boolean {
    if (!tid) return false;
    if (this.#set.has(tid)) return true;
    this.#set.add(tid);
    if (this.#set.size > this.#limit) {
      const oldest = this.#set.values().next().value;
      if (oldest !== undefined) this.#set.delete(oldest);
    }
    return false;
  }
}

function findByTrimmedName(
  table: Map<string, GiftRule>,
  trimmedName: string,
  nameTable?: Map<string, GiftRule>,
): GiftRule | undefined {
  if (!trimmedName) return undefined;
  if (nameTable) return nameTable.get(trimmedName);
  for (const rule of table.values()) {
    if (rule.name.trim() === trimmedName) return rule;
  }
  return undefined;
}

export function lookupGiftRule(
  table: Map<string, GiftRule>,
  other: GiftSet['other'],
  giftId: string,
  boxId: string,
  giftName = '',
  boxName = '',
  nameTable?: Map<string, GiftRule>,
): {id: string; votes: number; aff: number; icon: string} {
  if (giftId) {
    const byGift = table.get(giftId);
    if (byGift) return byGift;
  }
  if (boxId) {
    const byBox = table.get(boxId);
    if (byBox) return byBox;
  }
  const trimmedGiftName = giftName.trim();
  if (trimmedGiftName) {
    const byGiftName = findByTrimmedName(table, trimmedGiftName, nameTable);
    if (byGiftName) return byGiftName;
  }
  const trimmedBoxName = boxName.trim();
  if (trimmedBoxName) {
    const byBoxName = findByTrimmedName(table, trimmedBoxName, nameTable);
    if (byBoxName) return byBoxName;
  }
  return {id: '', votes: 0, aff: other.aff, icon: ''};
}
