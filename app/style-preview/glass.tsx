import {useEffect, useRef, type ReactNode, type CSSProperties} from 'react';

/** Safari / Firefox 不支持把 SVG 滤镜用在背景上，只给它们普通磨砂。正式软件自带 Chromium，两个系统都有折射。 */
const refracts = typeof navigator !== 'undefined' && /Chrome\//.test(navigator.userAgent) && CSS.supports('backdrop-filter', 'url(#a)');
let seq = 0;

/** 算出圆角矩形边缘的位移图：越靠边，取样越往里偏，看起来像玻璃边缘在弯折光线。 */
function lens(w: number, h: number, r: number, depth: number) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const g = c.getContext('2d')!, img = g.createImageData(w, h), hw = w / 2, hh = h / 2;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const px = x + .5 - hw, py = y + .5 - hh;
    const qx = Math.abs(px) - hw + r, qy = Math.abs(py) - hh + r;
    const inside = -(Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r);
    let nx = 0, ny = 0;
    if (qx > 0 && qy > 0) { const l = Math.hypot(qx, qy) || 1; nx = qx / l * Math.sign(px); ny = qy / l * Math.sign(py); }
    else if (qx > qy) nx = Math.sign(px); else ny = Math.sign(py);
    const t = Math.min(1, Math.max(0, 1 - inside / depth)), m = 1 - Math.sqrt(1 - t * t), i = (y * w + x) * 4;
    img.data[i] = 128 - nx * m * 127; img.data[i + 1] = 128 - ny * m * 127; img.data[i + 2] = 128; img.data[i + 3] = 255;
  }
  g.putImageData(img, 0, 0);
  return c.toDataURL();
}

export function Glass({children, className = '', style, bend = 46}: {children: ReactNode; className?: string; style?: CSSProperties; bend?: number}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current!;
    if (!refracts) return;
    const id = 'lg' + ++seq, ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('width', '0'); svg.setAttribute('height', '0'); svg.setAttribute('aria-hidden', 'true');
    svg.style.position = 'absolute';
    document.body.append(svg);
    let last = '';
    const draw = () => {
      const w = Math.round(el.offsetWidth), h = Math.round(el.offsetHeight), key = w + 'x' + h;
      if (!w || !h || key === last) return;
      last = key;
      const r = Math.min(parseFloat(getComputedStyle(el).borderTopLeftRadius) || 0, h / 2, w / 2);
      svg.innerHTML = `<filter id="${id}" x="0" y="0" width="${w}" height="${h}" filterUnits="userSpaceOnUse" color-interpolation-filters="sRGB">
        <feImage href="${lens(w, h, r, Math.min(22, h / 2))}" x="0" y="0" width="${w}" height="${h}" result="m"/>
        <feDisplacementMap in="SourceGraphic" in2="m" scale="${bend}" xChannelSelector="R" yChannelSelector="G"/></filter>`;
      el.style.setProperty('--bend', `url(#${id})`);
    };
    const ro = new ResizeObserver(draw);
    ro.observe(el); draw();
    return () => { ro.disconnect(); svg.remove(); };
  }, [bend]);
  return <div ref={ref} className={`glass ${refracts ? 'lens' : ''} ${className}`} style={style}>{children}</div>;
}
