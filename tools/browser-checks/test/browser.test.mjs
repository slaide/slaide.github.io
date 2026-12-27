// Run from the checkout with node --test tools/browser-checks/test/*.test.mjs
import {inflateSync} from 'node:zlib';
import {test, before, after} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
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
  if (req.method==='POST' && req.url==='/observations') {
    let json = '';
    req.setEncoding('utf8');
    req.on('data', chunk => { json += chunk; });
    req.on('end', () => { res.end(); server.emit('observed',json); });
    return;
  }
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
    const instrumented = source.replace('<script src="apis.js">',
      '<script>(' + deviceStubs.toString() + ')()</script><script src="apis.js">');
    res.end(instrumented.replace('</body>', '<script>(' + inspect.toString() + ')()</script></body>'));
  } else {
    res.end(readFileSync(join(root, name)));
  }
});

// A complete HID interface and a partial USB one. Neither may be called.
function deviceStubs() {
  window.deviceCalls = 0;
  function detectCall() { window.deviceCalls++; }
  Object.defineProperty(navigator, 'hid', {value:{getDevices:detectCall, requestDevice:detectCall}});
  Object.defineProperty(navigator, 'usb', {value:{getDevices:detectCall}});
  Object.defineProperty(navigator, 'gpu', {value:{
    requestAdapter:async () => ({limits:{maxTextureDimension2D:4096},features:new Set(['shader-f16'])})
  }});

  // Keep the first slot empty. One controller offers both types of rumble,
  // another only dual rumble, and a third has no haptic actuator.
  window.padReads = 0;
  window.pulses = [];
  function pad(index, effects) {
    return {index, connected:true, id:'private-pad-' + index, axes:[0,0], buttons:[],
      vibrationActuator:effects && {effects, playEffect:async (effect, params) => {
        window.pulses.push({index,effect,params});
        if (index === 2) throw new DOMException('Rejected', 'NotSupportedError');
        return params.rightTrigger ? 'preempted' : 'complete';
      }}};
  }
  window.pads = [null, pad(1,['dual-rumble','trigger-rumble']), pad(2,['dual-rumble']), pad(3,null)];
  Object.defineProperty(navigator, 'getGamepads', {value() {
    window.padReads++;
    return window.pads;
  }});
}

