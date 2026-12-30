import {useEffect, useRef} from 'react';
import {get, onFx, QUESTION, TITLES, type State} from './sim';

/** 示意用的游戏画面；真正输出给 OBS 的只有上面那层，背景是透明的。 */
function scene() {
  let r = 11; const rnd = () => (r = (r * 16807) % 2147483647) / 2147483647;
  const burst = (x: number, y: number, size: number, c: string, d: string) => {
    let o = '';
    for (let i = 0; i < 26; i++) {
      const a = i / 26 * Math.PI * 2, k = size * (.78 + rnd() * .3), ex = x + Math.cos(a) * k, ey = y + Math.sin(a) * k + size * .12;
      o += `<path d="M${x + Math.cos(a) * size * .2} ${y + Math.sin(a) * size * .2}Q${x + Math.cos(a) * k * .7} ${y + Math.sin(a) * k * .62} ${ex} ${ey}"/><circle cx="${ex}" cy="${ey}" r="5" fill="${c}" stroke="none"/>`;
    }
    return `<g stroke="${c}" stroke-width="4" fill="none" stroke-linecap="round" class="burst" style="animation-delay:${d};transform-origin:${x}px ${y}px">${o}</g>`;
  };
  const row = (base: number, min: number, max: number, w: number, fill: string, lit: string) => {
    let o = '', x = -20;
    while (x < 1940) {
      const bw = w * (.7 + rnd() * .8), h = min + rnd() * (max - min);
      o += `<rect x="${x}" y="${base - h}" width="${bw}" height="${h + 400}" fill="${fill}"/>`;
      for (let yy = base - h + 24; yy < base - 14; yy += 34) for (let xx = x + 16; xx < x + bw - 20; xx += 30) if (rnd() < .3) o += `<rect x="${xx}" y="${yy}" width="11" height="15" fill="${lit}"/>`;
      x += bw + 4;
    }
    return o;
  };
  return `<svg viewBox="0 0 1920 1080" preserveAspectRatio="xMidYMid slice" aria-hidden="true"><defs>
    <linearGradient id="sky" x2="0" y2="1"><stop stop-color="#1B2450"/><stop offset=".62" stop-color="#5A4A86"/><stop offset="1" stop-color="#C77F8E"/></linearGradient>
    <linearGradient id="sea" x2="0" y2="1"><stop stop-color="#6B5487"/><stop offset="1" stop-color="#1C2145"/></linearGradient></defs>
    <rect width="1920" height="1080" fill="url(#sky)"/>
    ${burst(1450, 250, 210, '#FFD9A0', '0s')}${burst(1080, 170, 130, '#F7A6BE', '1.1s')}${burst(1730, 430, 120, '#B9C6FF', '2s')}
    ${row(800, 60, 240, 90, '#4B4078', '#E9B48C')}${row(850, 40, 170, 130, '#2F2C5C', '#FFCF8F')}
    <rect y="850" width="1920" height="230" fill="url(#sea)"/>
    ${Array.from({length: 34}, () => `<rect x="${rnd() * 1900}" y="${866 + rnd() * 190}" width="${40 + rnd() * 150}" height="3" rx="1.5" fill="#F2B79B" opacity="${.12 + rnd() * .35}"/>`).join('')}
  </svg>`;
}

const HEART = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20.6C5.2 16 2.6 12.4 2.6 8.7 2.6 5.8 4.8 3.7 7.5 3.7c1.8 0 3.5.9 4.5 2.5 1-1.6 2.7-2.5 4.5-2.5 2.7 0 4.9 2.1 4.9 5 0 3.7-2.6 7.3-9.4 11.9z"/></svg>';
const opt = (i: number) => `<div class="opt o${i + 1}"><div class="base"></div><div class="tank"><div class="fill"><svg class="wave" viewBox="0 0 1200 28" preserveAspectRatio="none"><path d="M0 14C75 0 225 0 300 14S525 28 600 14 825 0 900 14s225 14 300 0V28H0z"/><path class="crest" d="M0 14C75 0 225 0 300 14S525 28 600 14 825 0 900 14s225 14 300 0"/></svg></div></div>
  <div class="txt"><div class="top"><b class="no">${i + 1}</b><span class="cnt"><b>0</b> 票</span></div><strong>${TITLES[i]}</strong><p>发送弹幕 ${i + 1}，投 ${i + 1} 号选项</p></div></div>`;

