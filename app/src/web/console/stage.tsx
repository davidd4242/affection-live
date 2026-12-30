import {useEffect, useRef} from 'react';
import type {OverlayState} from '../../shared/types.ts';
import {mountOverlay, type Overlay} from '../overlay/render.ts';
import {onFx, onOverlay} from './net';

/** 示意用的游戏画面；真正进 OBS 的只有上面那层，背景是透明的。 */
function scene() {
  let r = 11; const rnd = () => (r = (r * 16807) % 2147483647) / 2147483647;
  const burst = (x: number, y: number, size: number, c: string) => {
    let o = '';
    for (let i = 0; i < 26; i++) {
      const a = i / 26 * Math.PI * 2, k = size * (.78 + rnd() * .3), ex = x + Math.cos(a) * k, ey = y + Math.sin(a) * k + size * .12;
      o += `<path d="M${x + Math.cos(a) * size * .2} ${y + Math.sin(a) * size * .2}Q${x + Math.cos(a) * k * .7} ${y + Math.sin(a) * k * .62} ${ex} ${ey}"/><circle cx="${ex}" cy="${ey}" r="5" fill="${c}" stroke="none"/>`;
    }
    return `<g stroke="${c}" stroke-width="4" fill="none" stroke-linecap="round">${o}</g>`;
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
    <rect width="1920" height="1080" fill="url(#sky)"/>${burst(1450, 250, 210, '#FFD9A0')}${burst(1080, 170, 130, '#F7A6BE')}${burst(1730, 430, 120, '#B9C6FF')}
    ${row(800, 60, 240, 90, '#4B4078', '#E9B48C')}${row(850, 40, 170, 130, '#2F2C5C', '#FFCF8F')}<rect y="850" width="1920" height="230" fill="url(#sea)"/>
    ${Array.from({length: 34}, () => `<rect x="${rnd() * 1900}" y="${866 + rnd() * 190}" width="${40 + rnd() * 150}" height="3" rx="1.5" fill="#F2B79B" opacity="${.12 + rnd() * .35}"/>`).join('')}</svg>`;
}
const SCENE = {__html: scene()};

/** demo 有内容时只演示给自己看，不跟引擎走（外观页用） */
export function Stage({clear, demo, onReady}: {clear: boolean; demo?: OverlayState; onReady?: (o: Overlay) => void}) {
  const host = useRef<HTMLDivElement>(null), view = useRef<Overlay | null>(null), own = !!demo;
  useEffect(() => {
    const layer = host.current!.querySelector<HTMLElement>('.layer')!, root = layer.shadowRoot ?? layer.attachShadow({mode: 'open'}), box = document.createElement('div'), style = document.createElement('link');
    // 画面和中控台的样式互不影响：放进独立的影子节点，用的是同一份 overlay.css
    style.rel = 'stylesheet'; style.href = new URL('overlay.css', import.meta.url).href; box.style.visibility = 'hidden'; style.onload = () => { box.style.visibility = ''; }; root.replaceChildren(style, box);
    const v = view.current = mountOverlay(box), ov = box.firstElementChild as HTMLElement;
    const size = () => { ov.style.transform = `scale(${host.current!.clientWidth / 1920})`; }, ro = new ResizeObserver(size); ro.observe(host.current!); size();
    const offs = own ? [] : [onOverlay(s => v.state(s)), onFx(f => v.fx(f))];
    onReady?.(v);
    return () => { ro.disconnect(); offs.forEach(f => f()); v.dispose(); };
  }, []);
  useEffect(() => { if (demo) view.current?.state(demo); }, [demo]);
  return <div ref={host} className={'stage' + (clear ? ' clear' : '')}><div className="scene" dangerouslySetInnerHTML={SCENE}/><div className="layer"/></div>;
}
