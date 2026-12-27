const byId = id => document.getElementById(id);
function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

const states = {
  pass:['✓','Pass'], fail:['×','Fail'], visual:['?','Visual review'], unknown:['!','Untested'],
  none:['–','No sample'], pending:['…','Running']
};
function mark(state) {
  const icon = element('span', 'mark ' + state, states[state][0]);
  icon.setAttribute('role','img');
  icon.setAttribute('aria-label',states[state][1]);
  return icon;
}

const columns = ['decode','pixels','alpha','animation','icc','hdr','encode','variants'];
const reports = {};
const rows = [];
const imageJobs = [];
const hdrChecks = new Map();
const gainFigures = new Map();

function sample(format, group, file, label, reference, tolerance) {
  const check = {group, file, label, reference, tolerance, state:'pending', note:'Loading…'};
  reports[format.id].push(check);
  return check;
}

function record(check, state, note) {
  check.state = state;
  check.note = note;
}

// Sample the image as drawn by canvas. The compositor can use a different
// rendition when it draws the same <img>. Keep this evidence separate from
// the user's visual verdict, including when a browser silently ignores float16.
function inspectStrip(image, gain) {
  const result = {state:'inconclusive'};
  function finish(note) {
    result.note = note;
    return result;
  }
  try {
    const canvas = document.createElement('canvas');
    canvas.width = 384;
    canvas.height = 64;
    let ctx;
    try { ctx = canvas.getContext('2d',{colorSpace:'srgb',colorType:'float16'}); } catch {}
    if (!ctx) ctx = canvas.getContext('2d');
    if (!ctx) return finish('No 2D canvas is available.');
    if (canvas.configureHighDynamicRange) {
      try { canvas.configureHighDynamicRange({mode:'extended'}); } catch {}
    }
    ctx.drawImage(image,0,0);
    let row;
    try {
      row = ctx.getImageData(0,32,384,1,{colorSpace:'srgb',pixelFormat:'rgba-float16'});
    } catch {
      row = ctx.getImageData(0,32,384,1);
    }
    const data = row.data;
    const floating = typeof Float16Array === 'function' && data instanceof Float16Array;
    if (!floating && !(data instanceof Uint8ClampedArray)) return finish('Unrecognised canvas pixel format.');
    result.precision = floating ? 'float16' : 'unorm8';
    const white = floating ? 1 : 255;
    const eps = floating ? 0.003 : 1;
    const samples = [];
    for (let i = 0; i < 12; ++i) {
      const offset = (16 + 32*i)*4;
      const [r,g,b,a] = data.slice(offset,offset+4);
      if (a !== white || ![r,g,b].every(Number.isFinite) || Math.max(r,g,b) - Math.min(r,g,b) > eps) {
        return finish('Expected twelve opaque neutral patches.');
      }
      samples.push(g);
    }
    const left = result.left = samples.slice(0,6);
    const right = result.right = samples.slice(6);
    const same = (v,i) => Math.abs(v - left[i]) <= eps;
    if (!(left[1] > left[0]+eps && left[2] > left[1]+eps) ||
        left.slice(3).some(v => Math.abs(v-left[2]) > eps) || !right.slice(0,3).every(same)) {
      return finish('The unchanged reference patches differ from the chart.');
    }
    if (right.every(same)) return finish(gain ? 'Both halves match. Canvas may show only the SDR base.' :
      'Both halves match. The highlights may have been clipped.');
    if (right.slice(3).some((v,i) => v <= right[i+2]+eps || v <= left[i+3]+eps)) {
      return finish('Canvas did not preserve three distinct highlight steps.');
    }

    // Only try to verify the gain curve if canvas exposes the unscaled sRGB
    // base and extended highlights. The brightest step gives the applied gain.
    if (gain && floating && right[5] > 1+eps &&
        [98/255,168/255,1].every(same)) {
      const linear = v => ((v+.055)/1.055)**2.4;
      const peak = linear(right[5]);
      const matches = [108,186].every((code,i) =>
        Math.abs(linear(right[3+i]) / peak**(code/255) - 1) <= 0.01);
      if (!matches || peak > 1000/203*1.01) return finish('The steps differ from the ISO curve. Tone mapping can change their spacing.');
      result.state = 'detected';
      return finish('Gain curve matches at ' + peak.toFixed(2) + '× reference white.');
    }
    result.state = 'detected';
    return finish('Three brighter steps on the right. The exact curve cannot be measured here.');
  } catch {
    return finish('Canvas pixel readback is unavailable.');
  }
}