export function Stage({clear}: {clear: boolean}) {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = host.current!, $ = <T extends Element = HTMLElement>(q: string) => el.querySelector(q) as T;
    const ov = $('.ov'), ring = $<SVGCircleElement>('.ring .go'), secs = $('.ring b'), bar = $('.aff .bar i'), num = $('.aff .val');
    const opts = [$('.o1'), $('.o2')], fills = opts.map(o => o.querySelector('.fill') as HTMLElement), cnts = opts.map(o => o.querySelector('.cnt b') as HTMLElement);
    const size = () => { ov.style.transform = `scale(${el.clientWidth / 1920})`; };
    const ro = new ResizeObserver(size); ro.observe(el); size();

    const cur = {f: [0, 0], v: [0, 0], aff: get().aff, left: get().left};
    let raf = 0, last = performance.now();
    const ease = (from: number, to: number, dt: number, tau: number) => { const x = to + (from - to) * Math.exp(-dt / tau); return Math.abs(x - to) < .0004 ? to : x; };
    const frame = (now: number) => {
      const dt = Math.min(.1, (now - last) / 1000), s: State = get(); last = now;
      const sum = Math.max(s.votes[0] + s.votes[1], s.set.floor, 1), open = s.phase !== 'idle';
      ov.dataset.phase = s.phase; ov.dataset.win = String(s.winner); ov.dataset.dir = s.set.dir; ov.dataset.hot = String(s.phase === 'vote' && s.left <= 5);
      ov.style.setProperty('--base', s.set.base + '%');
      for (const i of [0, 1]) {
        const goal = s.phase === 'result' ? (s.winner === i + 1 ? 1 : 0) : open ? s.votes[i] / sum : cur.f[i];
        cur.f[i] = ease(cur.f[i], goal, dt, .3);
        if (s.phase === 'ask') { cur.f[i] = 0; cur.v[i] = 0; }
        cur.v[i] = ease(cur.v[i], s.votes[i], dt, .18);
        const off = (1 - cur.f[i]) * 100;
        fills[i].style.transform = s.set.dir === 'up' ? `translateY(${off}%)` : `translateX(${-off}%)`;
        cnts[i].textContent = String(Math.round(cur.v[i]));
      }
      cur.aff = ease(cur.aff, s.aff, dt, .26);
      bar.style.transform = `translateX(${cur.aff - 100}%)`; num.textContent = String(Math.round(cur.aff));
      cur.left = s.phase === 'ask' ? s.total : ease(cur.left, s.left, dt, .09);
      ring.style.strokeDashoffset = String(100 - cur.left / s.total * 100);
      secs.textContent = s.phase === 'count' ? '…' : String(Math.ceil(s.left));
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);

    const pop = (at: Element, text: string, cls: string, dy: number) => {
      const p = document.createElement('div'); p.className = 'pop ' + cls; p.textContent = text; at.append(p);
      p.animate([{opacity: 0, transform: 'translateY(24px) scale(.7)'}, {opacity: 1, transform: 'translateY(0) scale(1.06)', offset: .18}, {opacity: 1, transform: `translateY(${dy * .4}px) scale(1)`, offset: .6}, {opacity: 0, transform: `translateY(${dy}px) scale(1)`}], {duration: 1500, easing: 'cubic-bezier(.2,.7,.3,1)'}).onfinish = () => p.remove();
    };
    const off = onFx(f => {
      if (f.type === 'gift' && f.side) pop(opts[f.side - 1], f.text, 'gift', -70);
      if (f.type === 'aff') pop($('.aff'), (f.delta > 0 ? '+' : '−') + Math.abs(f.delta), f.delta > 0 ? 'rise' : 'fall', -60);
    });
    return () => { cancelAnimationFrame(raf); ro.disconnect(); off(); };
  }, []);
  return <div ref={host} className={'stage' + (clear ? ' clear' : '')}>
    <div className="scene" dangerouslySetInnerHTML={SCENE}/>
    <div dangerouslySetInnerHTML={OVERLAY}/>
  </div>;
}
const SCENE = {__html: scene()};
const OVERLAY = {__html: `<div class="ov" data-phase="idle"><div class="aff"><div class="ava">${HEART}</div><div class="who"><span>角色名</span><b class="val">56</b></div><div class="bar"><i></i></div></div>
  <div class="ask"><h3>${QUESTION}</h3><div class="ring"><svg viewBox="0 0 36 36"><circle cx="18" cy="18" r="15.9155"/><circle class="go" cx="18" cy="18" r="15.9155" pathLength="100"/></svg><b>20</b></div></div>
  <div class="opts">${opt(0)}${opt(1)}</div></div>`};
