// Run from the checkout with node --test tools/browser-checks/test/*.test.mjs
import {inflateSync} from 'node:zlib';
import {test, before, after} from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createServer} from 'node:http';
import {existsSync, readFileSync, mkdtempSync, rmSync, readdirSync} from 'node:fs';
import {join, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {tmpdir, homedir} from 'node:os';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const page = join(root, 'index.html');
const mime = {js:'text/javascript', css:'text/css', html:'text/html', svg:'image/svg+xml',
  jpg:'image/jpeg', png:'image/png', gif:'image/gif', avif:'image/avif', webp:'image/webp'};
const missing = new Set();

function chrome() {
  if (process.env.CHROME) return process.env.CHROME;
  const dir = join(homedir(), '.cache/ms-playwright');
  if (existsSync(dir)) {
    for (const folder of readdirSync(dir).sort().reverse()) {
      const file = join(dir, folder, 'chrome-headless-shell-linux64/chrome-headless-shell');
      if (existsSync(file)) return file;
    }
  }
  return 'chromium';
}

// Serve the actual files over loopback so canvas reads are same-origin.
const server = createServer((req, res) => {
  const name = new URL(req.url, 'http://localhost').pathname.slice(1);
  if (!/^[\w.\/-]+$/.test(name) || name.includes('..') || !existsSync(join(root, name))) {
    if (name !== 'favicon.ico') missing.add(name);
    res.writeHead(404).end();
    return;
  }
  const ext = name.split('.').pop();
  res.setHeader('content-type', mime[ext] || 'application/octet-stream');
  if (name === 'index.html') {
    const source = readFileSync(page, 'utf8');
    res.end(source.replace('</body>', '<script>(' + inspect.toString() + ')()</script></body>'));
  } else {
    res.end(readFileSync(join(root, name)));
  }
});

function inspect() {
  const get = id => document.getElementById(id);
  const poll = setInterval(async () => {
    if (!document.documentElement.hasAttribute('data-ready')) return;
    clearInterval(poll);
    const rows = {};
    for (const tr of document.querySelectorAll('tr[data-format]')) {
      rows[tr.dataset.format] = Object.fromEntries([...tr.querySelectorAll('[data-check]')].map(td =>
        [td.dataset.check, td.dataset.state]));
    }
    get('format-jpeg').click();
    const details = get('details-jpeg').innerText;
    get('filter').value = 'jpeg';
    get('filter').dispatchEvent(new Event('input'));
    const matches = [...document.querySelectorAll('tr[data-format]')].filter(row => row.offsetHeight).map(row => row.dataset.format);
    get('motif').value = 'art';
    get('motif').dispatchEvent(new Event('change'));
    get('encoding').value = 'webp';
    get('encoding').dispatchEvent(new Event('change'));
    get('filter').value = '';
    get('filter').dispatchEvent(new Event('input'));
    const table = document.querySelector('.scroll');
    const tableOverflow = table.scrollWidth - table.clientWidth;
    get('format-gif').click();
    const choice = document.querySelector('#details-gif select');
    choice.value = 'fail';
    choice.dispatchEvent(new Event('change'));
    const verdict = document.querySelector('[data-format=gif] [data-check=animation]').dataset.state;
    get('format-png').click();
    const pairs = [...get('details-png').querySelectorAll('.test-line')].map(line =>
      [...line.querySelectorAll('img')].map(img => img.src)).filter(pair => pair.length === 2);
    const wrong = {reference:'chart', tolerance:0};
    inspectPixels(document.querySelector('img[src="images/srgb.png"]'),wrong);

    let download;
    document.addEventListener('click', event => {
      if (event.target.download) {
        event.preventDefault();
        download = event.target.href;
      }
    });
    get('save').click();
    const saved = await (await fetch(download)).json();
    const review = saved.images.gif.find(check => check.group === 'animation');
    const api = saved.apis.WebGPU;
    const result = {rows, matches, details, verdict, tableOverflow, wrong, review, api, pairs, text: document.body.innerText,
      reference: get('reference').getAttribute('src'), sample: get('sample').getAttribute('src'),
      links: [...document.links].map(a => a.getAttribute('href'))};
    const output = document.createElement('output');
    output.id = 'observed';
    output.textContent = encodeURIComponent(JSON.stringify(result));
    document.body.append(output);
  }, 50);
}

let run;
before(async () => {
  if (!existsSync(page)) return;
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const profile = mkdtempSync(join(tmpdir(), 'browser-checks-'));
  try {
    const {stdout} = await promisify(execFile)(chrome(), [
      '--headless', '--window-size=390,844', '--disable-gpu', '--no-first-run', '--user-data-dir=' + profile,
      '--virtual-time-budget=30000', '--dump-dom', 'http://127.0.0.1:' + server.address().port + '/index.html'
    ], {timeout: 60000, maxBuffer: 2 ** 22});
    const result = stdout.match(/<output id="observed">([^<]+)<\/output>/);
    assert.ok(result, 'Browser checks did not finish or controls failed');
    run = JSON.parse(decodeURIComponent(result[1]));
  } finally {
    rmSync(profile, {recursive:true, force:true});
  }
});
after(() => server.close());

function results() {
  assert.ok(run, 'Missing tools/browser-checks/index.html');
  return run;
}

test('home links to Browser checks and keeps the existing tool', () => {
  const html = readFileSync(join(root, '../../index.html'), 'utf8');
  assert.match(html, /href="tools\/squid-spectrum-viewer\/"/);
  assert.match(html, /href="tools\/browser-checks\/"/);
});

test('the format table checks real pixels, alpha, colour and canvas encoders', () => {
  const {rows} = results();
  assert.ok(Object.keys(rows).length >= 25);
  for (const name of ['png', 'jpeg', 'webp']) {
    for (const check of ['decode', 'pixels', 'icc', 'encode']) {
      assert.equal(rows[name][check], 'pass', name + ' ' + check);
    }
  }
  assert.equal(rows.png.alpha, 'pass');
  assert.equal(rows.jpeg.alpha, 'none');
  assert.equal(rows.gif.encode, 'fail', 'PNG fallback must not count as GIF');
  assert.deepEqual([...missing], []);
});

test('format details and search expose separate variants', () => {
  const {details, matches} = results();
  assert.match(details, /Progressive/);
  assert.match(details, /Arithmetic/);
  assert.match(details, /CMYK/);
  assert.match(details, /EXIF/);
  assert.ok(matches.includes('jpeg') && matches.includes('jxl'));
  assert.ok(!matches.includes('png'));
});

test('playback and HDR stay visual and the comparison switches both files', () => {
  const {rows, reference, sample, text, links} = results();
  assert.equal(rows.gif.animation, 'visual');
  assert.equal(rows.png.hdr, 'visual');
  assert.equal(reference, 'examples/art.png');
  assert.equal(sample, 'examples/art.webp');
  assert.match(text, /Display P3/);
  assert.match(text, /PQ/);
  assert.ok(links.some(link => link.includes('color.org/')));
  assert.ok(links.some(link => link.includes('jpegxl.info/')));
});

test('the API checklist includes device and graphics checks with further tests', () => {
  const {text, links} = results();
  for (const api of ['WebGL 2', 'WebGPU', 'WebHID', 'WebUSB', 'Web Serial', 'WebCodecs', 'WebAssembly']) {
    assert.ok(text.includes(api), api);
  }
  assert.ok(links.includes('https://webglreport.com/'));
  assert.ok(links.includes('https://webgpureport.org/'));
});

test('the phone layout shows all columns and review choices update the row', () => {
  assert.equal(results().verdict, 'fail');
  assert.equal(results().tableOverflow, 0);
});

test('the reference files retain P3, PQ, HLG and cursor metadata', () => {
  const file = name => readFileSync(join(root, 'images', name));
  const icc = readFileSync(join(root, 'fixtures/p3.icc'));
  const diamond = file('diamond.png');
  const p = diamond.indexOf('iCCP');
  assert.ok(p > 0, 'Missing Display P3 profile');
  const start = diamond.indexOf(0, p+4) + 2;
  assert.deepEqual(inflateSync(diamond.subarray(start, p+4+diamond.readUInt32BE(p-4))), icc);
  assert.ok(file('profile.jp2').includes(icc));
  assert.equal(file('chart.cur').readUInt16LE(2), 2);
  for (const [name, transfer] of [['pq.png',16], ['hlg.png',18]]) {
    const data = file(name);
    assert.ok(data.includes(Buffer.concat([Buffer.from('cICP'),Buffer.of(9,transfer,0,1)])));
  }
});

test('wrong colours fail even when the image has the expected dimensions', () => {
  const {wrong} = results();
  assert.equal(wrong.state, 'fail');
  assert.match(wrong.note, /Tile 1 expected/);
});

test('the local JSON export records manual verdicts and graphics availability', () => {
  const {review, api} = results();
  assert.equal(review.review, true);
  assert.equal(review.state, 'fail');
  assert.ok(['pass','fail','unknown'].includes(api.state));
});

test('PNG rows use independent visual references', () => {
  const {pairs} = results();
  assert.ok(pairs.length >= 3);
  for (const [file, reference] of pairs) assert.notEqual(file, reference);
});
