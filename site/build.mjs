/**
 * Builds the landing page into site/dist. No dependencies.
 *
 *   node site/build.mjs            build once
 *   node site/build.mjs --serve    build, then preview at http://127.0.0.1:4173/starvessel/
 *
 * Three things are read from the repository so the page cannot drift from it:
 * the sv-core source (kernel figure and line count), the sample rule in the README,
 * and the demo session strings in the UI fixture.
 */
import { createReadStream } from 'node:fs';
import { createServer } from 'node:http';
import { pipeline } from 'node:stream';
import { cp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { dirname, extname, join, normalize } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repo = dirname(here);
const dist = join(here, 'dist');
const origin = 'https://shin4.github.io/starvessel/';
const read = (path) => readFile(join(repo, path), 'utf8');

/** Reload copy and markup on every build so the preview follows edits. */
const fresh = (file) => import(`${pathToFileURL(join(here, file)).href}?t=${Date.now()}`);

async function kernel() {
  const names = ['lib', 'loop_fsm', 'context', 'tree', 'rules'];
  const files = await Promise.all(names.map(async (name) => ({
    name: `${name}.rs`,
    lines: (await read(`crates/sv-core/src/${name}.rs`)).replace(/\n$/, '').split('\n'),
  })));
  const listed = await read('crates/sv-core/src/lib.rs');
  const modules = [...listed.matchAll(/mod (\w+);/g)].map((m) => m[1]);
  const missing = modules.filter((name) => !names.includes(name));
  if (missing.length) throw new Error(`sv-core has modules the kernel figure does not draw: ${missing}`);
  return { ref: process.env.GITHUB_SHA ?? 'main', files };
}

/** The same figure as a plain image, for readers without JavaScript. */
function kernelSvg({ files }) {
  const rows = files.flatMap(({ lines }) => [...lines, '', '', '']);
  const perColumn = Math.ceil(rows.length / 11);
  const bars = rows.map((line, i) => {
    const text = line.trimEnd();
    const indent = text.length - text.trimStart().length;
    const x = Math.floor(i / perColumn) * 122 + indent;
    return text.length > indent ? `M${x} ${(i % perColumn) * 3 + 1}h${Math.min(text.length, 112) - indent}` : '';
  }).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1334 ${perColumn * 3}"><path d="${bars}" stroke="#111110" stroke-width="1.5"/></svg>\n`;
}

const sampleRule = async (file) => {
  const block = (await read(file)).match(/```toml\n(id = "rust-cargo-check"[\s\S]*?)```/);
  if (!block) throw new Error(`${file} no longer contains the cargo-check rule`);
  return block[1].trimEnd();
};

export async function build() {
  const [{ copy, display, fromFixture, links }, { page }] = await Promise.all([fresh('copy.mjs'), fresh('page.mjs')]);
  const [core, fixture, glyphs, ruleZh, ruleEn] = await Promise.all([
    kernel(),
    read('apps/ui/src/core/fixture-client.ts'),
    readFile(join(here, 'assets/fonts/han.txt'), 'utf8'),
    sampleRule('README.md'),
    sampleRule('README.en.md'),
  ]);

  const stale = [...fromFixture(copy.zh), ...fromFixture(copy.en)].filter((text) => !fixture.includes(text));
  if (stale.length) throw new Error(`Not in the demo session any more:\n${stale.join('\n')}`);
  const absent = [...new Set(display.join(''))].filter((c) => c > '\u2E7F' && !glyphs.includes(c));
  if (absent.length) throw new Error(`Rerun site/subset-font.sh, missing glyphs: ${absent.join('')}`);

  const lines = core.files.reduce((sum, file) => sum + file.lines.length, 0).toLocaleString('en-US');
  const gate = `const r = document.documentElement; r.classList.add('js'); if (matchMedia('(prefers-reduced-motion: no-preference) and (min-height: 520px)').matches) r.classList.add('live');`;
  const gateHash = `sha256-${createHash('sha256').update(gate).digest('base64')}`;
  const shared = { links, origin, lines, gate, gateHash };

  await rm(dist, { recursive: true, force: true });
  await mkdir(join(dist, 'en'), { recursive: true });
  await Promise.all([
    writeFile(join(dist, 'index.html'), page({ ...shared, t: copy.zh, code: 'zh', root: './', rule: ruleZh })),
    writeFile(join(dist, 'en/index.html'), page({ ...shared, t: copy.en, code: 'en', root: '../', rule: ruleEn })),
    writeFile(join(dist, 'kernel.json'), JSON.stringify(core)),
    writeFile(join(dist, 'kernel.svg'), kernelSvg(core)),
    writeFile(join(dist, 'sitemap.xml'), `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n  <url><loc>${origin}</loc></url>\n  <url><loc>${origin}en/</loc></url>\n</urlset>\n`),
    cp(join(here, 'site.css'), join(dist, 'site.css')),
    cp(join(here, 'site.js'), join(dist, 'site.js')),
    cp(join(here, 'assets'), join(dist, 'assets'), { recursive: true, filter: (path) => !path.endsWith('han.txt') }),
  ]);
  // Use the same covers as the README when the browser requires a second click.
  for (const name of ['porthole-demo-zh.webp', 'en/porthole-demo-en.webp']) {
    await cp(join(repo, 'docs/assets', name), join(dist, 'assets/img', name.split('/').pop()));
  }
  return lines;
}

const types = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.jpg': 'image/jpeg',
  '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8', '.xml': 'application/xml',
};

