#!/usr/bin/env node
const path = require('path');
const fs = require('fs');
const { spawnSync } = require('child_process');
const esbuild = require('esbuild');

const args = new Set(process.argv.slice(2));
const projectRoot = path.resolve(__dirname, '..');
const outDir = path.join(projectRoot, 'out');
const distDir = path.join(projectRoot, 'dist');
const minify = args.has('--minify') || args.has('-m');
const shouldPackage = args.has('--package');
const cleanOnly = args.has('--clean');

const rm = (target) => {
  try {
    fs.rmSync(target, { recursive: true, force: true });
  } catch (err) {
    if (err?.code !== 'ENOENT') throw err;
  }
};

rm(outDir);
if (shouldPackage) rm(distDir);
if (cleanOnly) process.exit(0);

(async () => {
  try {
    await esbuild.build({
      entryPoints: [path.join(projectRoot, 'src', 'extension.js')],
      bundle: true,
      format: 'cjs',
      platform: 'node',
      external: ['vscode'],
      target: ['node18'],
      minify,
      sourcemap: !minify,
      outfile: path.join(outDir, 'extension.js')
    });
    console.log(`[cursorauto] VS Code extension ${minify ? 'built (minified)' : 'compiled'} → ${path.relative(projectRoot, path.join(outDir, 'extension.js'))}`);
  } catch (err) {
    console.error('[cursorauto] Build failed:', err.message || err);
    process.exit(1);
  }

  if (!shouldPackage) return;

  const pkg = JSON.parse(fs.readFileSync(path.join(projectRoot, 'package.json'), 'utf8'));
  const vsixName = `cursorauto-vscode-${pkg.version}.vsix`;
  const vsixPath = path.join(distDir, vsixName);
  fs.mkdirSync(distDir, { recursive: true });

  const vsceArgs = ['--no-install', 'vsce', 'package', '--no-dependencies', '--out', vsixPath];
  const result = spawnSync('npx', vsceArgs, { cwd: projectRoot, stdio: 'inherit' });
  if (result.status !== 0) {
    console.error('\n[cursorauto] vsce package failed. Ensure VSCE is installed (`npm install -g vsce`).');
    process.exit(result.status || 1);
  }
  console.log(`[cursorauto] VSIX created → ${path.relative(projectRoot, vsixPath)}`);
})();