function inspect() {
  const get = id => document.getElementById(id);
  const send = result => fetch('/observations',{method:'POST',body:JSON.stringify(result)});
  window.addEventListener('unhandledrejection', event => send({failure:String(event.reason)}));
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
    const encodings = () => [...get('encoding').options].map(o=>o.value);
    const viewer = {photoTypes:encodings()};
    const timings = () => ({
      rows:[...document.querySelectorAll('#decoder-results tbody tr')].map(tr=>
        [...tr.cells].map(cell=>cell.textContent)),
      visible:!!get('decoder-results')?.offsetHeight && get('decoder-results').open,
      pair:['reference','sample'].map(id=>get(id+'-time').textContent),
      overflow:get('compare').scrollWidth-get('compare').clientWidth
    });
    if (typeof pictures!=='undefined') viewer.pictures = pictures;
    const readPixels = (id,side) => {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = side;
      // Match the checker's readback mode. GPU and CPU JPEG chroma
      // upsampling can give slightly different channel values.
      const ctx = canvas.getContext('2d',{willReadFrequently:true});
      ctx.drawImage(get(id),0,0);
      return ctx.getImageData(0,0,side,side).data;
    };
    if (get('run-decoder')) {
      const request = window.fetch;
      viewer.fetches = [];
      window.fetch = (...args) => {
        viewer.fetches.push(String(args[0]));
        return request(...args);
      };
      try { await runDecoderTrials(); } finally { window.fetch = request; }
      viewer.photo = get('compare').innerText;
      viewer.photoTimes = timings();
    }
    if (get('show-difference')) {
      await Promise.all(['sample','reference'].map(id=>get(id).decode()));
      get('show-difference').click();
      const canvas = get('difference');
      const ctx = canvas.getContext('2d');
      const pixels = ctx.getImageData(0,0,1024,1024).data;
      const ref = readPixels('reference',1024), jpg = readPixels('sample',1024);
      let sum = 0, wrong = 0;
      for (let i=0;i<ref.length;i++) {
        if (i%4===3) continue;
        const error = Math.abs(ref[i]-jpg[i]);
        sum += error;
        if (pixels[i]!==Math.min(error*8,255)) wrong++;
      }
      get('zoom').querySelector('[value="4"]').click();
      viewer.diff = {mean:sum/(1024*1024*3),wrong,visible:!canvas.hidden,
        caption:get('difference-note').textContent,
        ratio:canvas.getBoundingClientRect().width/get('reference').getBoundingClientRect().width};
    }
    get('motif').value = 'art';
    get('motif').dispatchEvent(new Event('change'));
    if (viewer.diff) viewer.diff.reset = get('difference').hidden && get('show-difference').hidden;
    const view = id => {
      const img = get(id), frame = img.parentElement.getBoundingClientRect();
      const rect = img.getBoundingClientRect();
      return [rect.width/frame.width,rect.height/frame.height,(frame.x-rect.x)/rect.width,(frame.y-rect.y)/rect.height];
    };
    viewer.art = get('sample').getAttribute('src');
    if (viewer.art === 'examples/art.svg') {
      await Promise.all(['sample','reference'].map(id=>get(id).decode()));
      const ref = readPixels('reference',512);
      viewer.coverage = ref.filter((v,i)=>i%4===3 && v===255).length;
      viewer.raster = {};
      measureTrial(ref,readPixels('sample',512),viewer.raster);
      viewer.svgLink = get('open-sample').getAttribute('href');
      viewer.fresh = timings();
      await runDecoderTrials();
      viewer.vector = get('compare').innerText;
      viewer.artTimes = timings();
    }
    if (get('zoom')) {
      const frame = get('sample').parentElement;
      const bounds = frame.getBoundingClientRect();
      frame.dispatchEvent(new MouseEvent('click',{bubbles:true,detail:1,
        clientX:bounds.left+bounds.width*.75,clientY:bounds.top+bounds.height*.25}));
      viewer.zoom = [view('reference'),view('sample')];
      frame.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true}));
      viewer.pan = [view('reference'),view('sample')];
      viewer.overflow = get('compare').scrollWidth-get('compare').clientWidth;
    }
    get('encoding').value = 'webp';
    get('encoding').dispatchEvent(new Event('change'));
    if (get('zoom')) {
      viewer.switched = view('sample');
      viewer.webpTimes = timings();
      get('zoom').querySelector('[value="1"]').click();
      viewer.fit = [view('reference'),view('sample')];
    }
    viewer.artTypes = encodings();
    if (viewer.artTypes.includes('palette')) {
      get('encoding').value = 'palette';
      get('encoding').dispatchEvent(new Event('change'));
      await get('sample').decode();
      get('show-difference').click();
      viewer.palette = {src:get('sample').getAttribute('src'),link:get('open-sample').getAttribute('href'),
        difference:!get('difference').hidden, guide:get('image-guide').textContent};
      measureTrial(readPixels('reference',512),readPixels('sample',512),viewer.palette);
      // Exercise an unavailable decoder and a failed fetch in the middle
      // of the second run. Later files must still get bitmap timings.
      const request = window.fetch, decoder = window.ImageDecoder;
      window.ImageDecoder = undefined;
      window.fetch = (url,...args) => url==='examples/art.jpg' ?
        Promise.resolve(new Response(null,{status:503})) : request(url,...args);
      try { await runDecoderTrials(); } finally {
        window.fetch = request;
        window.ImageDecoder = decoder;
      }
      viewer.retry = timings();
    }
    get('motif').value = 'photo';
    get('motif').dispatchEvent(new Event('change'));
    viewer.backToPhoto = encodings();
    viewer.photoSample = get('sample').getAttribute('src');
    viewer.returnedPhoto = timings();
    get('motif').value = 'art';
    get('motif').dispatchEvent(new Event('change'));
    viewer.backToArt = encodings();
    viewer.returnedArt = timings();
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
    const tile = get('details-png').querySelector('.tile');
    const tileGap = tile.getBoundingClientRect().width - tile.querySelector('img').getBoundingClientRect().width;
    const wrong = {reference:'chart', tolerance:0};
    inspectPixels(document.querySelector('img[src="images/srgb.png"]'),wrong);

    let download;
    document.addEventListener('click', event => {
      if (event.target.download) {
        event.preventDefault();
        download = event.target.href;
      }
    });
    const padTest = {initialReads:window.padReads};
    if (get('scan-pads')) {
      get('scan-pads').click();
      const panels = [...document.querySelectorAll('#controllers .controller')];
      const motor = (i,key) => panels[i]?.querySelector('button[data-motor="' + key + '"]');
      padTest.count = panels.length;
      padTest.autoPulses = window.pulses.length;
      padTest.unsupported = motor(1,'leftTrigger')?.disabled;
      padTest.noMotor = !panels[2]?.querySelector('button[data-motor]:enabled');
      for (const key of ['strongMagnitude','weakMagnitude','leftTrigger','rightTrigger']) {
        motor(0,key)?.click();
        await new Promise(resolve => setTimeout(resolve,5));
        if (key === 'leftTrigger') {
          const review = motor(0,key)?.parentElement.querySelector('select');
          if (review) {
            review.value = 'pass';
            review.dispatchEvent(new Event('change'));
          }
        }
      }
      motor(1,'weakMagnitude')?.click();
      await new Promise(resolve => setTimeout(resolve,5));
      window.pads[1] = null;
      motor(0,'strongMagnitude')?.click();
      await new Promise(resolve => setTimeout(resolve,5));
      padTest.message = panels[0]?.innerText;
      padTest.pulses = window.pulses;
    }
    const apiToggle = [...document.querySelectorAll('.api')].find(line =>
      line.querySelector('a')?.textContent === 'WebUSB')?.querySelector('.api-toggle');
    apiToggle?.click();
    const expanded = apiToggle?.getAttribute('aria-expanded') === 'true' &&
      get(apiToggle.getAttribute('aria-controls')).innerText;
    const manual = get('details-jpeg').querySelector('.review');
    manual.value = 'pass';
    manual.dispatchEvent(new Event('change'));
    const trials = {};
    if (get('run-encoder')) {
      get('zoom')?.querySelector('[value="8"]').click();
      for (const [id,method] of [['jpeg','toDataURL'],['webp','convertToBlob'],['gif','toDataURL'],['png','toBlob']]) {
        get('trial-format').value = id;
        get('trial-api').value = method;
        await runEncoderTrials();
        trials[id] = {
          ...encoderTrials[encoderTrials.length-1],
          links:[...get('trial-grid').querySelectorAll('a')].map(a=>a.download),
          message:get('trial-status').textContent,
          overflow:get('trial-grid').scrollWidth-get('trial-grid').clientWidth
        };
      }
      const scales = () => [...get('trial-grid').querySelectorAll('img')].map(img=>
        img.getBoundingClientRect().width/img.parentElement.getBoundingClientRect().width);
      viewer.previews = scales();
      get('zoom')?.querySelector('[value="2"]').click();
      viewer.rescaled = scales();
    }
    get('save').click();
    const saved = await (await fetch(download)).json();
    viewer.trials = saved.decoderTrials;
    const edges = {};
    if (get('trial-input')) {
      for (const [pattern,method] of [['alpha','toDataURL'],['row','toBlob'],['column','convertToBlob'],['pixel','toDataURL']]) {
        get('trial-input').value = pattern;
        get('trial-input').dispatchEvent(new Event('change'));
        const cleared = !get('trial-grid').children.length;
        get('trial-format').value = 'png';
        get('trial-api').value = method;
        await runEncoderTrials();
        edges[pattern] = {
          cleared, text:get('trial-grid').textContent,
          previewScale:get('trial-grid').querySelector('img').getBoundingClientRect().width /
            get('trial-grid').querySelector('a').getBoundingClientRect().width,
          links:[...get('trial-grid').querySelectorAll('a')].map(a=>a.download),
          overflow:get('trial-grid').scrollWidth-get('trial-grid').clientWidth
        };
      }
      const canvas = document.createElement('canvas');
      canvas.width = 129;
      canvas.height = 65;
      const ctx = canvas.getContext('2d',{willReadFrequently:true});
      paintTrialChart(ctx,129,65);
      const sample = (x,y) => Array.from(ctx.getImageData(x,y,1,1).data);
      edges.opacity = Array.from({length:8},(_,k)=>sample(100,Math.ceil(k*65/8))[3]);
      edges.ramp = [0,32,64,96,128].map(x=>sample(x,64));
      paintTrialChart(ctx,1,1);
      edges.pixelValue = sample(0,0);
      get('save').click();
      edges.saved = (await (await fetch(download)).json()).encoderTrials.slice(4);
      // One changed colour, one lost alpha and invisible RGB under zero opacity.
      edges.errors = {};
      measureTrial([50,100,150,255, 0,0,0,1, 200,200,200,0],
        [50,100,153,255, 0,0,0,0, 7,7,7,0],edges.errors);
      get('trial-input').value = 'picture';
      get('trial-input').dispatchEvent(new Event('change'));
    }
    const exports = {};
    for (const [id,checks] of Object.entries(saved.images))
      exports[id] = checks.find(c => c.group === 'encode');
    // Keep MIME and valid base64 while changing one property at a time.
    const exportFailures = {};
    const serialize = HTMLCanvasElement.prototype.toDataURL;
    try {
      const blank = document.createElement('canvas');
      blank.width = 64;
      blank.height = 32;
      const png = blank.toDataURL();
      const small = document.createElement('canvas').toDataURL();
      for (const [why, url] of [['signature',png.replace('image/png','image/jpeg')], ['pixels',png], ['size',small]]) {
        HTMLCanvasElement.prototype.toDataURL = () => url;
        const id = why === 'signature' ? 'jpeg' : 'png';
        const check = {group:'encode',reference:'chart',tolerance:0};
        await encode(formats.find(f => f.id === id),check);
        exportFailures[why] = check;
      }
    } finally {
      HTMLCanvasElement.prototype.toDataURL = serialize;
    }
    const variants = Object.fromEntries(['qoi','exr','pfm','psd','pcx','dds','ktx2','jpeg','png','gif','webp','heic','svg','jp2','jxr'].map(id => [id, saved.images[id]]));
    const review = saved.images.gif.find(check => check.group === 'animation');
    const api = saved.apis.WebGPU;
    const apiRows = [...get('api-list').querySelectorAll('.api')].map(line => ({
      name:line.querySelector('a')?.textContent,
      link:line.querySelector('a')?.href,
      about:line.querySelector('small')?.textContent,
      note:line.querySelector('.api-result')?.textContent
    }));
    const help = {};
    for (const id of Object.keys(rows)) {
      const panel = get('details-' + id);
      if (panel.parentElement.hidden) get('format-' + id).click();
      help[id] = {
        summary:panel.querySelector('.format-info p')?.textContent,
        links:[...panel.querySelectorAll('.format-info a')].map(a => a.href),
        covered:[...panel.querySelectorAll('.test-line:not(.labels)')].every(line =>
          line.querySelector('.purpose')?.textContent.length > 10)
      };
      get('format-' + id).click();
    }
    function patches(id, positions) {
      const img = get(id);
      if (!img || !img.naturalWidth) return null;
      const canvas = document.createElement('canvas');
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0);
      return positions.map(x => [...ctx.getImageData(x, 32, 1, 1).data].slice(0,3));
    }
    const hdrGuide = patches('hdr-guide', Array.from({length:12},(_,i) => 16 + i*32));
    const clipped = patches('p3-clipped', [10,96]);
    const simulated = patches('p3-expected', [10,96]);
    const hdrChoices = {};
    for (const link of document.querySelectorAll('a[data-hdr]')) {
      link.click();
      hdrChoices[link.dataset.hdr] = {
        source:get('hdr-image').getAttribute('src'), selection:get('hdr-format').value,
        reading:get('hdr-reading')?.textContent,
        note:get('hdr-info')?.textContent
      };
    }
    const strips = Object.values(saved.images).flat().filter(c => c.group === 'hdr');
    const gainReview = strips.find(c => c.file === 'gain.jpg');
    const probes = Object.fromEntries(strips.map(c => [c.file,c.canvas]));
    const probeCases = {};
    if (typeof inspectStrip === 'function') {
      const wrongSize = {file:'chart.png',group:'hdr'};
      await loadSample(wrongSize);
      probeCases.size = wrongSize.canvas;
      // Supply known sRGB samples to the actual reader. No HDR panel is needed.
      const original = HTMLCanvasElement.prototype.getContext;
      const base = [98,168,255,255,255,255];
      const encode = v => 1.055 * v ** (1/2.4) - .055;
      const peak = 1000/203;
      function run(left, right, floats = false, change) {
        const values = floats ? new Float16Array(384*4) : new Uint8ClampedArray(384*4);
        [...left,...right].forEach((v,i) => {
          values.set([v,v,v,floats ? 1 : 255],4*(16+32*i));
        });
        if (change) change(values);
        HTMLCanvasElement.prototype.getContext = function(_,opts) {
          if (!floats && opts?.colorType) throw new TypeError('Only 8-bit');
          return {
            drawImage() {},
            getImageData(x,y,w,h,settings) {
              if (settings && !floats) throw new TypeError('Only 8-bit');
              if (x !== 0 || y !== 32 || w !== 384 || h !== 1) throw Error('Wrong sample row');
              return {data:values};
            }
          };
        };
        return inspectStrip({},true);
      }
      try {
        const white = base.map(v => v/255);
        const first = white.slice(0,3);
        const levels = room => first.concat([108,186,255].map(v=>encode(room ** (v/255))));
        probeCases.full = run(white,levels(peak),true);
        probeCases.partial = run(white,levels(2),true);
        probeCases.equal = run(base,base);
        probeCases.mapped = run([60,98,148,148,148,148],[60,98,148,167,180,192]);
        probeCases.merged = run([60,98,148,148,148,148],[60,98,148,167,192,192]);
        probeCases.unrelated = run(white,[0,...levels(2).slice(1)],true);
        probeCases.coloured = run(white,levels(2),true,p=>{p[4*368+1]=1;});
        probeCases.transparent = run(white,levels(2),true,p=>{p[4*16+3]=0;});
        probeCases.curve = run(white,first.concat([1.01,1.1,encode(peak)]),true);
        probeCases.invalid = run(white,levels(2),true,p=>{p[4*304]=NaN;});
        HTMLCanvasElement.prototype.getContext = () => ({drawImage(){},getImageData(){throw Error('blocked');}});
        probeCases.blocked = inspectStrip({},true);
        HTMLCanvasElement.prototype.getContext = () => null;
        probeCases.missing = inspectStrip({},true);
      } finally {
        HTMLCanvasElement.prototype.getContext = original;
      }
    }
    const gainStrip = [...document.querySelectorAll('#gain-maps figure')].map(figure => ({
      state:figure.querySelector('.strip-reading')?.dataset.state,
      reading:figure.querySelector('.strip-reading')?.textContent,
      name:figure.querySelector('figcaption').textContent,
      sample:figure.querySelector('img').getAttribute('src'),
      link:figure.querySelector('a').getAttribute('href')
    }));
    const display = get('colour').innerText;
    const comparison = get('compare').innerText;
    const language = {suites:saved.javascript, visible:get('javascript')?.innerText};
    if (typeof languageCase === 'function') {
      language.broken = await languageCase(['Wrong result', 10, () => 9]);
      language.invalid = await languageCase(['Bad syntax', 0, '5 + )']);
      language.blocked = await languageCase(['Blocked', 0, () => { throw new EvalError('policy'); }]);
      language.async = await languageCase(['Promise result', 9, () => Promise.resolve(9)]);
    }
    if (get('scan-pads')) {
      window.pads = [null,null];
      get('scan-pads').click();
      padTest.empty = get('pad-status').innerText;
    }
    const result = {edges,trials,trialReport:saved.encoderTrials,variants,exports,exportFailures,probeCases,probes,gainReview,gainStrip, padTest, gamepads:saved.gamepads, expanded, language, tileGap, apiRows, apis:saved.apis, deviceCalls:window.deviceCalls, help, hdrGuide, clipped, simulated, hdrChoices, display, comparison, rows, matches, details, verdict, tableOverflow, wrong, review, api, pairs, text: document.body.innerText,
      viewer, reference: get('reference').getAttribute('src'), sample: get('sample').getAttribute('src'),
      links: [...document.links].map(a => a.getAttribute('href'))};
    await send(result);
  }, 50);
}

