const { src, dest, series } = require('gulp');
const { deleteAsync } = require('del');
const zip = require('gulp-zip');
const plumber = require('gulp-plumber');
const bump = require('gulp-bump');
const jeditor = require('gulp-json-editor');
let chalk;
try { chalk = require('chalk'); } catch (_) { chalk = null; }
const fs = require('fs');
const path = require('path');

const DIST_DIR = 'dist';
const RELEASES_DIR = 'releases';

function clean() {
  return deleteAsync([`${DIST_DIR}/**`, `${RELEASES_DIR}/**`], { force: true });
}

function copy() {
  const files = [
    'manifest.json',
    'content_script.js',
    'styles.css',
    'icons/**/*',
    'PRIVACY.md',
    'LICENSE'
  ];
  return src(files, { base: '.', allowEmpty: true })
    .pipe(plumber())
    .pipe(dest(DIST_DIR));
}

// Ensure LICENSE is present in dist even if not present locally (copy from repo root)
function ensureLicense(done) {
  try {
    const local = path.resolve('LICENSE');
    const root = path.resolve('..', 'LICENSE');
    const out = path.resolve(DIST_DIR, 'LICENSE');
    let srcPath = null;
    if (fs.existsSync(local)) srcPath = local; else if (fs.existsSync(root)) srcPath = root;
    if (srcPath) {
      fs.mkdirSync(DIST_DIR, { recursive: true });
      fs.copyFileSync(srcPath, out);
      const color = (s) => (chalk && chalk.green ? chalk.green(s) : s);
      console.log(color(`LICENSE copied from ${srcPath} -> ${out}`));
    } else {
      console.warn('LICENSE not found in app or repo root; skipping copy');
    }
  } catch (e) {
    console.warn('ensureLicense error:', e?.message || e);
  }
  done();
}

function syncManifestVersion() {
  // keep manifest.json version in sync with package.json version
  const pkg = JSON.parse(fs.readFileSync(path.resolve('package.json'), 'utf8'));
  return src('manifest.json')
    .pipe(jeditor({ version: pkg.version }))
    .pipe(dest('.'));
}

function bumpVersion() {
  const type = process.env.BUMP || 'patch'; // major|minor|patch
  const color = (s) => (chalk && chalk.cyan ? chalk.cyan(s) : s);
  console.log(color(`Bumping version (${type})...`));
  return src(['./package.json'])
    .pipe(bump({ type }))
    .pipe(dest('./'));
}

function packZip() {
  const pkg = JSON.parse(fs.readFileSync(path.resolve('package.json'), 'utf8'));
  const name = `${pkg.name || 'cursor-auto'}-${pkg.version}.zip`;
  if (!fs.existsSync(RELEASES_DIR)) fs.mkdirSync(RELEASES_DIR);
  return src(`${DIST_DIR}/**/*`, { base: DIST_DIR })
    .pipe(zip(name))
    .pipe(dest(RELEASES_DIR));
}

const build = series(clean, copy, ensureLicense, syncManifestVersion);
const zipTask = series(build, packZip);
const release = series(bumpVersion, syncManifestVersion, build, packZip);

exports.clean = clean;
exports.copy = copy;
exports.bump = bumpVersion;
exports.sync = syncManifestVersion;
exports.build = build;
exports.zip = zipTask;
exports.release = release;
exports.ensureLicense = ensureLicense;