/** Rebuild only when a source file changed, and never twice at once. */
let built = Date.now(), building = null;
async function refresh() {
  const sources = ['copy.mjs', 'page.mjs', 'site.css', 'site.js', 'assets/fonts/han.woff2'];
  const changed = Math.max(...(await Promise.all(sources.map((file) => stat(join(here, file))))).map((s) => s.mtimeMs));
  if (changed > built) {
    built = Date.now();
    building = build();
  }
  await building;
}

// Preview the same single-range requests used by native players for seeking on Pages.
async function serveMovie(req, res, file) {
  const { size } = await stat(file);
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '');
  const headers = { 'Content-Type': 'video/mp4', 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store' };
  let start = 0, end = size - 1;
  if (range) {
    start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
    if (range[1] && range[2]) end = Math.min(end, Number(range[2]));
    if (start > end) return res.writeHead(416, { 'Content-Range': `bytes */${size}` }).end();
    headers['Content-Range'] = `bytes ${start}-${end}/${size}`;
  }
  res.writeHead(range ? 206 : 200, { ...headers, 'Content-Length': end - start + 1 });
  if (req.method === 'HEAD') return res.end();
  pipeline(createReadStream(file, { start, end }), res, (error) => {
    if (error && error.code !== 'ERR_STREAM_PREMATURE_CLOSE') console.error(error);
  });
}

function serve(port) {
  createServer(async (req, res) => {
    const { pathname } = new URL(req.url, 'http://localhost');
    if (!pathname.startsWith('/starvessel/')) return res.writeHead(302, { location: '/starvessel/' }).end();
    let file = normalize(decodeURIComponent(pathname.slice('/starvessel/'.length))) || '.';
    if (file.startsWith('..')) return res.writeHead(403).end();
    if (file === '.' || file.endsWith('/')) file = join(file, 'index.html');
    try {
      if (file.endsWith('.html')) await refresh();
      if (file.endsWith('.mp4')) return await serveMovie(req, res, join(dist, file));
      const body = await readFile(join(dist, file));
      res.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-store' }).end(body);
    } catch (error) {
      if (error.code !== 'ENOENT') console.error(error);
      res.writeHead(error.code === 'ENOENT' ? 404 : 500).end(String(error.message));
    }
  }).listen(port, '127.0.0.1', () => console.log(`http://127.0.0.1:${port}/starvessel/`));
}

console.log(`site/dist built, sv-core ${await build()} lines`);
if (process.argv.includes('--serve')) serve(Number(process.env.PORT) || 4173);
