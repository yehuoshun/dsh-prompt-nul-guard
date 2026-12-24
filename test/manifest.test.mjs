import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import * as entry from '../index.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (relative) => readFile(path.join(root, relative), 'utf8');

test('package manifest describes a valid host-only DSH bundle', async () => {
  const pkg = JSON.parse(await read('package.json'));
  assert.equal(pkg.name, 'dsh-prompt-nul-guard');
  assert.equal(pkg.type, 'module');
  assert.equal(pkg.exports['.'], './index.js');
  assert.equal(pkg.exports['./icon'], './icon.svg');
  assert.equal(pkg.exports['./locale/*.json'], './locale/*.json');
  assert.equal(pkg.dsh.bundle.patch, './cordis.patch.yml');
  assert.ok(pkg.files.includes('icon.svg'));
  assert.ok(pkg.files.includes('locale/'));
  assert.ok(pkg.files.includes('docs/'));
  assert.ok(pkg.engines.node);
  assert.ok(pkg.engines.dsh);
  assert.equal(entry.name, pkg.name);
  assert.equal(entry.version, pkg.version);
  assert.equal(typeof entry.apply, 'function');
});

test('cordis patch inserts a single row referencing this package', async () => {
  const patch = await read('cordis.patch.yml');
  assert.match(patch, /-\s+insert:/);
  assert.match(patch, /id:\s*prompt-nul-guard/);
  assert.match(patch, /name:\s*dsh-prompt-nul-guard/);
  assert.equal((patch.match(/^\s*-\s+id:/gm) ?? []).length, 1);
});

test('locale metadata exists and points at one-image detail documents', async () => {
  for (const locale of ['en', 'zh']) {
    const meta = JSON.parse(await read(`locale/${locale}.json`)).meta;
    assert.equal(typeof meta.title, 'string');
    assert.ok(meta.title.length > 0);
    assert.equal(typeof meta.description, 'string');
    assert.ok(meta.description.length > 20);
    assert.match(meta.detail, /^docs\/DETAIL(\.zh)?\.md$/);
    const doc = await read(meta.detail);
    const images = doc.split(/\r?\n/).filter((line) => line.trim().length > 0);
    assert.equal(images.length, 1);
    assert.match(images[0], /^!\[[^\]]*\]\(([^)]+)\)$/);
    const target = images[0].match(/\(([^)]+)\)/)[1];
    assert.equal(path.extname(target), '.svg');
    const svgPath = path.resolve(root, path.dirname(meta.detail), target);
    const svg = await readFile(svgPath, 'utf8');
    assert.match(svg, /width="640"/);
    assert.match(svg, /height="300"/);
    assert.match(svg, /viewBox="0 0 640 300"/);
    assert.doesNotMatch(svg, /<(?:text|script|foreignObject|image)\b/i);
  }
});

test('icon is a small self-contained SVG without scripts or text', async () => {
  const svg = await read('icon.svg');
  assert.match(svg, /<svg\b/);
  assert.match(svg, /viewBox="0 0 36 36"/);
  assert.doesNotMatch(svg, /<(?:text|script|foreignObject|image)\b/i);
  const info = await stat(path.join(root, 'icon.svg'));
  assert.ok(info.size <= 256 * 1024);
});