function showReading(host, check) {
  host.textContent = '';
  if (!check || !check.canvas) return;
  const {state,note,left,right,precision} = check.canvas;
  const detected = check.file.startsWith('gain.') ? 'Gain steps detected' : 'HDR steps detected';
  const label = {detected, inconclusive:'Inconclusive', unavailable:'Image unavailable'}[state];
  host.dataset.state = state;
  const depth = precision === 'float16' ? 'Float16' : '8-bit';
  host.appendChild(element('strong','','Canvas · ' + label));
  host.appendChild(document.createTextNode(' · ' + note));
  if (left) {
    const read = side => side.slice(3).map(v => precision === 'float16' ? v.toFixed(3) : v).join(' / ');
    const values = element('div','strip-values');
    values.append(element('span','',depth + ' · Left ' + read(left)), element('span','','Right ' + read(right)));
    host.appendChild(values);
  }
}

function inspectPixels(image, check) {
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 32;
  try {
    const ctx = canvas.getContext('2d');
    ctx.drawImage(image, 0, 0);
    const data = ctx.getImageData(0,0,64,32).data;
    const expected = targets[check.reference];
    const tiles = expected.map((_,i) => {
      const offset = 4 * (8 + 16 * (i % 4) + 64 * (8 + 16 * (i >> 2)));
      return Array.from(data.slice(offset,offset+4));
    });
    let extra = '';
    if (check.file==='chart.hdr' || check.export?.rgbe) {
      check.previewCurve = radiancePreview(tiles,expected,check.tolerance);
      const raw = check.export?.rgbe;
      if (raw?.state==='pass' && check.previewCurve)
        return record(check,'pass',raw.note+' Canvas preview matched '+check.previewCurve+'.');
      if (check.previewCurve==='ACES fit') extra = ' All eight tiles match an ACES tone-mapped preview.';
      if (raw) extra += ' '+raw.note;
    }
    let worst = 0;
    for (let i = 0; i < 8; ++i) {
      const actual = tiles[i];
      const [r,g,b,a=255] = expected[i];
      // RGB in a fully transparent pixel has no observable meaning.
      const error = Math.max(Math.abs(actual[3]-a), a ? Math.max(Math.abs(actual[0]-r),
        Math.abs(actual[1]-g), Math.abs(actual[2]-b)) : 0);
      if (error > check.tolerance) {
        record(check, 'fail', 'Tile ' + (i+1) + ' expected ' + [r,g,b,a].join(', ') +
          ' ±' + check.tolerance + '. Read ' + actual.join(', ') + '.' + extra);
        return;
      }
      worst = Math.max(worst, error);
    }
    record(check, 'pass', '8 tiles matched. Maximum error ' + worst + ' (tolerance ' + check.tolerance + ').');
  } catch (error) {
    record(check,'unknown','Canvas readback unavailable. ' + error.message);
  }
}

