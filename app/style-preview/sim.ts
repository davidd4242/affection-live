import {useSyncExternalStore} from 'react';

export type Side = 0 | 1 | 2;
export type Gift = {id: string; name: string; price: number; votes: number; aff: number; tint: string};
export type Log = {id: number; who: string; text: string; side: Side; votes: number; aff: number; gift: boolean};
export type Settings = {
  style: 'kimi' | 'oc'; mode: 'dark' | 'light'; base: number; dir: 'up' | 'right';
  danmaku: boolean; onePerson: boolean; giftVotes: boolean; giftAff: boolean; length: string; grace: number; floor: number; gifts: Gift[];
};
export type State = {
  phase: 'idle' | 'ask' | 'vote' | 'count' | 'result'; left: number; total: number; votes: [number, number];
  people: number; aff: number; winner: Side; paused: boolean; log: Log[]; set: Settings;
};
export type Fx = {type: 'gift'; side: Side; text: string} | {type: 'aff'; delta: number};

export const LENGTH = 20, GRACE = 2, GAIN = [5, -3], TITLES = ['去看烟花', '在家看电影'], QUESTION = '今晚想去哪里？', TRIGGER = 60;

let s: State = {
  phase: 'idle', left: LENGTH, total: LENGTH, votes: [0, 0], people: 0, aff: 56, winner: 0, paused: false, log: [],
  set: {
    style: 'kimi', mode: 'light', base: 65, dir: 'up', danmaku: true, onePerson: true, giftVotes: true, giftAff: true, length: '60', grace: 8, floor: 20,
    gifts: [
      {id: 'a', name: '礼物 A', price: 1, votes: 1, aff: 0, tint: '#E8A33D'},
      {id: 'b', name: '礼物 B', price: 52, votes: 10, aff: 1, tint: '#D85C8A'},
      {id: 'c', name: '礼物 C', price: 1000, votes: 100, aff: 5, tint: '#6E8BE8'},
    ],
  },
};
const subs = new Set<() => void>(), fxs = new Set<(f: Fx) => void>();
const put = (p: Partial<State>) => { s = {...s, ...p}; subs.forEach(f => f()); };
const fire = (f: Fx) => fxs.forEach(x => x(f));
export const get = () => s;
export const sub = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };
export const onFx = (f: (x: Fx) => void) => { fxs.add(f); return () => { fxs.delete(f); }; };
export const useSim = () => useSyncExternalStore(sub, get);
export const setting = (p: Partial<Settings>) => put({set: {...s.set, ...p}});

/** 每人一票：改投时弹幕票和礼物票一起过去；没投过的先记着。 */
type Voter = {side: Side; msgs: [number, number]; gift: number};
let voters = new Map<string, Voter>(), n = 0, seed = 7, plan: Array<() => void> = [], timers: number[] = [];
const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const count = () => {
  const v: [number, number] = [0, 0];
  voters.forEach(x => {
    if (s.set.onePerson) { if (x.side) v[x.side - 1] += 1; } else { v[0] += x.msgs[0]; v[1] += x.msgs[1]; }
    if (x.side) v[x.side - 1] += x.gift;
  });
  put({votes: v, people: [...voters.values()].filter(x => x.side).length});
};
const voter = (w: string) => voters.get(w) ?? (voters.set(w, {side: 0, msgs: [0, 0], gift: 0}), voters.get(w)!);
const log = (l: Omit<Log, 'id'>) => put({log: [{...l, id: ++n}, ...s.log].slice(0, 40)});

export function affect(delta: number) {
  if (!delta) return;
  put({aff: Math.max(0, Math.min(100, s.aff + delta))});
  fire({type: 'aff', delta});
}
function say(who: string, side: 1 | 2) {
  if (!s.set.danmaku) return;
  const v = voter(who), repeat = s.set.onePerson && v.side === side;
  v.side = side; v.msgs[side - 1]++;
  log({who, text: String(side), side, votes: repeat ? 0 : 1, aff: 0, gift: false});
  count();
}
function give(who: string, id: string, num: number) {
  const g = s.set.gifts.find(x => x.id === id);
  if (!g) return;
  const v = voter(who), votes = s.set.giftVotes ? g.votes * num : 0, aff = s.set.giftAff ? g.aff * num : 0;
  v.gift += votes;
  log({who, text: `${g.name} ×${num}`, side: v.side, votes, aff, gift: true});
  count();
  if (v.side && votes) fire({type: 'gift', side: v.side, text: `${g.name} +${votes}`});
  affect(aff);
}
const name = (i: number) => '观众 ' + String(i).padStart(2, '0');

