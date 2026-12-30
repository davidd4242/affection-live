// 打包中控台和直播画面两个网页 → dist/web
import {build} from 'esbuild';
import {cpSync, mkdirSync, rmSync} from 'node:fs';
rmSync('dist/web', {recursive: true, force: true}); mkdirSync('dist/web/assets', {recursive: true});
const base = {outdir: 'dist/web/assets', bundle: true, minify: !process.argv.includes('--dev'), format: 'esm', jsx: 'automatic', define: {'process.env.NODE_ENV': '"production"'}, logLevel: 'warning'};
await build({...base, entryPoints: {console: 'src/web/console/index.tsx'}, target: 'chrome140'});
// OBS 28–30 自带的浏览器内核是 Chromium 103
await build({...base, entryPoints: {overlay: 'src/web/overlay/main.ts'}, target: 'chrome103'});
for (const f of ['console.html', 'overlay.html']) cpSync('src/web/' + f, 'dist/web/' + f);
console.log('网页打包好了');
