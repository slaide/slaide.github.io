// Only the numeric observations and error messages belong in Save results.
// Keep Blob URLs alive while the previews can still be downloaded.
const encoderTrials = [];
const trialUrls = [];

function clearTrials() {
  byId('trial-grid').textContent = '';
  for (const url of trialUrls) URL.revokeObjectURL(url);
  trialUrls.length = 0;
}

function trialImage(url) {
  return new Promise((resolve,reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Could not decode the image.'));
    img.src = url;
  });
}

// Read the actual chunk headers. An extended WebP may contain metadata or
// alpha before the image data, including the strings VP8 or VP8L.
function webpMode(data) {
  for (let p=12;p+8<=data.length;) {
    const tag = data.slice(p,p+4);
    if (tag==='VP8L') return 'VP8L';
    if (tag==='VP8 ') return 'VP8';
    const n = data.charCodeAt(p+4) + data.charCodeAt(p+5)*256 +
      data.charCodeAt(p+6)*65536 + data.charCodeAt(p+7)*16777216;
    p += 8 + n + n%2;
  }
  return 'WebP';
}

async function trialFile(canvas, method, mime, quality, output) {
  if (typeof canvas[method] !== 'function') throw new Error(method + ' is unavailable.');
  if (method === 'toDataURL') {
    const url = canvas.toDataURL(mime,quality);
    const prefix = /^data:([^;,]+);base64,/i.exec(url);
    if (!prefix) throw new Error('Empty or invalid data URL.');
    output.type = prefix[1].toLowerCase();
    return {url,data:atob(url.slice(prefix[0].length))};
  }
  const blob = method==='toBlob' ?
    await new Promise(resolve => canvas.toBlob(resolve,mime,quality)) :
    await canvas.convertToBlob({type:mime,quality});
  if (!blob) throw new Error('The browser returned no file.');
  output.type = blob.type;
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let data = '';
  for (let i=0;i<bytes.length;i+=4096) data += String.fromCharCode(...bytes.subarray(i,i+4096));
  const url = URL.createObjectURL(blob);
  trialUrls.push(url);
  return {url,data};
}

function measureTrial(original, decoded, output) {
  let rgb = 0, alpha = 0;
  for (let i=0;i<original.length;i+=4) {
    const a=original[i+3], b=decoded[i+3];
    alpha += Math.abs(a-b);
    for (let c=i;c<i+3;c++) rgb += Math.abs(original[c]*a-decoded[c]*b);
  }
  const count = original.length/4;
  output.rgbError = rgb/(count*3*255);
  output.alphaError = alpha/count;
}

function trialPreview(img, file, trial, output) {
  const box = element('figure');
  const link = element('a');
  link.href = file.url;
  const tag = output.quality.toFixed(1);
  link.download = trial.motif + '-q' + tag + '.' + trial.extension;
  img.alt = 'Download ' + output.mode + ' at quality ' + tag;
  link.appendChild(img);
  box.appendChild(link);
  const caption = element('figcaption','', 'Quality ' + tag);
  caption.appendChild(element('small','',output.mode + ' · ' + output.bytes.toLocaleString() + ' B'));
  const error = n => !n ? '0' : n<.005 ? '<0.005' : n.toFixed(2);
  caption.appendChild(element('small','', 'RGB ' + error(output.rgbError) + ' · Alpha ' + error(output.alphaError)));
  box.appendChild(caption);
  byId('trial-grid').appendChild(box);
}

async function runEncoderTrials() {
  const button = byId('run-encoder');
  if (button.disabled) return;
  const status = byId('trial-status');
  const format = formats.find(f=>f.id===byId('trial-format').value);
  const trial = {motif:byId('motif').value, format:format.id, extension:format.ext,
    requested:exportMime(format), method:byId('trial-api').value, outputs:[]};
  const controls = [button,byId('motif'),byId('trial-format'),byId('trial-api')];
  for (const node of controls) node.disabled = true;
  clearTrials();
  status.textContent = 'Opening the PNG…';
  try {
    const source = await trialImage('examples/'+trial.motif+'.png');
    const side = format.id==='ico' ? 256 : 512;
    if (trial.method==='convertToBlob' && typeof OffscreenCanvas==='undefined')
      throw new Error('OffscreenCanvas is unavailable.');
    const canvas = trial.method==='convertToBlob' ? new OffscreenCanvas(side,side) : document.createElement('canvas');
    const check = document.createElement('canvas');
    canvas.width = canvas.height = check.width = check.height = side;
    // Request CPU readback from the outset. Switching backing stores
    // mid-trial changes how some browsers round translucent colours.
    const options = {willReadFrequently:true};
    const ctx = canvas.getContext('2d',options), read = check.getContext('2d',options);
    if (!ctx || !read) throw new Error('No 2D context available.');
    ctx.drawImage(source,0,0,side,side);
    const original = ctx.getImageData(0,0,side,side).data;
    let first=null, identical=true;
    for (const quality of [.1,.5,.9,1]) {
      const row = {quality};
      trial.outputs.push(row);
      status.textContent = 'Comparing ' + format.name + ' at quality ' + quality.toFixed(1) + '…';
      try {
        const file = await trialFile(canvas,trial.method,trial.requested,quality,row);
        row.bytes = file.data.length;
        row.signature = hasImageSignature(trial.format,file.data);
        if (row.type!==trial.requested) throw new Error('Requested '+trial.requested+' but received '+row.type+'.');
        if (!row.signature) throw new Error('The file signature does not match '+trial.requested+'.');
        if (first===null) first = file.data;
        else if (file.data!==first) identical=false;
        row.mode = format.id==='webp' ? webpMode(file.data) : format.name;
        const img = await trialImage(file.url);
        row.width = img.naturalWidth;
        row.height = img.naturalHeight;
        if (row.width!==side || row.height!==side) throw new Error('Wrong output dimensions.');
        read.clearRect(0,0,side,side);
        read.drawImage(img,0,0);
        measureTrial(original,read.getImageData(0,0,side,side).data,row);
        trialPreview(img,file,trial,row);
      } catch (error) {
        row.error = error.message || String(error);
      }
    }
    const failed = trial.outputs.filter(row=>row.error);
    if (failed.length) {
      status.textContent = failed.length+' of 4 exports failed. '+failed[0].error;
    } else {
      trial.identical = identical;
      const modes = [...new Set(trial.outputs.map(row=>row.mode))];
      const exact = trial.outputs.filter(row=>!row.rgbError && !row.alphaError).length;
      status.textContent = (identical ? 'All four files are identical.' : 'The files differ across settings.') +
        ' ' + exact + ' of 4 match all visible pixels and alpha.' +
        (modes.length>1 ? ' WebP switched between VP8 (lossy) and VP8L (lossless).' : '');
    }
  } catch (error) {
    trial.error = status.textContent = error.message || String(error);
  } finally {
    encoderTrials.push(trial);
    for (const node of controls) node.disabled = false;
  }
}

for (const f of formats) {
  if (f.id==='cur') continue;
  const option = element('option','',f.name);
  option.value = f.id;
  byId('trial-format').appendChild(option);
}
byId('trial-format').value = 'jpeg';
byId('run-encoder').onclick = runEncoderTrials;
for (const id of ['trial-format','motif','trial-api']) {
  byId(id).addEventListener('change',() => {
    clearTrials();
    byId('trial-status').textContent = 'Compare exports to test these settings.';
  });
}
