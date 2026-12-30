import type {Fx, OverlayState} from '../../shared/types.ts';

/** 直播画面。OBS 页面和中控台里的小预览共用这一份，保证两边长得一样。
    画布固定 1920×1080，外面怎么缩放都不影响比例。 */
export type Overlay = {state(s: OverlayState): void; fx(f: Fx): void; dispose(): void};

const HEART = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20.6C5.2 16 2.6 12.4 2.6 8.7 2.6 5.8 4.8 3.7 7.5 3.7c1.8 0 3.5.9 4.5 2.5 1-1.6 2.7-2.5 4.5-2.5 2.7 0 4.9 2.1 4.9 5 0 3.7-2.6 7.3-9.4 11.9z"/></svg>';
const WAVE = 'M0 14C75 0 225 0 300 14S525 28 600 14 825 0 900 14s225 14 300 0';
const opt = (n: number) => `<div class="opt o${n}"><div class="tank"><div class="fill"><svg class="wave" viewBox="0 0 1200 28" preserveAspectRatio="none"><path d="${WAVE}V28H0z"/><path class="crest" d="${WAVE}"/></svg></div></div>
  <div class="txt"><div class="top"><b class="no">${n}</b><span class="cnt"><b>0</b><small>票</small></span></div><strong></strong><p>发送弹幕 ${n}，投 ${n} 号选项</p></div></div>`;
const HTML = `<div class="aff"><div class="ava">${HEART}</div><div class="who"><span></span><b></b></div><div class="bar"><i></i></div></div>
  <div class="strip"></div><div class="hud"><div class="face">${HEART}</div><div class="cap nm"><span></span></div>
    <div class="cap num"><div class="tube"><i></i></div><em>${HEART}</em><b><span></span><small>/100</small></b><u><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 6v12M6 12h12"/></svg></u></div></div>
  <div class="deck"><div class="ask"><h3></h3><div class="ring"><svg viewBox="0 0 36 36"><circle cx="18" cy="18" r="15.9155"/><circle class="go" cx="18" cy="18" r="15.9155" pathLength="100"/></svg><b></b></div></div><div class="opts">${opt(1)}${opt(2)}</div></div>
  <div class="fin"><i>${HEART}</i><b></b></div>`;

const SPEED = {slow: 1.4, normal: 1, fast: .65};
/** 朝目标平滑靠近，和帧率无关 */
const ease = (from: number, to: number, dt: number, tau: number) => { const x = to + (from - to) * Math.exp(-dt / tau); return Math.abs(x - to) < .0005 ? to : x; };
/** 混色在这里算好：老版本 OBS 的浏览器不认 color-mix */
const rgb = (hex: string) => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
const glassy = (hex: string, a: number) => `rgba(${rgb(hex).join(',')},${a.toFixed(3)})`;
const lighter = (hex: string, k: number) => `rgb(${rgb(hex).map(x => Math.round(x + (255 - x) * k)).join(',')})`;
const darker = (hex: string, k: number) => `rgb(${rgb(hex).map(x => Math.round(x * (1 - k))).join(',')})`;
/** 字太多时缩小，直到放得下 */
function fit(el: HTMLElement, max: number, min: number, room: () => boolean) {
  let n = max; el.style.fontSize = n + 'px';
  while (n > min && !room()) el.style.fontSize = (n -= 2) + 'px';
}