// Load each file independently. Missing canvas support must not hide a successful decode.
function loadSample(check, decode, source) {
  return new Promise(resolve => {
    const figure = gainFigures.get(check.file);
    const image = figure ? figure.image : new Image();
    const hdr = check.group === 'hdr';
    const width = hdr ? 384 : 64;
    const height = hdr ? 64 : 32;
    const timer = setTimeout(() => finish('unknown','Image timed out.'), 8000);
    function finish(state, note) {
      clearTimeout(timer);
      image.onload = null;
      image.onerror = null;
      if (decode) record(decode, state, note);
      if (state !== 'pass') {
        record(check, decode ? 'unknown' : state, decode ? 'No decoded image to sample.' : note);
      } else if (hdr || check.group === 'animation') {
        record(check, 'visual', hdr ? 'Compare the last three steps on each side. Leave this ungraded if your display limits the result.' :
          check.purpose || 'The top and bottom rows should swap every half second.');
      } else {
        inspectPixels(image, check);
      }
      if (check.export) {
        const size = state === 'pass' ? check.export.width + ' × ' + check.export.height + '. ' : '';
        check.note = 'Type and signature matched. ' + size + check.note;
      }
      if (hdr) {
        check.canvas = state === 'pass' ? inspectStrip(image,check.file.startsWith('gain.')) : {state:'unavailable',note};
        if (figure) {
          figure.strip.hidden = state !== 'pass';
          showReading(figure.reading,check);
        }
        if (byId('hdr-format').value === check.file) showReading(byId('hdr-reading'),check);
      }
      resolve();
    }
    image.onerror = () => check.export ?
      finish('unknown','Could not reopen the export to check pixels.') :
      finish('fail','The image did not load.');
    image.onload = () => {
      if (check.export) {
        check.export.width = image.naturalWidth;
        check.export.height = image.naturalHeight;
      }
      const size = image.naturalWidth + ' × ' + image.naturalHeight;
      if (image.naturalWidth !== width || image.naturalHeight !== height) {
        finish('fail', 'Expected ' + width + ' × ' + height + '. Got ' + size + '.');
      } else {
        finish('pass', 'Loaded at ' + size + '.');
      }
    };
    image.src = source || 'images/' + check.file;
  });
}

// Keep the generated preview out of reports and the JSON download.
const exportPreviews = new Map();
function exportMime(format) {
  return format.mime || 'image/' + format.id;
}

function encode(format, check) {
  const mime = exportMime(format);
  const evidence = check.export = {requested:mime};
  try {
    const canvas = document.createElement('canvas');
    canvas.width = 64;
    canvas.height = 32;
    if (!canvas.toDataURL) return record(check,'unknown','No canvas export API.');
    const ctx = canvas.getContext('2d');
    if (!ctx) return record(check,'unknown','No 2D canvas is available.');
    // Draw known colours directly so this test does not depend on loading a PNG.
    targets[check.reference].forEach((rgb,i) => {
      ctx.fillStyle = 'rgb(' + rgb.join(',') + ')';
      ctx.fillRect(16*(i%4),16*(i>>2),16,16);
    });
    const data = canvas.toDataURL(mime,1);
    const prefix = /^data:([^;,]+);base64,/i.exec(data);
    evidence.type = prefix ? prefix[1].toLowerCase() : '';
    if (!prefix || prefix[0].length === data.length) return record(check,'fail','No encoded data.');
    if (evidence.type !== mime) return record(check,'fail','Requested ' + mime + '. Returned ' + evidence.type + '.');
    if (typeof atob !== 'function') return record(check,'unknown','The type matched but base64 readback is unavailable.');
    let bytes;
    try { bytes = atob(data.slice(prefix[0].length)); }
    catch { return record(check,'fail','The returned base64 data is invalid.'); }
    evidence.bytes = bytes.length;
    evidence.signature = hasImageSignature(format.id,bytes);
    if (!evidence.signature) return record(check,'fail','The file signature does not match ' + mime + '.');
    exportPreviews.set(check,data);
    if (format.id==='hdr') {
      evidence.rgbe = readRadianceChart(bytes,targets[check.reference]);
      if (evidence.rgbe.state==='fail') return record(check,'fail',evidence.rgbe.note);
    }
    return loadSample(check,null,data);
  } catch (error) {
    record(check,'unknown','Canvas export unavailable. ' + error.message);
  }
}

