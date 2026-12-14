// Renders the viewer in headless Chromium and checks the signal table.
// Run: node --test tools/squid-spectrum-viewer/test/
// Set CHROME to a Chromium or chrome-headless-shell binary if none is found.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {existsSync, mkdtempSync, readdirSync, rmSync} from 'node:fs';
import {tmpdir, homedir} from 'node:os';
import {join, dirname} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {gzipSync} from 'node:zlib';

const page = join(dirname(fileURLToPath(import.meta.url)), '..', 'index.html');

function findChrome() {
  if (process.env.CHROME) return process.env.CHROME;
  const cache = join(homedir(), '.cache', 'ms-playwright');
  if (existsSync(cache)) {
    for (const dir of readdirSync(cache).filter(name => name.startsWith('chromium_headless_shell-')).sort().reverse()) {
      for (const sub of readdirSync(join(cache, dir))) {
        const binary = join(cache, dir, sub, 'chrome-headless-shell');
        if (existsSync(binary)) return binary;
      }
    }
  }
  for (const name of ['chromium', 'chromium-browser', 'google-chrome', 'google-chrome-stable']) {
    try {
      return execFileSync('which', [name], {encoding: 'utf8'}).trim();
    } catch {}
  }
  throw Error('No Chromium found. Set CHROME to a Chromium binary.');
}

function render(bundle) {
  const payload = gzipSync(JSON.stringify(bundle)).toString('base64url');
  const profile = mkdtempSync(join(tmpdir(), 'squid-viewer-test-'));
  try {
    return execFileSync(findChrome(), [
      '--headless', '--disable-gpu', '--no-first-run', `--user-data-dir=${profile}`,
      '--virtual-time-budget=10000', '--dump-dom', `${pathToFileURL(page).href}#payload=${payload}`
    ], {encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 60000});
  } finally {
    rmSync(profile, {recursive: true, force: true});
  }
}

const text = html => html.replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').trim();

function table(html) {
  const status = html.match(/<section id="load-status"([^>]*)>([^<]*)/);
  assert.ok(status && / hidden/.test(status[1]), `setup did not open: ${status?.[2]}`);
  const body = html.match(/<tbody id="rows">([\s\S]*?)<\/tbody>/);
  const rows = {};
  for (const [, row] of body[1].matchAll(/<tr>([\s\S]*?)<\/tr>/g)) {
    const cells = [...row.matchAll(/<t[hd][^>]*>([\s\S]*?)<\/t[hd]>/g)].map(([, cell]) => text(cell));
    rows[cells[0]] = {excitation: cells[1], passed: cells[2], units: cells[3], share: cells[4]};
  }
  return rows;
}

const paragraph = (html, id) => text(html.match(new RegExp(`id="${id}"[^>]*>([\\s\\S]*?)</p>`))?.[1] ?? '');

// Every reporter gets the same spectra, so brightness differences come only from EC and QY.
const gaussian = (start, end, center, width) => ({
  start, values: Array.from({length: end - start + 1}, (_, i) => Number(Math.exp(-(((start + i - center) / width) ** 2)).toFixed(4)))
});
const reporter = (name, ec, qy) => ({name, ec, qy, color: '#7fdc8c', ex: gaussian(350, 600, 470, 30), em: gaussian(450, 750, 520, 30)});
const light = {id: 'blue', name: '470 nm LED', nm: 470, width: 0, flux: 1};

function bundle(reporters, sample) {
  return {
    version: 1,
    dataset: {filters: {open: {name: 'Open', t: {start: 350, values: Array(501).fill(1)}}}, reporters},
    microscopes: {
      bench: {
        name: 'Bench', custom: true, exciter: null, mirror: null, wheel: [{position: 1, optic: 'open'}],
        defaults: {lights: [light], channels: [], light: 'blue', filter: 1, channel: ''}
      }
    },
    reference: {reporter: 'Known', light, filter: 'open', description: 'Known at 470 nm'},
    configuration: {microscope: 'bench', sample, scale: 'fixed', view: 'mix', setups: {}}
  };
}

test('a reporter without EC and QY makes every reporter count as EC = QY = 1', () => {
  const html = render(bundle([reporter('Known', 50000, 0.5), reporter('Unknown', null, null)], ['Known', 'Unknown']));
  const rows = table(html);
  assert.equal(rows.Known.units, '100.00');
  assert.equal(rows.Unknown.units, '100.00');
  assert.equal(rows.Known.share, '50.0%');
  assert.equal(rows.Unknown.share, '50.0%');
  assert.match(paragraph(html, 'photophysics-note'), /Unknown has no extinction coefficient or quantum yield/);
});

test('known EC and QY count when no reporter in the sample lacks them', () => {
  const html = render(bundle(
    [reporter('Known', 50000, 0.5), reporter('Half', 25000, 0.5), reporter('Unknown', null, null)], ['Known', 'Half']
  ));
  const rows = table(html);
  assert.equal(rows.Known.units, '100.00');
  assert.equal(rows.Half.units, '50.00');
  assert.equal(paragraph(html, 'photophysics-note'), '');
});

test('a missing QY drops QY for every reporter but keeps EC', () => {
  const html = render(bundle([reporter('Known', 50000, 0.5), reporter('Half', 25000, null)], ['Known', 'Half']));
  const rows = table(html);
  assert.equal(rows.Known.units, '100.00');
  assert.equal(rows.Half.units, '50.00');
  assert.equal(rows.Known.share, '66.7%');
  assert.match(paragraph(html, 'photophysics-note'), /Half has no quantum yield/);
});

test('the brightness reference follows the same assumption when it lacks EC and QY', () => {
  const html = render(bundle([reporter('Known', null, null), reporter('Bright', 90000, 0.9)], ['Bright']));
  const rows = table(html);
  assert.equal(rows.Bright.units, '100.00');
});

test('the note lists every reporter that lacks EC and QY', () => {
  const html = render(bundle(
    [reporter('Known', 50000, 0.5), reporter('Dye A', null, null), reporter('Dye B', null, null)], ['Known', 'Dye A', 'Dye B']
  ));
  assert.match(paragraph(html, 'photophysics-note'), /^Dye A and Dye B have no extinction coefficient or quantum yield\./);
});
