// 打包网页和桌面主程序 → dist/web、dist/main.cjs
import {execFileSync} from 'node:child_process';
import {mkdirSync} from 'node:fs';
import {build} from 'esbuild';

const dev = process.argv.includes('--dev');

execFileSync(process.execPath, ['scripts/build-web.mjs', ...(dev ? ['--dev'] : [])], {stdio: 'inherit'});
mkdirSync('dist', {recursive: true});

await build({
  entryPoints: ['src/electron/main.ts'],
  outfile: 'dist/main.cjs',
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  external: ['electron', 'bufferutil', 'utf-8-validate'],
  minify: !dev,
  sourcemap: dev,
  logLevel: 'warning',
});

// 单独打出开发态冒烟脚本；electron-builder.yml 只收 dist/main.cjs，不把它打进安装包
await build({
  entryPoints: ['src/electron/smoke.ts'],
  outfile: 'dist/smoke.cjs',
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  external: ['electron'],
  minify: false,
  logLevel: 'warning',
});

console.log('主程序打包好了');