// The ordinary image test above can pass without ever showing a partial scan.
// Split our fixed JPEG at the second start-of-scan marker, after the DC scan.
async function progressivePreview(check) {
  if (typeof ImageDecoder !== 'function' || typeof ReadableStream !== 'function')
    return record(check,'unknown','Streaming ImageDecoder is unavailable.');
  let decoder, tail, deadline, expired = false;
  async function probe() {
    const bytes = new Uint8Array(await (await fetch('images/' + check.file)).arrayBuffer());
    if (expired) return;
    let scans = 0, split = 0;
    for (let i=0; i+1<bytes.length; i++) {
      if (bytes[i]===255 && bytes[i+1]===218 && ++scans===2) { split=i; break; }
    }
    if (!split) throw Error('Missing second scan');
    let sent = false;
    const data = new ReadableStream({start(controller) {
      controller.enqueue(bytes.slice(0,split));
      tail = setTimeout(() => {
        sent = true;
        controller.enqueue(bytes.slice(split));
        controller.close();
      },500);
    }, cancel() { clearTimeout(tail); }});
    decoder = new ImageDecoder({type:'image/jpeg', data});
    const result = await decoder.decode({frameIndex:0,completeFramesOnly:false});
    try {
      if (expired) return;
      if (result.image.displayWidth !== 64 || result.image.displayHeight !== 32)
        record(check,'fail','Unexpected preview dimensions.');
      else if (!sent && result.complete === false)
        record(check,'pass','Received an incomplete 64 × 32 frame before sending the rest.');
      else if (!sent) record(check,'fail','The first scan was marked complete.');
      else record(check,'unknown','No partial frame observed during the 500 ms pause.');
    } finally { result.image.close(); }
  }
  try {
    await Promise.race([probe(), new Promise(resolve => {
      deadline = setTimeout(() => {
        expired = true;
        record(check,'unknown','Preview timed out.');
        resolve();
      },5000);
    })]);
  } catch (error) {
    record(check,'unknown','Preview unavailable. ' + error.message);
  } finally {
    clearTimeout(deadline);
    clearTimeout(tail);
    if (decoder) decoder.close();
  }
}

function enqueue(f) {
  reports[f.id] = [];
  const file = 'chart.' + f.ext;
  const decode = sample(f,'decode',file,'Image dimensions');
  const pixels = sample(f,'pixels',file,'sRGB pixels', f.reference || 'chart', f.tolerance || 0);
  imageJobs.push(() => loadSample(pixels, decode));
  function extra(group, name, label, reference, tolerance, purpose) {
    const check = sample(f,group,name,label,reference,tolerance);
    if (group === 'hdr') hdrChecks.set(name,check);
    if (purpose) check.purpose = purpose;
    imageJobs.push(() => loadSample(check));
  }
  if (f.alpha) extra('alpha','alpha.' + f.ext,'Transparency', f.alpha === true ? 'alpha' : f.alpha, 3);
  if (f.animation) extra('animation',f.animation, f.id === 'png' ? 'APNG playback' : 'Animation playback','chart');
  if (['gif','png','webp'].includes(f.id)) {
    const method = f.id === 'webp' ? 'Replace the top row' : 'Restore the previous frame';
    extra('animation','restore.' + f.ext,method,'chart',0,
      'Start with eight colours. A white tile should appear in the upper left corner, then the upper right, then disappear. Only one corner should be white at a time.');
  }
  if (f.id === 'png') extra('animation','poster.png','APNG with a separate poster','chart',0,
    'The static poster is black. The only playback frame should show the eight colours and stay still.');
  if (f.id === 'jpeg') {
    const partial = sample(f,'variants','progressive.jpg','Progressive preview','chart');
    partial.purpose = 'Ask ImageDecoder for an unfinished frame while holding back the remaining scans for 500 ms. This measures the streaming API separately from the finished image.';
    imageJobs.push(() => progressivePreview(partial));
  }
  if (f.icc) extra('icc','profile.' + f.ext,'Display P3 to sRGB','srgb', f.id === 'heic' ? 8 : 4);
  for (const [name, label] of f.hdr || []) {
    extra('hdr',name, label,'ladder');
    const option = element('option','', f.name + ' · ' + label);
    option.value = name;
    byId('hdr-format').appendChild(option);
  }
  for (const [name,label,purpose,reference='chart',tolerance=f.tolerance || 0] of f.variants || []) {
    extra('variants',name,label,reference,tolerance,purpose);
  }
  if (f.canvas !== false) {
    const mime = exportMime(f);
    const tolerance = f.id === 'webp' ? 6 : f.tolerance || 0;
    const check = sample(f,'encode',null,'Canvas export · ' + mime,f.reference || 'chart',tolerance);
    imageJobs.push(() => encode(f,check));
  }
}

