import type {GiftRule, GiftSet, OverlayGifts, Side} from './types.ts';

/** 选项卡上最多并排几个礼物图标 */
export const SHOW_GIFTS = 4;

/** 这种礼物算哪边的票；0 = 只加好感。关了“礼物加票”或算 0 票时都按只加好感处理 */
export function giftSide(set: GiftSet, rule: {id: string; votes: number}): Side {
  if (!set.votes || !rule.id || rule.votes <= 0) return 0;
  return set.pick[0].includes(rule.id) ? 1 : set.pick[1].includes(rule.id) ? 2 : 0;
}

/** 选项卡上要写的礼物，中控台预览和直播画面共用 */
export function sideGifts(set: GiftSet, side: 1 | 2): OverlayGifts {
  const rules = set.pick[side - 1]
    .map(id => set.table.find(x => x.id === id))
    .filter((r): r is GiftRule => !!r && giftSide(set, r) === side);
  return {
    list: rules.slice(0, SHOW_GIFTS).map(r => ({name: r.name, icon: r.icon})),
    more: Math.max(0, rules.length - SHOW_GIFTS),
  };
}

/** 把一种礼物改到某一边（0 = 只加好感）；算票的礼物至少 1 票 */
export function markGift(set: GiftSet, id: string, side: Side): GiftSet {
  const pick = set.pick.map(ids => ids.filter(x => x !== id)) as [string[], string[]];
  if (side) pick[side - 1].push(id);
  return {
    ...set,
    pick,
    table: side ? set.table.map(x => (x.id === id ? {...x, votes: Math.max(1, x.votes)} : x)) : set.table,
  };
}
