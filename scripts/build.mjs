/**
 * 最小构建：esbuild 打包 Service Worker 与 popup，拷贝静态资源到 dist/。
 * 用法：node scripts/build.mjs [--watch]
 */
import { cp, mkdir, rm } from 'node:fs/promises';
import path from 'node:path';

import * as esbuild from 'esbuild';

const root = process.cwd();
const outdir = path.join(root, 'dist');
const watch = process.argv.includes('--watch');

await rm(outdir, { recursive: true, force: true });
await mkdir(outdir, { recursive: true });

// 静态资源不做改写，直接拷贝（watch 模式下不会跟随变化，改 HTML/CSS 需重启）
for (const source of ['manifest.json', 'src/popup/popup.html', 'src/popup/popup.css']) {
  await cp(source, path.join(outdir, path.basename(source)));
}
await cp('src/assets/icons', path.join(outdir, 'icons'), { recursive: true });

const options = {
  entryPoints: {
    background: 'src/background.ts',
    popup: 'src/popup/popup.ts',
  },
  outdir,
  bundle: true,
  format: 'esm',
  target: ['chrome116'],
  minify: !watch,
  sourcemap: watch ? 'inline' : false,
  logLevel: 'info',
};

if (watch) {
  const context = await esbuild.context(options);
  await context.watch();
  console.log('[simpleproxy] watching…（改 HTML/CSS 需重启）');
} else {
  await esbuild.build(options);
  console.log('[simpleproxy] 构建完成 → dist/');
}