function preview(file, label, url) {
  const link = element('a','tile');
  link.href = url || 'images/' + file;
  if (url) link.download = file;
  link.title = (url ? 'Download ' : 'Open ') + file;
  const img = element('img');
  img.alt = label;
  img.src = link.href;
  link.appendChild(img);
  return link;
}

function formatInfo(format) {
  const box = element('div','format-info');
  const links = element('div','resources');
  for (const [label, url] of format.resources) {
    const link = element('a','',label);
    link.href = url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    links.appendChild(link);
  }
  box.append(element('p','',format.about),links);
  return box;
}

const purposes = {
  decode:'Check that the image opens at its original 64 × 32 size.',
  pixels:'Compare the centre of each tile with eight known RGBA values.',
  alpha:'The bottom row should progress from clear to 75% opaque.',
  animation:'Watch the sample for movement. The reference stays still.',
  icc:'Apply the embedded profile before reading the colours in sRGB.',
  encode:'Export eight tiles, verify the MIME type and file signature, then reopen the file and compare the pixels.'
};

function checkTitle(check) {
  const title = element('div','test-title');
  const description = element('div');
  let purpose = check.purpose || purposes[check.group];
  if (check.group === 'alpha' && check.reference === 'cutout') {
    purpose = 'Only the lower-left tile should show the background.';
  }
  if (check.group === 'hdr') {
    purpose = check.file.startsWith('gain.') ? 'Look for brighter highlights on the right as display headroom grows.' :
      'Preserve highlights above the reference white on the left.';
  }
  description.append(element('span','',check.label),element('small','purpose',purpose));
  if (check.group === 'hdr') {
    const link = element('a','compare-link','Compare full strips');
    link.href = '#highlights';
    link.setAttribute('data-hdr',check.file);
    link.onclick = () => {
      byId('hdr-format').value = check.file;
      selectHDR();
    };
    description.appendChild(link);
  }
  title.append(mark(check.state), description);
  return title;
}

function showDetails(row) {
  const host = row.panel;
  host.textContent = '';
  host.appendChild(formatInfo(row.format));
  const heading = element('div','test-line labels');
  heading.append(element('span','','Check'), element('span','','Sample'),
    element('span','','Reference'), element('span','','Result'));
  host.appendChild(heading);
  for (const check of row.checks) {
    const line = element('div','test-line');
    const title = checkTitle(check);
    const note = element('div','note',check.note);
    if (check.canvas) {
      const reading = element('div','strip-reading');
      showReading(reading,check);
      note.appendChild(reading);
    }
    if (check.state === 'visual' || check.review) {
      const choice = element('select','review');
      choice.setAttribute('aria-label', row.format.name + ' ' + check.label);
      for (const [value,text] of [['visual','Review'], ['pass','Matches'], ['fail','Differs']]) {
        const option = element('option','',text);
        option.value = value;
        choice.appendChild(option);
      }
      choice.value = check.state;
      choice.onchange = () => {
        check.review = true;
        check.state = choice.value;
        title.replaceChild(mark(check.state),title.firstChild);
        paintRow(row);
        filterRows();
      };
      note.appendChild(choice);
    }
    // Never use the file under test as its own visual reference.
    const reference = check.reference + (check.file === check.reference + '.png' ? '.svg' : '.png');
    const url = exportPreviews.get(check);
    const sample = url ? preview('canvas.' + row.format.ext,'Canvas export',url) :
      check.file ? preview(check.file,'Sample') : element('span','','–');
    line.append(title, sample,
      check.reference ? preview(reference,'Reference') : element('span','','–'), note);
    host.appendChild(line);
  }
}

