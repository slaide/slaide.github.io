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
  const start = performance.now();
  if (method === 'toDataURL') {
    const url = canvas.toDataURL(mime,quality);
    output.exportMs = performance.now()-start;
    const prefix = /^data:([^;,]+);base64,/i.exec(url);
    if (!prefix) throw new Error('Empty or invalid data URL.');
    output.type = prefix[1].toLowerCase();
    return {url,data:atob(url.slice(prefix[0].length))};
  }
  const blob = method==='toBlob' ?
    await new Promise(resolve => canvas.toBlob(resolve,mime,quality)) :
    await canvas.convertToBlob({type:mime,quality});
  output.exportMs = performance.now()-start;
  if (!blob) throw new Error('The browser returned no file.');
  output.type = blob.type;
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let data = '';
  for (let i=0;i<bytes.length;i+=4096) data += String.fromCharCode(...bytes.subarray(i,i+4096));
  const url = URL.createObjectURL(blob);
  trialUrls.push(url);
  return {url,data};
}

// Endpoints stay saturated so a premultiplied canvas can represent the
// translucent stripes exactly, including alpha 1 and 254.
function paintTrialChart(ctx, w, h) {
  const img = ctx.createImageData(w,h);
  const alpha = [0,1,63,127,128,192,254,255];
  const colours = [[0,0,0],[0,255,255],[0,0,255],[255,0,255],
    [255,0,0],[255,255,0],[0,255,0],[255,255,255]];
  for (let y=0;y<h;y++) {
    for (let x=0;x<w;x++) {
      const i = (y*w+x)*4;
      const column = w>1 ? Math.floor(8*x/w) : Math.floor(8*y/h);
      const band = h>1 && w>1 ? Math.floor(8*y/h) : column;
      const pixel = w*h===1;
      // Endpoints alone can survive even a very coarse RGB quantizer.
      // Keep the bottom four rows opaque and cover the intermediate values.
      const gray = w>1 && h>1 && y>=h-4 ? Math.round(255*x/(w-1)) : -1;
      const colour = gray>=0 ? [gray,gray,gray] : colours[pixel ? 3 : column];
      img.data[i] = colour[0];
      img.data[i+1] = colour[1];
      img.data[i+2] = colour[2];
      img.data[i+3] = pixel ? 128 : alpha[band];
    }
  }
  ctx.putImageData(img,0,0);
}

function measureTrial(original, decoded, output) {
  let rgb = 0, alpha = 0, peak = 0, peakAlpha = 0, changed = 0;
  for (let i=0;i<original.length;i+=4) {
    const a=original[i+3], b=decoded[i+3];
    const delta = Math.abs(a-b);
    alpha += delta;
    peakAlpha = Math.max(peakAlpha,delta);
    let different = delta!==0;
    for (let c=i;c<i+3;c++) {
      const error = Math.abs(original[c]*a-decoded[c]*b);
      rgb += error;
      peak = Math.max(peak,error);
      if (error) different = true;
    }
    if (different) changed++;
  }
  const count = original.length/4;
  output.rgbError = rgb/(count*3*255);
  output.alphaError = alpha/count;
  output.maxRgbError = peak/255;
  output.maxAlphaError = peakAlpha;
  output.changedPixels = changed;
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
  const count = output.changedPixels;
  caption.appendChild(element('small','',count.toLocaleString() + (count===1 ? ' pixel changed' : ' pixels changed')));
  const ms = n => n>0 && n<.1 ? '<0.1 ms' : n.toFixed(1)+' ms';
  caption.appendChild(element('small','', 'Export '+ms(output.exportMs)));
  caption.appendChild(element('small','', 'Readback '+ms(output.readbackMs)));
  box.appendChild(caption);
  byId('trial-grid').appendChild(box);
}

async function runEncoderTrials() {
  const button = byId('run-encoder');
  if (button.disabled) return;
  const status = byId('trial-status');
  const format = formats.find(f=>f.id===byId('trial-format').value);
  const input = byId('trial-input').value;
  const picture = input==='picture';
  const trial = {motif:picture ? byId('motif').value : input, format:format.id, extension:format.ext,
    requested:exportMime(format), method:byId('trial-api').value, outputs:[]};
  const controls = [button,byId('motif'),byId('trial-input'),byId('trial-format'),byId('trial-api')];
  for (const node of controls) node.disabled = true;
  clearTrials();
  status.textContent = picture ? 'Opening the PNG…' : 'Drawing the test pattern…';
  try {
    const side = format.id==='ico' ? 256 : 512;
    const sizes = {picture:[side,side],alpha:[129,65],row:[255,1],column:[1,129],pixel:[1,1]};
    const [w,h] = sizes[input];
    if (trial.method==='convertToBlob' && typeof OffscreenCanvas==='undefined')
      throw new Error('OffscreenCanvas is unavailable.');
    const canvas = trial.method==='convertToBlob' ? new OffscreenCanvas(w,h) : document.createElement('canvas');
    const check = document.createElement('canvas');
    canvas.width = check.width = w;
    canvas.height = check.height = h;
    // Request CPU readback from the outset. Switching backing stores
    // mid-trial changes how some browsers round translucent colours.
    const options = {willReadFrequently:true};
    const ctx = canvas.getContext('2d',options), read = check.getContext('2d',options);
    if (!ctx || !read) throw new Error('No 2D context available.');
    if (picture) {
      const source = await trialImage('examples/'+trial.motif+'.png');
      ctx.drawImage(source,0,0,w,h);
    } else {
      paintTrialChart(ctx,w,h);
    }
    const original = ctx.getImageData(0,0,w,h).data;
    let first=null, identical=true;
    for (const quality of [picture ? .1 : 0,.5,.9,1]) {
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
        const start = performance.now();
        const img = await trialImage(file.url);
        row.width = img.naturalWidth;
        row.height = img.naturalHeight;
        if (row.width!==w || row.height!==h) throw new Error('Wrong output dimensions.');
        read.clearRect(0,0,w,h);
        read.drawImage(img,0,0);
        const pixels = read.getImageData(0,0,w,h).data;
        row.readbackMs = performance.now()-start;
        measureTrial(original,pixels,row);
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
  if (f.canvas===false) continue;
  const option = element('option','',f.name);
  option.value = f.id;
  byId('trial-format').appendChild(option);
}
byId('trial-format').value = 'jpeg';
byId('run-encoder').onclick = runEncoderTrials;
for (const id of ['trial-format','motif','trial-api','trial-input']) {
  byId(id).addEventListener('change',() => {
    clearTrials();
    byId('trial-status').textContent = 'Compare exports to test these settings.';
  });
}
