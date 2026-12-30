// 把风格预览打成一个可以直接双击打开的 HTML
import {build} from 'esbuild';
import {writeFileSync, mkdirSync} from 'node:fs';
const out = await build({entryPoints: ['style-preview/index.tsx', 'style-preview/preview.css'], bundle: true, minify: true, write: false, outdir: 'x', jsx: 'automatic', target: 'es2022', define: {'process.env.NODE_ENV': '"production"'}, loader: {'.woff2': 'dataurl', '.woff': 'empty'}, logLevel: 'warning'});
const get = e => out.outputFiles.filter(f => f.path.endsWith(e)).map(f => f.text).join('\n');
const js = get('.js').replace(/<\/script/gi, '<\\/script'), css = get('.css').replace(/,\s*url\("data:font\/woff;[^"]*"\)\s*format\("woff"\)/g, '');
mkdirSync('dist', {recursive: true});
const html = `<!doctype html><html lang="zh-Hans"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>界面风格预览</title><style>${css}</style></head><body><div id="root"></div><script>${js}</script></body></html>`;
writeFileSync('dist/界面风格预览.html', html);
console.log('ok', Math.round(html.length / 1024) + ' KB');