let run;
before(async () => {
  if (!existsSync(page)) return;
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const profile = mkdtempSync(join(tmpdir(), 'browser-checks-'));
  // Native Blob encodes can still be running when Chromium's virtual
  // clock expires. Wait for the page to report its actual completion.
  const observed = once(server,'observed',{signal:AbortSignal.timeout(60000)});
  const child = spawn(chrome(), [
      '--headless', '--window-size=390,844', '--use-gl=angle', '--use-angle=swiftshader', '--no-first-run', '--user-data-dir=' + profile,
      'http://127.0.0.1:' + server.address().port + '/index.html'
    ], {stdio:'ignore'});
  const closed = once(child,'close');
  try {
    const [json] = await Promise.race([observed,closed]);
    assert.ok(typeof json==='string', 'Chromium closed before the checks finished');
    run = JSON.parse(json);
    assert.ok(!run.failure,run.failure);
  } finally {
    child.kill();
    await closed;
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

test('additional image checks run independently and reach the saved report', () => {
  const {variants,rows} = results();
  const expected = {
    qoi:['runs'], jp2:['direct','wavelet'], jxr:['lossy'], exr:['float','rle','zips','zip'], pfm:['little','gray','scale'],
    psd:['raw','rgb16','gray','cmyk','zip','predict'], pcx:['mono','planar','raw','indexed'],
    dds:['rgba','cutout','bc2','bc3','bc4','bc5','dx10','mips']
  };
  for (const [id,names] of Object.entries(expected)) {
    const files = variants[id].filter(check => check.group === 'variants');
    assert.deepEqual(files.map(c=>c.file).sort(),names.map(name=>name+'.'+id).sort(),id);
    assert.ok(files.every(c => c.purpose && c.reference && c.state !== 'pending'));
    assert.notEqual(rows[id].variants, 'none');
    for (const {file,reference} of files) {
      assert.ok(existsSync(join(root,'images',file)),file);
      assert.ok(existsSync(join(root,'images',reference+'.png')),reference);
    }
  }
  for (const id of ['exr','psd','dds']) assert.notEqual(rows[id].alpha,'none');
  assert.notEqual(rows.psd.icc,'none');
});

test('canvas exports verify type, signature, dimensions and eight pixels without saving the data URL', () => {
  const {exports, pairs} = results();
  assert.equal(Object.values(exports).filter(Boolean).length,30);
  for (const id of ['png','jpeg','webp']) {
    const check = exports[id];
    assert.equal(check.state,'pass',check.note);
    assert.equal(check.export.type,'image/'+id);
    assert.equal(check.export.signature,true);
    assert.deepEqual([check.export.width,check.export.height],[64,32]);
    assert.match(check.note,/8 tiles matched/);
    assert.doesNotMatch(JSON.stringify(check),/base64,/);
  }
  assert.ok(pairs.some(([actual,reference]) => actual.startsWith('data:image/png;') && reference.endsWith('chart.png')));
  assert.equal(exports.gif.export.type,'image/png');
  assert.equal(exports.gif.state,'fail');
});

test('timings cover the export call and loading through pixel readback', () => {
  for (const t of results().trialReport.filter(t=>t.format!=='gif')) {
    for (const r of t.outputs) {
      assert.ok(Number.isFinite(r.exportMs) && r.exportMs>=0);
      assert.ok(Number.isFinite(r.readbackMs) && r.readbackMs>=0);
      assert.ok(Number.isInteger(r.changedPixels));
    }
  }
});

test('encoder charts cover odd extents, one-dimensional canvases and zero quality', () => {
  const {edges} = results();
  assert.ok(edges.saved,'Missing generated inputs');
  assert.equal(edges.saved.length,4);
  assert.doesNotMatch(JSON.stringify(edges.saved),/data:|blob:|base64,/);
  const sizes = {alpha:[129,65],row:[255,1],column:[1,129],pixel:[1,1]};
  for (const {motif,outputs} of edges.saved) {
    const sample = edges[motif];
    assert.ok(sample.cleared);
    assert.ok(sample.overflow<=1);
    assert.match(sample.text,/Export .*ms/);
    assert.match(sample.text,/Readback .*ms/);
    assert.equal(sample.links.length,4);
    assert.ok(sample.links.every(name=>name.startsWith(motif+'-q')));
    assert.deepEqual(outputs.map(r=>r.quality),[0,.5,.9,1]);
    for (const row of outputs) {
      assert.ok(!row.error && row.signature && row.type==='image/png',JSON.stringify(row));
      assert.deepEqual([row.width,row.height],sizes[motif]);
      assert.equal(row.changedPixels,0);
      assert.equal(row.maxAlphaError,0);
      assert.equal(row.maxRgbError,0);
    }
  }
});

test('the odd chart keeps near-transparent steps and an opaque grayscale ramp', () => {
  const {edges} = results();
  assert.deepEqual(edges.opacity,[0,1,63,127,128,192,254,255]);
  assert.deepEqual(edges.ramp,[0,64,128,191,255].map(v=>[v,v,v,255]));
  assert.deepEqual(edges.pixelValue,[255,0,255,128]);
});

test('pixel counts combine colour and alpha errors and ignore hidden RGB', () => {
  const {errors} = results().edges;
  assert.ok(errors);
  assert.equal(errors.changedPixels,2);
  assert.equal(errors.maxRgbError,3);
  assert.equal(errors.maxAlphaError,1);
  assert.equal(errors.rgbError,1/3);
  assert.equal(errors.alphaError,1/3);
});

test('the encoder comparison measures four qualities using three canvas APIs and saves evidence only', () => {
  const {trials,trialReport} = results();
  assert.ok(trials.jpeg, 'Missing encoder comparison');
  assert.equal(trialReport.length,4);
  assert.doesNotMatch(JSON.stringify(trialReport),/data:|blob:|base64,/);
  for (const id of ['jpeg','webp','png']) {
    const t = trials[id];
    assert.equal(t.motif,'art');
    assert.deepEqual(t.outputs.map(row=>row.quality),[0.1,0.5,0.9,1]);
    assert.ok(t.outputs.every(row=>row.bytes>0 && row.signature && row.type==='image/'+id &&
      row.width===512 && row.height===512 && row.rgbError>=0 && row.alphaError>=0),JSON.stringify(t));
    assert.equal(t.links.length,4);
    assert.ok(t.links.every(file=>file.endsWith(id==='jpeg'?'.jpg':'.'+id)));
    assert.ok(t.overflow<=1);
  }
  assert.ok(trials.jpeg.outputs[0].rgbError>trials.jpeg.outputs[3].rgbError);
  assert.ok(trials.jpeg.outputs.every(r=>r.alphaError>0));
  assert.equal(trials.jpeg.identical,false);
  assert.equal(trials.png.identical,true);
  assert.ok(trials.png.outputs.every(r=>r.rgbError===0 && r.alphaError===0),JSON.stringify(trials.png));
  assert.ok(trials.webp.outputs.some(r=>r.mode==='VP8L') && trials.webp.outputs.some(r=>r.mode==='VP8'));
  assert.ok(trials.gif.outputs.every(r=>r.type==='image/png' && r.error));
  assert.equal(trials.gif.links.length,0);
  assert.match(trials.gif.message,/image\/png/);
});

test('a mislabeled file, wrong dimensions and wrong pixels each fail canvas export', () => {
  const {exportFailures} = results();
  for (const check of Object.values(exportFailures)) assert.equal(check.state,'fail');
  assert.match(exportFailures.signature.note,/signature/i);
  assert.match(exportFailures.size.note,/64 × 32/);
  assert.match(exportFailures.pixels.note,/Tile 1 expected/);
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
  assert.ok(file('profile.jxr').includes(icc));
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

test('all formats have a guide, a resource and a purpose for every check', () => {
  const {help, details} = results();
  for (const [id, info] of Object.entries(help)) {
    assert.ok(info.summary?.length > 20, id + ' summary');
    assert.ok(info.links.some(url => url.startsWith('https://')), id + ' resources');
    assert.ok(info.covered, id + ' check descriptions');
  }
  assert.match(help.cur.summary, /hotspot/i);
  assert.match(details, /clockwise/i);
  assert.match(details, /scan/i);
});

test('the simulated HDR pair uses a shared scale for the 203 and 1000 nit strips', () => {
  const expected = [25,80,203,203,203,203,25,80,203,400,650,1000].map(n =>
    Array(3).fill(Math.round(255 * (1.055*(n/1000)**(1/2.4) - 0.055))));
  assert.deepEqual(results().hdrGuide, expected);
});

test('the PQ and HLG test files carry both sets of luminances in one HDR signal', () => {
  for (const [name, transfer] of [['pq.png',16], ['hlg.png',18]]) {
    const data = readFileSync(join(root, 'images', name));
    assert.equal(data.readUInt32BE(16), 384, name + ' paired width');
    const start = data.indexOf('IDAT');
    const raw = inflateSync(data.subarray(start+4, start+4+data.readUInt32BE(start-4)));
    for (const [index,target] of [25,80,203,203,203,203,25,80,203,400,650,1000].entries()) {
      const pos = 1 + (index*32+16)*6;
      const signal = raw.readUInt16BE(pos)/65535;
      const x = signal ** (1/78.84375);
      const nits = transfer === 16 ?
        10000 * ((x-.8359375)/(18.8515625-18.6875*x))**(1/.1593017578125) :
        1000 * (signal <= .5 ? signal*signal/3 : (Math.exp((signal-.55991073)/.17883277)+.28466892)/12)**1.2;
      assert.ok(Math.abs(nits-target) < 0.1, name + ' patch ' + index + ' at ' + nits);
    }
  }
});

test('each HDR row opens its own full-size test with the correct explanation', () => {
  const {hdrChoices} = results();
  const files = ['pq.png','hlg.png','gain.jpg','pq.avif','hlg.avif','pq.jxl','gain.avif','gain.heic','gain.jxl','linear.exr','linear.pfm'];
  assert.equal(Object.keys(hdrChoices).length, files.length);
  for (const file of files) {
    assert.equal(hdrChoices[file].source, 'images/' + file);
    assert.equal(hdrChoices[file].selection, file);
    assert.match(hdrChoices[file].note, file.startsWith('gain.') ? /headroom/ : file.startsWith('hlg') ? /HLG/ : file.startsWith('linear.') ? /linear.*203/i : /PQ/);
  }
});

test('the wide-gamut guides show flat red and a diamond beside the live P3 file', () => {
  const {clipped, simulated, display} = results();
  assert.deepEqual(clipped, [[255,0,0],[255,0,0]]);
  assert.deepEqual(simulated, [[255,0,0],[255,51,0]]);
  assert.match(display, /diamond/i);
  assert.match(display, /profile/i);
});

test('the comparison credits the wildlife photograph and identifies the SVG artwork', () => {
  const {comparison,links} = results();
  assert.match(comparison,/Alexis Lours/i);
  assert.ok(links.includes('https://commons.wikimedia.org/wiki/File:Common_kingfisher_on_a_branch_01.jpg'));
  assert.ok(links.includes('https://creativecommons.org/licenses/by/2.0/'));
  assert.match(comparison,/AI.*SVG/i);
  assert.doesNotMatch(comparison,/both AI-generated/i);
  const png = readFileSync(join(root,'examples/photo.png'));
  assert.deepEqual([png.readUInt32BE(16),png.readUInt32BE(20)],[1024,1024]);
});

test('the photograph picker contains only the available raster files on every visit', () => {
  const {photoTypes,backToPhoto,photoSample,artTypes,backToArt} = results().viewer;
  assert.deepEqual(photoTypes,['jpg','webp','avif','jxl']);
  assert.deepEqual(backToPhoto,photoTypes);
  assert.equal(photoSample,'examples/photo.jpg');
  assert.deepEqual(backToArt,artTypes);
  assert.deepEqual(artTypes.toSorted(),[...photoTypes,'svg','palette'].toSorted());
});

test('the palette PNG uses indexed colour and preserves translucent illustration edges', () => {
  const {palette} = results().viewer;
  assert.equal(palette?.src,'examples/art-palette.png');
  assert.equal(palette.link,palette.src);
  assert.ok(palette.difference);
  assert.match(palette.guide,/palette/i);
  assert.ok(palette.rgbError < 1 && palette.alphaError < 1, JSON.stringify(palette));
  const ref = readFileSync(join(root,'examples/art.png'));
  const png = readFileSync(join(root,palette.src));
  assert.equal(ref[25],6); // RGBA
  assert.deepEqual([png[24],png[25]],[8,3]); // 8-bit palette indices
  const chunks = {};
  for (let at=8; at<png.length;) {
    const size = png.readUInt32BE(at);
    chunks[png.toString('ascii',at+4,at+8)] = png.subarray(at+8,at+8+size);
    at += size+12;
  }
  assert.equal(chunks.PLTE.length/3,249);
  assert.ok(palette.guide.includes('249'));
  assert.ok(chunks.tRNS.includes(0) && chunks.tRNS.some(a=>a>0 && a<255));
});

test('the illustration opens as vector paths beside a matching transparent raster', () => {
  const {viewer} = results();
  assert.equal(viewer.art,'examples/art.svg');
  assert.equal(viewer.svgLink,viewer.art);
  assert.ok(!viewer.photoTypes.includes('svg'));
  const svg = readFileSync(join(root,viewer.art),'utf8');
  assert.match(svg,/viewBox="0 0 512 512"/);
  assert.match(svg,/<path\b/);
  assert.doesNotMatch(svg,/<image\b|data:|<foreignObject/i);
  assert.ok(viewer.coverage > 50000 && viewer.coverage < 200000);
  assert.ok(viewer.raster.rgbError < 2 && viewer.raster.alphaError < 2, JSON.stringify(viewer.raster));
});

test('both images zoom at the selected point, pan together and keep the crop across formats', () => {
  const {zoom,pan,switched,fit,overflow} = results().viewer;
  assert.ok(zoom && zoom[0][0]>=4,'Missing detail view');
  const near = (a,b) => assert.ok(Math.abs(a-b)<.01,a+' vs '+b);
  for (const [left,right] of [zoom,pan]) {
    left.forEach((v,i)=>near(v,right[i]));
    near(left[0],left[1]);
  }
  near(zoom[0][2]+.5/zoom[0][0],.75);
  near(zoom[0][3]+.5/zoom[0][1],.25);
  assert.ok(pan[0][2]>zoom[0][2]);
  switched.forEach((v,i)=>near(v,pan[0][i]));
  for (const rect of fit) rect.forEach((v,i)=>near(v,i<2 ? 1 : 0));
  assert.ok(overflow<=1,'Zoom enlarged the page');
});

test('all comparison byte counts match the checked-in encodings', () => {
  const {pictures} = results().viewer;
  for (const name of ['photo','art']) {
    const types = ['png','jpg','avif','webp','jxl'];
    if (name==='art') types.push('svg','palette');
    for (const ext of types) {
      const file = ext==='palette' ? 'art-palette.png' : name+'.'+ext;
      assert.equal(pictures?.[name].bytes[ext],readFileSync(join(root,'examples',file)).length,file);
    }
  }
});

test('only picture exports follow the selected detail at all four qualities', () => {
  const {viewer,edges} = results();
  assert.deepEqual(viewer.previews,[8,8,8,8]);
  assert.deepEqual(viewer.rescaled,[2,2,2,2]);
  for (const pattern of ['alpha','row','column','pixel']) assert.equal(edges[pattern].previewScale,1);
});

test('the difference view amplifies RGB changes, keeps the original mean and follows zoom', () => {
  const {diff} = results().viewer;
  assert.ok(diff?.visible,'Missing pixel comparison');
  assert.ok(diff.mean>0 && diff.caption.includes(diff.mean.toFixed(2)));
  assert.equal(diff.wrong,0);
  assert.equal(diff.ratio,1);
  assert.ok(diff.reset,'Switching to SVG must clear the raster comparison');
});

test('one decoder run times every encoding of the selected picture and saves the measurements', () => {
  const {trials,photo,vector,fetches} = results().viewer;
  assert.equal(trials?.length,3);
  const photos = ['photo.png','photo.jpg','photo.webp','photo.avif','photo.jxl'];
  const art = ['art.png','art.svg','art-palette.png','art.jpg','art.webp','art.avif','art.jxl'];
  assert.deepEqual(fetches.toSorted(),photos.map(name=>'examples/'+name).toSorted());
  assert.match(photo,/ImageDecoder.*ms/s);
  assert.match(vector,/createImageBitmap.*ms/s);
  for (const [trial,motif,files,side] of [[trials[0],'photo',photos,1024],
      [trials[1],'art',art,512],[trials[2],'art',art,512]]) {
    assert.equal(trial.motif,motif);
    assert.deepEqual(trial.files.map(f=>f.file),files);
    for (const f of trial.files) {
      assert.equal(f.bytes,readFileSync(join(root,'examples',f.file)).length);
      if (trial===trials[2] && f.file==='art.jpg') continue;
      if (f.file.endsWith('.png')) assert.equal(f.type,'image/png');
      for (const method of ['ImageDecoder','createImageBitmap']) {
        const time = f.timings[method];
        if (time.error) {
          assert.ok(f.type==='image/jxl' || (method==='ImageDecoder' &&
            (trial===trials[2] || f.type==='image/svg+xml')),f.file+' '+method+' '+time.error);
          assert.equal(time.decodeMs,undefined);
          continue;
        }
        assert.deepEqual([time.width,time.height],[side,side]);
        assert.equal(time.samplesMs.length,5);
        assert.ok(time.samplesMs.every(n=>Number.isFinite(n) && n>=0));
        assert.equal(time.decodeMs,time.samplesMs.toSorted((a,b)=>a-b)[2]);
      }
    }
  }
  assert.doesNotMatch(JSON.stringify(trials),/data:|blob:|base64,/);
  assert.equal(results().apis.ImageDecoder.checks.find(c=>c.name==='JPEG').state,'pass');
});

test('the timing table follows the subject while the two labels follow the selected encoding', () => {
  const {trials,photoTimes,artTimes,fresh,webpTimes,returnedPhoto,returnedArt,retry} = results().viewer;
  assert.equal(fresh.visible,false);
  assert.deepEqual(fresh.pair,['','']);
  for (const [snapshot,trial] of [[photoTimes,trials[0]],[artTimes,trials[1]],[retry,trials[2]]]) {
    assert.ok(snapshot.visible);
    assert.ok(snapshot.overflow<=1);
    const label = time => time?.decodeMs===undefined ? '—' : time.decodeMs.toFixed(2)+' ms';
    assert.deepEqual(snapshot.rows,trial.files.map(f=>[f.name,(f.bytes/1024).toFixed(1)+' KiB',
      label(f.timings?.ImageDecoder),label(f.timings?.createImageBitmap)]));
  }
  assert.deepEqual(photoTimes.pair,[photoTimes.rows[0][2],photoTimes.rows[1][2]]);
  assert.deepEqual(artTimes.pair,[artTimes.rows[0][3],artTimes.rows[1][3]]);
  assert.deepEqual(webpTimes.rows,artTimes.rows);
  assert.deepEqual(webpTimes.pair,[artTimes.rows[0][2],artTimes.rows[4][2]]);
  assert.deepEqual(returnedPhoto.rows,photoTimes.rows);
  assert.deepEqual(returnedArt.rows,retry.rows);
});

test('failed files and missing WebCodecs leave the other bitmap timings available', () => {
  const {trials,retry} = results().viewer;
  const files = trials[2].files;
  assert.match(files.find(f=>f.file==='art.jpg')?.error || '',/fetch.*art\.jpg/);
  assert.equal(retry.rows.length,7);
  assert.ok(retry.rows.every(row=>row[2]==='—'));
  assert.equal(retry.rows[3][3],'—');
  assert.match(retry.rows[4][3],/ ms$/);
  assert.deepEqual(retry.pair,[retry.rows[0][3],retry.rows[2][3]]);
  assert.ok(files[0].timings.ImageDecoder.error);
});

test('every API links to its documentation and explains the saved result', () => {
  const {apiRows, apis} = results();
  assert.ok(apiRows.length >= 41);
  assert.ok(apiRows.every(item => item.name && item.link), 'Missing API documentation links');
  assert.deepEqual(apiRows.map(item => item.name).sort(), Object.keys(apis).sort());
  for (const {name, link, about, note} of apiRows) {
    assert.match(link, /^https:\/\//, name);
    assert.ok(about.length > 20, name);
    assert.ok(note && !/^(?:not )?exposed$/i.test(note), name);
    assert.equal(note, apis[name].note, name);
    assert.ok(['pass','fail','unknown'].includes(apis[name].state), name);
  }
});

test('API checks exercise pixels, key comparison, bytecode and codec queries locally', () => {
  const {apis} = results();
  for (const [name, pattern] of [
    ['OffscreenCanvas', /pixel/i], ['ImageBitmap', /pixel/i], ['IndexedDB', /key/i],
    ['WebAssembly', /42/], ['Media Source', /VP8/], ['WebCodecs · audio', /Opus/]
  ]) {
    assert.equal(apis[name].state, 'pass', name + ' ' + apis[name].note);
    assert.match(apis[name].note, pattern, name);
  }
});

test('device checks distinguish missing methods without querying or opening devices', () => {
  const {apis, deviceCalls} = results();
  assert.equal(deviceCalls, 0);
  assert.equal(apis.WebHID.state, 'pass');
  assert.match(apis.WebHID.note, /getDevices/);
  assert.match(apis.WebHID.note, /requestDevice/);
  assert.equal(apis.WebUSB.state, 'unknown');
  assert.match(apis.WebUSB.note, /missing requestDevice/i);
});

test('phone thumbnails cover the checkerboard up to the sample edge', () => {
  assert.equal(results().tileGap, 0);
});

test('API details expose individual methods, codecs and adapter features in the page and JSON', () => {
  const {apis, expanded} = results();
  assert.ok(expanded && expanded.includes('getDevices') && expanded.includes('requestDevice'), 'No individual method results');
  const check = (api,name) => apis[api].checks.find(c => c.name === name).state;
  assert.equal(check('WebUSB','getDevices'),'pass');
  assert.equal(check('WebUSB','requestDevice'),'fail');
  assert.equal(check('Media Source','WebM (VP8)'),'pass');
  assert.equal(check('WebGPU','shader-f16'),'pass');
  assert.equal(check('WebGPU','timestamp-query'),'fail');
  assert.equal(check('Gamepad','getGamepads'),'pass');
  assert.ok(apis.Gamepad.checks.some(c => c.name === 'vibrationActuator'));
});

test('canvas and structured clone checks exercise pixel readback, cycles and transfer', () => {
  const {apis} = results();
  for (const [api, expected] of [['Canvas 2D',['sRGB pixel','Display P3','Float16 pixels']],
    ['Structured clone',['Circular reference','ArrayBuffer transfer']]]) {
    assert.equal(apis[api]?.state, 'pass', api);
    for (const name of expected) assert.equal(apis[api].checks.find(c => c.name === name)?.state, 'pass', name);
  }
});

test('gamepad checks require a scan and each button pulses only its own motor', () => {
  const {padTest, gamepads} = results();
  assert.equal(padTest.initialReads,0);
  assert.equal(padTest.count,3);
  assert.equal(padTest.autoPulses,0);
  assert.equal(padTest.unsupported,true);
  assert.equal(padTest.noMotor,true);
  assert.equal(padTest.pulses.length,5,'No pulse after disconnect');
  const keys = ['strongMagnitude','weakMagnitude','leftTrigger','rightTrigger'];
  for (const [i,key] of keys.entries()) {
    const {index,effect,params} = padTest.pulses[i];
    assert.equal(index,1);
    assert.equal(effect,i < 2 ? 'dual-rumble' : 'trigger-rumble');
    assert.ok(params.duration > 0 && params.duration <= 300);
    assert.ok(params[key] > 0 && params[key] <= 1);
    for (const other of keys) if (other !== key) assert.equal(params[other] || 0,0);
  }
  assert.ok(!JSON.stringify(gamepads).includes('private-pad-'));
});

test('rumble results distinguish confirmation, interruption, rejection and missing hardware', () => {
  const {padTest, gamepads} = results();
  assert.ok(gamepads?.controllers);
  const [first,second] = gamepads.controllers;
  assert.equal(first.motors.leftTrigger.review,'pass');
  assert.equal(first.motors.leftTrigger.result,'complete');
  assert.equal(first.motors.rightTrigger.result,'preempted');
  assert.equal(second.motors.weakMagnitude.result,'NotSupportedError');
  assert.match(padTest.message,/disconnected/i);
  assert.match(padTest.empty,/press a button/i);
});

test('JavaScript suites report independent language results and link to Test262', () => {
  const {language, links} = results();
  assert.ok(language.suites);
  const suites = Object.values(language.suites);
  assert.ok(suites.length >= 5);
  assert.ok(suites.flat().length >= 25);
  for (const name of ['Optional chaining','Promise.any','BigInt division','Unicode property escapes','Object.groupBy']) {
    assert.equal(suites.flat().find(c => c.name === name)?.state,'pass',name);
  }
  assert.match(language.visible,/passed/);
  assert.ok(links.includes('https://github.com/tc39/test262'));
  assert.ok(links.some(link => link.includes('compat-table.github.io')));
});

test('an incorrect value or syntax error cannot mask the next JavaScript result', () => {
  const {language} = results();
  assert.equal(language.broken?.state,'fail');
  assert.match(language.broken.note,/10.*9/);
  assert.equal(language.invalid.state,'fail');
  assert.match(language.invalid.note,/SyntaxError/);
  assert.equal(language.blocked.state,'unknown');
  assert.equal(language.async.state,'pass');
});

test('WebGL 1 and 2 compile shaders and read back a drawn point', () => {
  for (const name of ['WebGL','WebGL 2']) {
    const row = results().apis[name];
    assert.equal(row.state,'pass',name + ' ' + row.note);
    assert.deepEqual(row.checks?.slice(0,2).map(check => [check.name,check.state]),
      [['Clear and read','pass'],['Shader draw','pass']]);
  }
});

test('AVIF and HEIC link a base and map to the same ISO metadata as JPEG', () => {
  const file = name => readFileSync(join(root,'images','gain.' + name));
  const jpeg = file('jpg');
  const tag = Buffer.from('urn:iso:std:iso:ts:21496:-1\0');
  const start = jpeg.lastIndexOf(tag) + tag.length;
  const iso = jpeg.subarray(start,start+61);
  assert.equal(iso[4],64);
  for (const ext of ['avif','heic']) {
    const path = join(root,'images','gain.' + ext);
    assert.ok(existsSync(path),ext + ' gain map missing');
    const data = file(ext);
    assert.ok(data.includes(Buffer.from('dimg\0\x02\0\x02\0\x01\0\x03')),ext + ' base then map');
    assert.ok(data.includes('tmap') && data.includes('altr'));
    const iloc = data.indexOf('iloc');
    const extent = id => {
      const row = iloc+12+(id-1)*14;
      assert.equal(data.readUInt16BE(row),id);
      const offset = data.readUInt32BE(row+6);
      return data.subarray(offset,offset+data.readUInt32BE(row+10));
    };
    assert.deepEqual(extent(2), Buffer.concat([Buffer.of(0),iso]));
    assert.ok(extent(1).length > 32 && extent(3).length > 32);
    assert.notDeepEqual(extent(1),extent(3));
  }
});

test('JPEG XL has a gain-map bundle and two distinct codestreams', () => {
  const path = join(root,'images','gain.jxl');
  assert.ok(existsSync(path),'JPEG XL gain map missing');
  const data = readFileSync(path);
  const jpeg = readFileSync(join(root,'images','gain.jpg'));
  const box = data.indexOf('jhgm');
  assert.ok(box > 0);
  assert.equal(data[box+4],0);
  assert.equal(data.readUInt16BE(box+5),61);
  assert.ok(jpeg.includes(data.subarray(box+7,box+68)));
  const end = box-4+data.readUInt32BE(box-4);
  const map = data.subarray(box+73,end);
  const base = data.subarray(data.indexOf('jxlc')+4);
  for (const stream of [base,map]) assert.equal(stream.readUInt16BE(0),0xff0a);
  assert.notDeepEqual(base,map);
});

test('all four ISO gain map strips appear together with a direct link to each file', () => {
  const {gainStrip, display} = results();
  const files = ['gain.jpg','gain.avif','gain.heic','gain.jxl'];
  assert.deepEqual(gainStrip.map(g => g.sample), files.map(f => 'images/' + f));
  for (const strip of gainStrip) assert.equal(strip.link,strip.sample);
  assert.match(display,/ISO 21496-1/);
  assert.match(display,/headroom/);
});

test('gain maps and direct HDR keep canvas evidence separate from visual review in JSON and the page', () => {
  const {probes, gainStrip, gainReview, hdrChoices, rows, details} = results();
  assert.equal(gainReview.review,true);
  assert.equal(gainReview.state,'pass');
  assert.equal(Object.keys(probes).length,11);
  for (const [file,canvas] of Object.entries(probes)) {
    assert.ok(['detected','inconclusive','unavailable'].includes(canvas.state),file);
    assert.ok(canvas.note.length > 10);
    assert.match(hdrChoices[file].reading, /Canvas/);
    if (canvas.left) {
      assert.equal(canvas.left.length,6);
      assert.equal(canvas.right.length,6);
      assert.ok(['float16','unorm8'].includes(canvas.precision));
    }
  }
  for (const strip of gainStrip) {
    const canvas = probes[strip.sample.slice(7)];
    assert.equal(strip.state,canvas.state);
    assert.ok(strip.reading.includes(canvas.note));
  }
  assert.ok(probes['gain.jpg'].left);
  assert.match(details,/Canvas/);
  assert.equal(rows.jpeg.hdr,'visual');
  assert.equal(rows.png.hdr,'visual');
});

test('the gain probe checks controls, step order and the full or partial linear gain curve', () => {
  const {probeCases:c} = results();
  for (const id of ['full','partial','mapped']) assert.equal(c[id]?.state,'detected',id);
  assert.equal(c.full.precision,'float16');
  assert.equal(c.mapped.precision,'unorm8');
  assert.deepEqual(c.mapped.right,[60,98,148,167,180,192]);
  for (const id of ['equal','merged','unrelated','coloured','transparent','curve','invalid','blocked','missing']) {
    assert.equal(c[id]?.state,'inconclusive',id);
  }
  assert.equal(c.size.state,'unavailable');
  assert.match(c.size.note,/Expected 384/);
  assert.match(c.equal.note,/match/i);
  assert.match(c.blocked.note,/read|blocked/i);
});

test('the report separates orientation, colour, partial scans, frame composition and texture decoding', () => {
  const {variants:v,rows} = results();
  const find = (id,name) => v[id].find(c => c.file === name);
  for (let i=1; i<=8; i++) assert.equal(find('jpeg','orientation-'+i+'.jpg').state,'pass','orientation '+i);
  const scans = v.jpeg.filter(c => c.file === 'progressive.jpg');
  assert.equal(scans.length,2);
  assert.equal(scans.find(c => c.label === 'Progressive').state,'pass');
  assert.ok(['pass','unknown','fail'].includes(scans.find(c => c.label === 'Progressive preview').state));
  assert.equal(find('png','p3-priority.png').reference,'srgb');
  assert.equal(find('png','poster.png').state,'visual');
  for (const id of ['gif','png','webp']) {
    const patch = find(id,'restore.'+id);
    assert.equal(patch.state,'visual');
    assert.match(patch.purpose,/corner/i);
  }
  assert.equal(find('heic','swap.heics').group,'animation');
  for (const name of ['bands','reuse','halves','mask','evenodd','offset','offset-chain','pattern','viewbox'])
    assert.equal(find('svg',name+'.svg').state,'pass',name);
  assert.equal(rows.ktx2.encode,'fail','a PNG fallback is not a KTX 2 texture');
  assert.equal(find('ktx2','alpha.ktx2').reference,'alpha');
  assert.equal(find('jxr','alpha.jxr').reference,'alpha');
  assert.equal(find('jxr','profile.jxr').reference,'srgb');
  assert.equal(find('jxr','lossy.jxr').tolerance,2);
  for (const name of ['chart','oriented','uastc','zstd'])
    assert.ok(find('ktx2',name+'.ktx2').state !== 'pending');
});
