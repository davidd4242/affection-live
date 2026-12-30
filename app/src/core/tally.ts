import type {GiftRule, GiftSet, Pair, Side} from '../shared/types.ts';

const RE_ONE = /^[1１]+$/;
const RE_TWO = /^[2２]+$/;

export function parseVote(text: string): Side {
  const s = text.trim();
  if (RE_ONE.test(s)) return 1;
  if (RE_TWO.test(s)) return 2;
  return 0;
}

export type ChatTallyResult = {
  changed: boolean;
  repeat: boolean;
  released: number;
  releasedText: string;
};

export type GiftTallyResult = {
  side: Side;
  held: boolean;
};

type Voter = {
  side: Side;
  giftVotes: number;
  heldText: string;
  heldCount: number;
  counted: boolean;
};

export class Tally {
  readonly once: boolean;
  #voters = new Map<string, Voter>();
  #counts: Pair = [0, 0];
  #people = 0;
  #held = 0;

  constructor(once: boolean) {
    this.once = once;
  }

  get votes(): Pair {
    return [this.#counts[0], this.#counts[1]];
  }

  get people(): number {
    return this.#people;
  }

  get held(): number {
    return this.#held;
  }

  vote(uid: string, side: 1 | 2): ChatTallyResult {
    let v = this.#voters.get(uid);
    if (!v) {
      v = {side: 0, giftVotes: 0, heldText: '', heldCount: 0, counted: false};
      this.#voters.set(uid, v);
    }

    if (v.side === 0) {
      v.side = side;
      if (!v.counted) {
        v.counted = true;
        this.#people += 1;
      }
      this.#counts[side - 1] += 1;
      const released = v.giftVotes;
      let releasedText = '';
      if (released > 0) {
        this.#counts[side - 1] += released;
        this.#held -= released;
        releasedText = v.heldCount > 1 ? '礼物' : v.heldText;
        v.heldText = '';
        v.heldCount = 0;
      }
      return {changed: true, repeat: false, released, releasedText};
    }

    if (v.side === side) {
      if (this.once) {
        return {changed: false, repeat: true, released: 0, releasedText: ''};
      }
      this.#counts[side - 1] += 1;
      return {changed: true, repeat: false, released: 0, releasedText: ''};
    }

    // 改投时全部礼物票一并切过去；不限一票时历史弹幕票留在原边
    const oldSide = v.side;
    if (this.once) {
      this.#counts[oldSide - 1] -= 1 + v.giftVotes;
      this.#counts[side - 1] += 1 + v.giftVotes;
    } else {
      this.#counts[oldSide - 1] -= v.giftVotes;
      this.#counts[side - 1] += 1 + v.giftVotes;
    }
    v.side = side;
    return {changed: true, repeat: false, released: 0, releasedText: ''};
  }

  gift(uid: string, votes: number, text: string): GiftTallyResult {
    let v = this.#voters.get(uid);
    if (!v) {
      v = {side: 0, giftVotes: 0, heldText: '', heldCount: 0, counted: false};
      this.#voters.set(uid, v);
    }
    v.giftVotes += votes;
    if (v.side === 0) {
      this.#held += votes;
      v.heldCount += 1;
      v.heldText = text;
      return {side: 0, held: true};
    }
    this.#counts[v.side - 1] += votes;
    return {side: v.side, held: false};
  }

  pickGift(uid: string, side: 1 | 2, votes: number): void {
    let v = this.#voters.get(uid);
    if (!v) {
      v = {side: 0, giftVotes: 0, heldText: '', heldCount: 0, counted: false};
      this.#voters.set(uid, v);
    }
    if (!v.counted) {
      v.counted = true;
      this.#people += 1;
    }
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

export function lookupGiftRule(
  table: Map<string, GiftRule>,
  other: GiftSet['other'],
  giftId: string,
  boxId: string,
): {id: string; votes: number; aff: number} {
  if (giftId) {
    const byGift = table.get(giftId);
    if (byGift) return byGift;
  }
  if (boxId) {
    const byBox = table.get(boxId);
    if (byBox) return byBox;
  }
  return {id: '', votes: other.votes, aff: other.aff};
}