export function mountOverlay(host: HTMLElement): Overlay {
  const ov = document.createElement('div'); ov.className = 'ov boot'; ov.style.visibility = 'hidden'; ov.dataset.phase = 'idle'; ov.innerHTML = HTML; host.append(ov);
  const $ = <T extends Element = HTMLElement>(q: string) => ov.querySelector(q) as T;
  const aff = $('.aff'), ava = $('.ava'), who = $('.who span'), val = $('.who b'), bar = $('.bar i'), title = $('.ask h3'), ring = $('.ring'), go = $<SVGCircleElement>('.go'), secs = $('.ring b'), hud = $('.hud'), face = $('.face'), nick = $('.nm span'), num = $('.num'), hval = $('.num b span'), tube = $('.tube i'), fin = $('.fin'), finText = $('.fin b');
  const opts = [$('.o1'), $('.o2')], fills = opts.map(o => o.querySelector('.fill') as HTMLElement), nums = opts.map(o => o.querySelector('.cnt b') as HTMLElement), names = opts.map(o => o.querySelector('strong') as HTMLElement);
  const cur = {f: [0, 0], v: [0, 0], aff: -1, left: 0};
  /** 样式和第一份状态都到了才露面，免得先闪一下空的选项框；那几帧不做过渡 */
  let boot = 1;
  let s: OverlayState | null = null, fresh = true, raf = 0, last = performance.now(), textKey = '', nickKey = '', avatar = '', finTimer = 0, ended = '';
  /** 只在变了的时候写页面，空闲时几乎不占资源 */
  const seen = new Map<Element, Record<string, string>>();
  const text = (el: Element, v: string) => { if (el.textContent !== v) el.textContent = v; };
  const css = (el: HTMLElement | SVGElement, k: string, v: string) => { const m = seen.get(el) ?? {}; if (m[k] !== v) { m[k] = v; seen.set(el, m); el.style.setProperty(k, v); } };

  const words = () => {
    const v = s!.vote!, key = JSON.stringify([v.question, v.options, s!.look.layout, s!.look.showQuestion]);
    if (key === textKey) return; textKey = key;
    text(title, v.question); fit(title, 54, 30, () => title.scrollWidth <= 1180);
    names.forEach((n, i) => { const wide = s!.look.layout === 'column'; text(n, v.options[i]); fit(n, wide ? 48 : 52, 26, () => n.scrollHeight <= (wide ? 62 : 128) && n.scrollWidth <= n.clientWidth + 1); });
  };
  /** 横条里的名字：先缩小，再放不下才用省略号 */
  const naming = () => { const k = s!.look.name + s!.look.barStyle; if (k === nickKey) return; nickKey = k; text(nick, s!.look.name); fit(nick, 34, 24, () => nick.scrollWidth <= nick.clientWidth + 1); };
  const frame = (now: number) => {
    raf = requestAnimationFrame(frame);
    if (boot && s && getComputedStyle(ov).position === 'absolute' && ++boot > 3) { boot = 0; ov.classList.remove('boot'); ov.style.visibility = ''; textKey = nickKey = ''; naming(); if (s.vote) words(); }
    const dt = Math.min(.1, (now - last) / 1000); last = now; if (!s) return;
    const v = s.vote, sp = SPEED[s.look.speed];
    if (cur.aff < 0) cur.aff = s.aff;
    cur.aff = ease(cur.aff, s.aff, dt, .26 * sp); const at = `translateX(${(cur.aff - 100).toFixed(2)}%)`, n = String(Math.round(cur.aff)); css(bar, 'transform', at); css(tube, 'transform', at); text(val, n); text(hval, n);
    if (!v) return;
    const sum = Math.max(v.votes[0] + v.votes[1], s.floor, 1);
    for (const i of [0, 1]) {
      const goal = v.phase === 'result' ? (v.winner === i + 1 ? 1 : 0) : v.votes[i] / sum;
      if (v.phase === 'ask') cur.f[i] = cur.v[i] = 0; else { cur.f[i] = ease(cur.f[i], goal, dt, .3 * sp); cur.v[i] = ease(cur.v[i], v.votes[i], dt, .18 * sp); }
      const off = ((1 - cur.f[i]) * 100).toFixed(2);
      css(fills[i], 'transform', s.look.fill === 'up' ? `translateY(${off}%)` : `translateX(-${off}%)`); text(nums[i], String(Math.round(cur.v[i])));
    }
    const left = v.running ? Math.max(0, v.left - (Date.now() - v.at)) : v.left;
    cur.left = v.phase === 'ask' ? v.total : ease(cur.left, left, dt, .09);
    css(go, 'stroke-dashoffset', (100 - cur.left / Math.max(1, v.total) * 100).toFixed(2));
    text(secs, v.phase === 'count' ? '…' : v.phase === 'choose' ? '?' : v.phase === 'result' ? '' : String(Math.ceil(left / 1000)));
    ring.dataset.hot = String(v.phase === 'vote' && left <= 10_000 && v.running); ring.dataset.wide = String(left >= 100_000);
  };
  raf = requestAnimationFrame(frame);

  const pop = (at: Element, words: string, cls: string, dy: number) => {
    const p = document.createElement('div'); p.className = 'pop ' + cls; p.textContent = words; at.append(p);
    p.animate([{opacity: 0, transform: 'translateY(24px) scale(.7)'}, {opacity: 1, transform: 'translateY(0) scale(1.06)', offset: .18}, {opacity: 1, transform: `translateY(${dy * .4}px) scale(1)`, offset: .6}, {opacity: 0, transform: `translateY(${dy}px) scale(1)`}], {duration: 1500 * (s ? SPEED[s.look.speed] : 1), easing: 'cubic-bezier(.2,.7,.3,1)'}).onfinish = () => p.remove();
  };
  return {
    state(n) {
      s = n; const l = n.look, v = n.vote;
      ov.dataset.phase = v ? v.phase : 'idle'; ov.dataset.win = String(v?.winner ?? 0); ov.dataset.hold = String(!!v?.paused);
      Object.assign(ov.dataset, {dir: l.fill, skin: l.skin, layout: l.layout, place: l.place, bar: l.bar, style: l.barStyle, ask: String(l.showQuestion)});
      css(ov, '--c1', l.c1); css(ov, '--c2', l.c2); for (const [i, c] of [[1, l.c1], [2, l.c2]] as const) { css(ov, '--t' + i, glassy(c, l.base / 100 * (l.skin === 'glass' ? .72 : 1))); css(ov, '--l' + i, lighter(c, .18)); } css(ov, '--scale', String(l.scale / 100)); css(ov, '--sp', String(SPEED[l.speed]));
      css(ov, '--s0', glassy(l.barColor, .88)); css(ov, '--s1', darker(l.barColor, .2)); css(ov, '--s2', lighter(l.barColor, .5));
      text(who, l.name); naming();
      if (avatar !== l.avatar) { avatar = l.avatar; for (const a of [ava, face]) { a.style.backgroundImage = avatar ? `url("${avatar}")` : ''; a.classList.toggle('pic', !!avatar); } }
      if (v) words();
      // 结局亮相几秒就退开，不挡住后面的画面；刚打开页面时已经走到的结局不再演一次
      if (fresh) { fresh = false; ended = n.ending; }
      if (n.ending !== ended) { ended = n.ending; clearTimeout(finTimer); if (ended) { text(finText, ended); fit(finText, 76, 36, () => finText.scrollWidth <= 1300); fin.dataset.on = 'true'; finTimer = window.setTimeout(() => { fin.dataset.on = 'false'; }, 7000); } else fin.dataset.on = 'false'; }
    },
    fx(f) {
      if (f.type === 'gift' && s?.vote) pop(opts[f.side - 1], '+' + f.votes, 'gift', -70);
      if (f.type === 'aff' && f.delta && s && s.look.bar !== 'off') {
        const top = s.look.barStyle === 'top'; pop(top ? num : aff, (f.delta > 0 ? '+' : '−') + Math.abs(f.delta), f.delta > 0 ? 'rise' : 'fall', top ? -10 : -50);
        if (top) hud.querySelectorAll('em,u').forEach((e, i) => e.animate([{transform: 'scale(1)'}, {transform: i ? 'scale(1.3) rotate(90deg)' : 'scale(1.28)', offset: .35}, {transform: i ? 'scale(1) rotate(90deg)' : 'scale(1)'}], {duration: 520 * SPEED[s!.look.speed], easing: 'cubic-bezier(.3,.8,.4,1)'}));
      }
    },
    dispose() { cancelAnimationFrame(raf); clearTimeout(finTimer); ov.remove(); },
  };
}