function paintRow(row) {
  row.states = [];
  for (const group of columns) {
    const cell = row.cells[group];
    const checks = row.checks.filter(c => c.group === group);
    const state = ['pending','fail','unknown','visual','pass'].find(s => checks.some(c => c.state === s)) || 'none';
    row.states.push(state);
    cell.setAttribute('data-state',state);
    cell.title = checks.map(c => c.label + ' · ' + states[c.state][1]).join('\n') || 'No sample';
    cell.textContent = '';
    if (group === 'variants' && checks.length && state !== 'pending') {
      cell.appendChild(element('span','count ' + state,checks.filter(c => c.state === 'pass').length + ' / ' + checks.length));
    } else {
      cell.appendChild(mark(state));
    }
  }
}

function makeRow(format) {
  const tr = element('tr','result');
  tr.setAttribute('data-format',format.id);
  const th = element('th');
  th.scope = 'row';
  const button = element('button','format-name', format.name);
  button.id = 'format-' + format.id;
  button.setAttribute('aria-expanded','false');
  th.appendChild(button);
  tr.appendChild(th);
  const cells = {};
  for (const group of columns) {
    const cell = element('td');
    cell.setAttribute('data-check',group);
    cells[group] = cell;
    tr.appendChild(cell);
  }
  const detail = element('tr','expanded');
  detail.hidden = true;
  const panel = element('td');
  panel.colSpan = columns.length + 1;
  panel.id = 'details-' + format.id;
  detail.appendChild(panel);
  button.setAttribute('aria-controls',panel.id);
  const row = {format, tr, button, detail, panel, cells, checks:reports[format.id]};
  row.terms = [format.name,format.ext,format.about,...row.checks.map(c => c.label)].join(' ').toLowerCase();
  tr.onclick = () => {
    const open = button.getAttribute('aria-expanded') === 'false';
    button.setAttribute('aria-expanded',String(open));
    detail.hidden = !open;
    if (open) showDetails(row);
  };
  byId('results').append(tr, detail);
  rows.push(row);
  paintRow(row);
}

function filterRows() {
  const term = byId('filter').value.toLowerCase().trim();
  const scope = byId('scope').value;
  let visible = 0;
  for (const row of rows) {
    const match = row.terms.includes(term) && (scope === 'all' ||
      (scope === 'decoded' && row.states[0] === 'pass') ||
      (scope === 'failed' && row.states.includes('fail')) ||
      (scope === 'visual' && row.checks.some(c => c.state === 'visual')));
    row.tr.hidden = !match;
    row.detail.hidden = !match || row.button.getAttribute('aria-expanded') !== 'true';
    if (match) visible++;
  }
  byId('empty').hidden = visible > 0;
}

async function runImages() {
  for (const format of formats) {
    enqueue(format);
    makeRow(format);
  }
  byId('filter').oninput = filterRows;
  byId('scope').onchange = filterRows;
  filterRows();
  // Bound simultaneous decodes, especially on browsers with small image caches.
  async function worker() {
    while (imageJobs.length) await imageJobs.shift()();
  }
  await Promise.all(Array.from({length:6},worker));
  for (const row of rows) {
    paintRow(row);
    if (!row.detail.hidden) showDetails(row);
  }
  filterRows();
  const passed = key => rows.filter(row => row.cells[key].getAttribute('data-state') === 'pass').length;
  byId('summary').textContent = passed('decode') + ' of ' + rows.length + ' formats decoded · ' +
    passed('pixels') + ' pixel matches · ' + passed('encode') + ' exports verified';
}

