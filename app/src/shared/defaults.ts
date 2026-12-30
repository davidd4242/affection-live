import type {Card, GiftSet, Look, Option, Progress, Project, Story, VoteSet} from './types.ts';

export const DEFAULT_PORT = 18520;
export const LIMITS = {cards: 300, wires: 1200, title: 60, option: 40, note: 200, name: 20, avatar: 3_000_000, gifts: 200, file: 8_000_000, log: 200};
/** 各阶段时长（毫秒），画面动画按这个来，改了要两边一起看 */
export const TIMING = {ask: 1000, result: 3200, resultAff: 1100, gap: 1200};

export const defVote = (): VoteSet => ({danmaku: true, seconds: 60, once: true, grace: 8, tie: 15, floor: 20, mini: 'button', miniAfter: 3});
export const defGift = (): GiftSet => ({votes: true, aff: true, table: [], other: {votes: 0, aff: 0}, pick: ['', '']});
export const defLook = (): Look => ({name: '角色名', avatar: '', c1: '#e5404b', c2: '#1b78f2', base: 65, fill: 'up', layout: 'row', skin: 'soft', barStyle: 'top', barColor: '#d4aba6', bar: 'left', place: 'middle', side: 'right', scale: 100, showQuestion: true, showEnd: true, speed: 'normal'});
export const defProgress = (aff = 0): Progress => ({aff, wait: [], done: [], asked2: [], path: [], over: ''});

const ask = (id: string, when: 'rise' | 'fall', value: number, y: number, title: string, options: [Option, Option], more: Partial<Card> = {}): Card => ({id, kind: 'ask', when, value, x: 0, y, title, note: '', options, again: false, seconds: 0, ...more});
const end = (id: string, x: number, y: number, title: string): Card => ({id, kind: 'end', when: 'now', value: 0, x, y, title, note: '', options: [], again: false, seconds: 0});
/** 第一次打开时的示例剧情 */
export const sampleStory = (): Story => ({
  start: 10,
  cards: [
    ask('a', 'rise', 20, 90, '晚饭吃什么？', [{text: '吃火锅', delta: 5}, {text: '随便', delta: -3}]),
    ask('b', 'rise', 60, 60, '今晚想去哪里？', [{text: '去看烟花', delta: 5}, {text: '在家看电影', delta: -3}], {again: true, note: '换第二套衣服'}),
    ask('c', 'rise', 38, 290, '要不要道歉？', [{text: '马上道歉', delta: 8}, {text: '先冷静', delta: -5}]),
    end('x', 1010, 84, '好结局'), end('z', 1010, 312, '普通结局'),
  ],
  wires: [
    {id: 'w1', from: 'a', option: 0, to: 'b'}, {id: 'w2', from: 'a', option: 1, to: 'c'},
    {id: 'w3', from: 'b', option: 0, to: 'x'}, {id: 'w4', from: 'b', option: 1, to: 'z'},
    {id: 'w5', from: 'c', option: 0, to: 'b'}, {id: 'w6', from: 'c', option: 1, to: 'z'},
  ],
});
export const newProject = (id: string, title: string, story: Story = sampleStory()): Project => ({id, title, updated: Date.now(), story, vote: defVote(), gift: defGift(), look: defLook(), progress: defProgress(story.start)});
