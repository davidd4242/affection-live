// 生成示范剧情：node scripts/build-demo.ts → ../示范/示范剧情-跨年夜.json
import {mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {newProject} from '../src/shared/defaults.ts';
import type {Card, GiftRule, Option} from '../src/shared/types.ts';
import {exportFile, readFile} from '../src/core/file.ts';

const ask = (id: string, when: 'rise' | 'fall', value: number, y: number, title: string, a: [string, number], b: [string, number], note = ''): Card => ({id, kind: 'ask', when, value, x: 0, y, title, note, options: [a, b].map(([text, delta]): Option => ({text, delta})), again: false, seconds: 0});
const end = (id: string, y: number, title: string, note = ''): Card => ({id, kind: 'end', when: 'now', value: 0, x: 1290, y, title, note, options: [], again: false, seconds: 0});
const gift = (id: string, name: string, price: number, votes: number, aff: number): GiftRule => ({id, name, icon: '', price, votes, aff});

const p = newProject('demo', '跨年夜', {
  start: 20,
  cards: [
    ask('q1', 'rise', 25, 210, '跨年夜怎么过？', ['在家煮火锅', 5], ['出门看烟花', 5]),
    ask('q2a', 'rise', 45, 50, '最后一块肉给谁？', ['给你', 8], ['我先吃了', -6], '拿起筷子'),
    ask('q2b', 'rise', 45, 370, '外面好冷怎么办？', ['围巾给你', 8], ['跑起来就不冷', -4], '换上外套'),
    ask('q3', 'rise', 65, 210, '零点前，许个愿？', ['明年也在一起', 10], ['先不告诉你', -5], '放烟花音效'),
    ask('q4', 'rise', 85, 130, '倒计时，要说吗？', ['现在就说', 10], ['明年再说', -8], '音乐停一下'),
    ask('low', 'fall', 12, 470, '是不是说错话了？', ['马上道歉', 12], ['装作没事', -4], '换难过的表情'),
    end('good', 60, '新年，和你一起', '放片尾曲'), end('ok', 230, '明年见'), end('bad', 480, '今晚先回家'),
  ],
  wires: [
    {id: 'w1', from: 'q1', option: 0, to: 'q2a'}, {id: 'w2', from: 'q1', option: 1, to: 'q2b'},
    {id: 'w3', from: 'q2a', option: 0, to: 'q3'}, {id: 'w4', from: 'q2a', option: 1, to: 'q3'},
    {id: 'w5', from: 'q2b', option: 0, to: 'q3'}, {id: 'w6', from: 'q2b', option: 1, to: 'q3'},
    {id: 'w7', from: 'q3', option: 0, to: 'q4'}, {id: 'w8', from: 'q3', option: 1, to: 'ok'},
    {id: 'w9', from: 'q4', option: 0, to: 'good'}, {id: 'w10', from: 'q4', option: 1, to: 'ok'},
    {id: 'w11', from: 'low', option: 1, to: 'bad'},
  ],
});
p.vote.seconds = 30;
// 编号和电池数是 B 站的通用礼物，哪个直播间都能送
p.gift.table = [gift('31036', '小花花', 1, 1, 0.1), gift('35534', '打call', 2, 2, 0.2), gift('35520', '比心', 10, 10, 1), gift('30606', '泡泡机', 50, 50, 3)];
p.gift.pick = [['31036', '35520'], ['35534', '30606']];
p.gift.other.aff = 0.1;
p.vote.mini = 'after'; p.vote.miniAfter = 5;
p.look = {...p.look, name: '跨年搭档', c1: '#e8505b', c2: '#3b7cf5', skin: 'glass', avatar: 'data:image/png;base64,' + readFileSync('../示范/示范头像.png').toString('base64')};

const {text} = exportFile(p, 'project'); readFile(text);
mkdirSync('../示范', {recursive: true}); writeFileSync('../示范/示范剧情-跨年夜.json', text); console.log('示范剧情写好了');