const later = (ms: number, f: () => void) => { timers.push(window.setTimeout(f, ms)); };
export function start() {
  timers.forEach(clearTimeout); timers = [];
  voters = new Map(); seed = 7;
  put({phase: 'idle', votes: [0, 0], people: 0, winner: 0, paused: false, left: LENGTH, total: LENGTH, log: [], aff: 56});
  later(700, () => affect(TRIGGER - 56));
  later(1700, () => put({phase: 'ask'}));
  later(2600, () => put({phase: 'vote'}));
  plan = [];
  const at = (t: number, f: () => void) => { (plan[Math.round(t * 10)] ??= () => {}); const old = plan[Math.round(t * 10)]; plan[Math.round(t * 10)] = () => { old(); f(); }; };
  let who = 0;
  for (let t = .6; t < LENGTH - .3; t += .16 + rnd() * .34) {
    const w = who > 6 && rnd() < .14 ? 1 + Math.floor(rnd() * who) : ++who, side = rnd() < (t < 9 ? .4 : .6) ? 1 : 2;
    at(t, () => say(name(w), side as 1 | 2));
  }
  at(5, () => { say(name(3), 2); give(name(3), 'b', 1); });
  at(8.4, () => { say(name(6), 1); give(name(6), 'a', 5); });
  at(13, () => { say(name(9), 1); give(name(9), 'b', 3); });
  at(15.2, () => give(name(9), 'b', 1));
}
export const chat = (side: 1 | 2) => { if (s.phase === 'vote') say(name(60 + ++extra), side); };
export const gift = () => { if (s.phase === 'vote') { const w = name(60 + ++extra); say(w, 1); give(w, 'b', 1); } };
let extra = 0;
export const pause = () => put({paused: !s.paused});
export const more = () => s.phase === 'vote' && put({left: s.left + 15, total: s.total + 15});
export function finish(pick: Side = 0) {
  if (s.phase !== 'vote' && s.phase !== 'count' && s.phase !== 'ask') return;
  const w = pick || (s.votes[0] >= s.votes[1] ? 1 : 2);
  put({phase: 'result', winner: w as Side, left: 0, paused: false});
  later(1100, () => affect(GAIN[w - 1]));
  later(3000, () => put({phase: 'idle'}));
}
let sec = 0;
window.setInterval(() => {
  if (s.phase !== 'vote' || s.paused) return;
  const left = Math.max(0, s.left - .1), i = Math.round((s.total - left) * 10);
  put({left});
  plan[i - 1]?.();
  if (left <= .001) { put({phase: 'count'}); sec = GRACE; later(sec * 1000, () => s.phase === 'count' && finish()); }
}, 100);

/** 给“按键和动画”页用：单独播放某一个动画。 */
export function cue(k: 'ask' | 'one' | 'two' | 'gift' | 'rise' | 'fall' | 'hot' | 'win1' | 'win2' | 'hide') {
  timers.forEach(clearTimeout); timers = []; plan = [];
  const open = () => { if (s.phase !== 'vote') put({phase: 'vote', winner: 0, paused: true, left: LENGTH, total: LENGTH, votes: s.phase === 'idle' ? [12, 9] : s.votes}); };
  const add = (i: number, by: number) => put({votes: s.votes.map((v, j) => j === i ? v + by : v) as [number, number]});
  if (k === 'ask') { put({phase: 'idle', votes: [0, 0]}); later(420, () => put({phase: 'ask', winner: 0, left: LENGTH, total: LENGTH, paused: true})); later(1300, () => put({phase: 'vote', paused: true})); }
  if (k === 'one' || k === 'two') { open(); add(k === 'one' ? 0 : 1, 6); }
  if (k === 'gift') { open(); later(s.votes[0] ? 0 : 200, () => { add(0, 10); fire({type: 'gift', side: 1, text: '礼物 B +10'}); }); }
  if (k === 'rise') affect(5);
  if (k === 'fall') affect(-3);
  if (k === 'hot') { open(); put({left: 5.4, paused: false}); }
  if (k === 'win1' || k === 'win2') { open(); later(350, () => { put({paused: false}); finish(k === 'win1' ? 1 : 2); }); }
  if (k === 'hide') put({phase: 'idle'});
}