// Byte lengths of the checked-in encodings. Switching never fetches a
// second copy merely to discover its length.
const sizes = {
  photo:{png:422274, jpg:46909, webp:33836, avif:22532, jxl:34209},
  art:{png:130328, jpg:21252, webp:24412, avif:16587, jxl:29243}
};
function compareImages() {
  const motif = byId('motif').value;
  const type = byId('encoding').value;
  for (const id of ['sample','reference']) {
    const ext = id === 'sample' ? type : 'png';
    const name = {png:'PNG reference', jpg:'JPEG', webp:'WebP', avif:'AVIF', jxl:'JPEG XL'}[ext];
    const src = 'examples/' + motif + '.' + ext;
    const caption = byId(id + '-size');
    const label = name + ' · ' + (sizes[motif][ext]/1024).toFixed(1) + ' KiB';
    const image = byId(id);
    caption.textContent = label;
    image.onerror = () => { caption.textContent = label + ' · Could not display'; };
    image.alt = (motif === 'art' ? 'Illustrated' : 'Photographed') + ' kingfisher · ' + name;
    byId('open-' + id).href = src;
    image.src = src;
  }
}
function displayInfo() {
  const matches = feature => window.matchMedia && window.matchMedia('(' + feature + ')').matches;
  const gamut = matches('color-gamut: rec2020') ? 'Rec. 2020' : matches('color-gamut: p3') ? 'P3' :
    matches('color-gamut: srgb') ? 'sRGB' : 'Unknown';
  const range = matches('dynamic-range: high') ? 'High' : matches('dynamic-range: standard') ? 'Standard' : 'Unknown';
  return 'Reported colour gamut · ' + gamut + '     Dynamic range · ' + range;
}

byId('motif').onchange = byId('encoding').onchange = compareImages;
function selectHDR() {
  const file = byId('hdr-format').value;
  const image = byId('hdr-image');
  const info = byId('hdr-info');
  showReading(byId('hdr-reading'),hdrChecks.get(file));
  if (file.startsWith('gain.')) {
    const format = formats.find(f => f.ext === file.split('.')[1]).name;
    info.textContent = format + ' starts with identical SDR halves. The ISO gain map boosts only the right highlights to fit the available headroom. It can keep them distinct when PQ or HLG steps merge. If the halves match, the browser may be showing only the SDR base.';
  } else if (file.startsWith('linear.')) {
    info.textContent = 'This chart stores relative linear light. For this test 1.0 represents 203 nits and the brightest patch is 4.93 times that value. A browser may clip the preview at white or apply its own display transform.';
  } else if (file.startsWith('hlg')) {
    info.textContent = 'HLG encodes relative light levels. The labels assume a 1,000-nit display with system gamma 1.2. The same signal can look different on a dimmer screen.';
  } else {
    info.textContent = 'PQ encodes absolute brightness targets. A display can compress or clip the brightest steps when its peak falls below the target. The last two may look alike.';
  }
  const src = 'images/' + file;
  byId('hdr-open').href = src;
  byId('hdr-error').hidden = true;
  image.hidden = false;
  image.onerror = () => {
    image.hidden = true;
    byId('hdr-error').hidden = false;
  };
  image.src = src;
}
byId('hdr-format').onchange = selectHDR;

// Group the two HEIF containers together. A failed decode should look
// different from a working SDR fallback.
for (const id of ['jpeg','avif','heic','jxl']) {
  const format = formats.find(f => f.id === id);
  const [file] = format.hdr.find(([name]) => name.startsWith('gain.'));
  const figure = element('figure');
  const caption = element('figcaption','',format.name);
  const link = element('a','','Open ' + file);
  const src = 'images/' + file;
  link.href = src;
  caption.appendChild(link);
  const strip = element('div','strip');
  const image = element('img');
  image.alt = format.name + ' · SDR base on the left and ISO gain map highlights on the right';
  image.width = 384;
  image.height = 64;
  const reading = element('div','strip-reading','Checking canvas…');
  strip.appendChild(image);
  figure.append(caption,strip,reading);
  byId('gain-strips').appendChild(figure);
  gainFigures.set(file,{image,strip,reading});
}
byId('agent').textContent = navigator.userAgent;
byId('display').textContent = displayInfo();
if (location.protocol === 'file:') {
  byId('notice').hidden = false;
  byId('notice').textContent = 'Local files may block pixel reads. Use localhost or HTTPS for the full check.';
}
compareImages();
const imagesReady = runImages();
selectHDR();
