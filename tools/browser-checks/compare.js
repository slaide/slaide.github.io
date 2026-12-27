// Byte counts from fixtures/make-examples.mjs. Viewing a file doesn't require a
// second request just to measure its size. Eye coordinates are fractions of the frame.
const pictures = {
  photo:{side:1024, eye:[.46,.22], bytes:{png:1223446, jpg:129943, webp:78692, avif:53074, jxl:87608}},
  art:{side:512, eye:[.594,.193], bytes:{png:70978, svg:7158, palette:21781, jpg:27717, webp:19302, avif:18872, jxl:29002}}
};
const panes = ['reference','sample'];
const steps = byId('zoom').querySelectorAll('button');
const crop = {scale:1,x:0,y:0};
const decoderTrials = [];
const decoderMethods = ['ImageDecoder','createImageBitmap'];

// Size the SVG itself so the browser paints fresh paths at each zoom level.
// All offsets are fractions of the enclosing square, including on thumbnails.
function applyCrop(image) {
  image.style.width = image.style.height = crop.scale*100+'%';
  image.style.left = (50-crop.x*crop.scale*100)+'%';
  image.style.top = (50-crop.y*crop.scale*100)+'%';
  image.parentElement.classList.toggle('zoomed',crop.scale>1);
}

function showCrop(scale, x=crop.x, y=crop.y) {
  const edge = .5/scale;
  const clamp = n => Math.max(edge,Math.min(1-edge,n));
  crop.scale = scale;
  crop.x = clamp(x);
  crop.y = clamp(y);
  for (const step of steps) step.setAttribute('aria-pressed',String(Number(step.value)===scale));
  for (const id of [...panes,'difference']) applyCrop(byId(id));
  for (const img of byId('trial-grid').querySelectorAll('.picture img')) applyCrop(img);
}

for (const step of steps) {
  step.onclick = () => {
    const scale = Number(step.value);
    if (crop.scale===1) showCrop(scale,...pictures[byId('motif').value].eye);
    else showCrop(scale);
  };
}
for (const id of panes) {
  const frame = byId(id).parentElement;
  let drag, moved;
  frame.onclick = event => {
    if (moved && event.detail) return;
    if (!event.clientX && !event.clientY) {
      showCrop(crop.scale===1 ? 8 : 1,...pictures[byId('motif').value].eye);
      return;
    }
    const rect = frame.getBoundingClientRect();
    const x = (event.clientX-rect.left)/rect.width;
    const y = (event.clientY-rect.top)/rect.height;
    if (crop.scale===1) showCrop(8,x,y);
    else showCrop(crop.scale,crop.x+(x-.5)/crop.scale,crop.y+(y-.5)/crop.scale);
  };
  frame.onpointerdown = event => {
    moved = false;
    if (crop.scale===1 || event.button!==0 || !event.isPrimary) return;
    frame.setPointerCapture(event.pointerId);
    drag = {id:event.pointerId,x:event.clientX,y:event.clientY,cx:crop.x,cy:crop.y,
      width:frame.getBoundingClientRect().width*crop.scale};
  };
  frame.onpointermove = event => {
    if (!drag || drag.id!==event.pointerId) return;
    const dx = event.clientX-drag.x, dy = event.clientY-drag.y;
    if (!moved && Math.abs(dx)+Math.abs(dy)<4) return;
    moved = true;
    showCrop(crop.scale,drag.cx-dx/drag.width,drag.cy-dy/drag.width);
  };
  frame.onpointerup = frame.onpointercancel = frame.onlostpointercapture = () => { drag = null; };
  frame.onkeydown = event => {
    if (crop.scale===1) return;
    const delta = {ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]}[event.key];
    if (event.key==='Escape') showCrop(1);
    if (!delta) return;
    event.preventDefault();
    showCrop(crop.scale,crop.x+delta[0]/(5*crop.scale),crop.y+delta[1]/(5*crop.scale));
  };
}

function comparisonFile(motif, key) {
  const bytes = pictures[motif].bytes[key];
  if (key==='palette') return {file:'art-palette.png',type:'image/png',name:'Palette PNG',bytes};
  const format = formats.find(f=>f.ext===key);
  return {file:motif+'.'+key,type:exportMime(format),name:format.name,bytes};
}

function comparisonFiles() {
  const motif = byId('motif').value;
  return ['png',byId('encoding').value].map(key=>comparisonFile(motif,key));
}

function resetDifference() {
  byId('difference').hidden = true;
  byId('show-difference').setAttribute('aria-pressed','false');
  byId('difference-note').textContent = '';
}

// JPEG is flattened onto white. Use that background for both rasters so
// invisible RGB and the loss of transparency don't obscure colour error.
function drawDifference(canvas) {
  const side = pictures[byId('motif').value].side;
  canvas.width = canvas.height = side;
  const ctx = canvas.getContext('2d',{willReadFrequently:true});
  const [reference,sample] = panes.map(id => {
    const img = byId(id);
    if (!img.complete || img.naturalWidth!==side || img.naturalHeight!==side)
      throw new Error('Both images must load at their original size.');
    ctx.fillStyle = 'white';
    ctx.fillRect(0,0,side,side);
    ctx.drawImage(img,0,0);
    return ctx.getImageData(0,0,side,side);
  });
  let sum = 0;
  const a = reference.data, b = sample.data;
  for (let i=0;i<a.length;i+=4) {
    for (let c=i;c<i+3;c++) {
      const error = Math.abs(a[c]-b[c]);
      sum += error;
      b[c] = 8*error;
    }
  }
  ctx.putImageData(sample,0,0);
  return sum/(side*side*3);
}

byId('show-difference').onclick = () => {
  const canvas = byId('difference');
  if (!canvas.hidden) return resetDifference();
  const note = byId('difference-note');
  try {
    const mean = drawDifference(canvas);
    note.textContent = 'The right image shows RGB differences amplified 8×. Black means the colours match over white. Mean absolute error '+mean.toFixed(2)+' / 255.';
    canvas.hidden = false;
    byId('show-difference').setAttribute('aria-pressed','true');
  } catch (error) {
    note.textContent = 'Could not compare pixels. '+error.message;
  }
};

function compareImages() {
  const art = byId('motif').value==='art';
  const type = byId('encoding').value;
  resetDifference();
  byId('show-difference').hidden = type==='svg';
  byId('image-guide').textContent = !art ?
    'Both files use the same 1024 × 1024 crop. Look for lost feather detail and colour changes along the bill.' :
    type==='svg' ? 'The PNG has 512 × 512 pixels. Zoom in on the eye to see how SVG redraws the curves at each size.' :
    type==='palette' ? 'The reference stores RGBA values for each pixel. The palette PNG uses 249 colours including partial transparency. Try Difference ×8 along the feather edges.' :
    'Both files use a 512 × 512 rendering of the SVG. ' + (type==='jpg' ?
      'JPEG uses white in place of transparency.' : 'Check the transparent edges against the grid.');
  const files = comparisonFiles();
  for (const [i,id] of panes.entries()) {
    const {name,bytes,file} = files[i];
    const img = byId(id), link = byId('open-'+id);
    const frame = img.parentElement, message = frame.querySelector('span');
    const src = 'examples/'+file;
    link.textContent = name+(i===0 ? ' reference' : '');
    link.href = src;
    byId(id+'-size').textContent = (bytes/1024).toFixed(1)+' KiB';
    img.alt = (art ? 'Illustrated' : 'Photographed')+' kingfisher · '+name;
    img.onerror = () => {
      img.hidden = frame.disabled = true;
      message.hidden = false;
    };
    if (img.getAttribute('src')!==src) {
      img.hidden = frame.disabled = false;
      message.hidden = true;
      img.src = src;
    } else if (img.complete && !img.naturalWidth) {
      img.onerror();
    }
  }
  showDecoderResults(files);
}

function selectPicture() {
  const motif = byId('motif').value;
  const choices = Object.keys(pictures[motif].bytes).filter(key=>key!=='png');
  byId('encoding').replaceChildren(...choices.map(key => {
    const option = element('option','',comparisonFile(motif,key).name);
    option.value = key;
    return option;
  }));
  byId('encoding').value = motif==='art' ? 'svg' : 'jpg';
  showCrop(1);
  compareImages();
}
byId('motif').onchange = selectPicture;
byId('encoding').onchange = compareImages;
selectPicture();

// Keep the two APIs separate. Creating a bitmap from an image also
// includes loading the image from memory and rendering SVG paths.
async function timeFile(type, bytes, method, side) {
  const webCodecs = method==='ImageDecoder';
  if (webCodecs) {
    if (typeof ImageDecoder!=='function' || !await ImageDecoder.isTypeSupported(type))
      throw new Error('ImageDecoder does not support '+type+'.');
  } else if (typeof createImageBitmap!=='function') {
    throw new Error('createImageBitmap is unavailable.');
  }
  const blob = webCodecs ? null : new Blob([bytes],{type});
  const samplesMs = [];
  for (let i=0;i<5;i++) {
    // Chromium can display an SVG in an <img> but rejects the same Blob
    // passed directly to createImageBitmap. Give each image a fresh URL.
    const url = webCodecs ? null : URL.createObjectURL(blob);
    let decoder, image;
    try {
      const start = performance.now();
      if (webCodecs) {
        decoder = new ImageDecoder({type,data:bytes});
        const frame = await decoder.decode({frameIndex:0,completeFramesOnly:true});
        image = frame.image;
        if (!frame.complete) throw new Error('Incomplete frame.');
      } else {
        image = await createImageBitmap(await trialImage(url));
      }
      samplesMs.push(performance.now()-start);
      const width = webCodecs ? image.displayWidth : image.width;
      const height = webCodecs ? image.displayHeight : image.height;
      if (width!==side || height!==side) throw new Error('Wrong dimensions.');
    } finally {
      if (url) URL.revokeObjectURL(url);
      if (image) image.close();
      if (decoder) decoder.close();
    }
  }
  return {width:side,height:side,samplesMs,decodeMs:samplesMs.slice().sort((a,b)=>a-b)[2]};
}

function decodeLabel(time) {
  return time?.decodeMs===undefined ? '—' : time.decodeMs.toFixed(2)+' ms';
}

function showDecoderResults(displayed = comparisonFiles()) {
  const motif = byId('motif').value;
  const trial = decoderTrials.findLast(t=>t.motif===motif);
  const panel = byId('decoder-results'), rows = byId('decoder-rows');
  rows.replaceChildren();
  panel.hidden = !trial;
  if (!trial) {
    for (const id of panes) byId(id+'-time').textContent = '';
    return;
  }

  // Prefer one shared measurement path for both captions, even for SVG.
  const pair = displayed.map(({file})=>trial.files.find(f=>f.file===file));
  const shared = decoderMethods.find(m=>pair.every(f=>f.timings[m]?.decodeMs!==undefined));
  for (const [i,id] of panes.entries()) {
    const times = pair[i].timings;
    const method = shared || decoderMethods.find(m=>times[m]?.decodeMs!==undefined);
    byId(id+'-time').textContent = decodeLabel(times[method]);
    byId(id+'-time').title = method || 'Unavailable';
  }

  const side = pictures[motif].side;
  byId('decoder-title').textContent = (motif==='art' ? 'Vector illustration' : 'Photograph')+
    ' · '+side+' × '+side+' · Median of 5 decodes';
  const note = shared ? 'Image captions show '+shared+' times.' : 'No shared timing method for the displayed files.';
  let unavailable = false;
  for (const file of trial.files) {
    const row = element('tr',file===pair[1] ? 'current' : '');
    const name = element('th','',file.name);
    name.scope = 'row';
    row.appendChild(name);
    row.appendChild(element('td','',(file.bytes/1024).toFixed(1)+' KiB'));
    for (const method of decoderMethods) {
      const time = file.timings[method];
      const cell = element('td','',decodeLabel(time));
      if (file.error || time?.error) {
        unavailable = true;
        cell.title = file.error || time.error;
      }
      row.appendChild(cell);
    }
    rows.appendChild(row);
  }
  byId('decoder-note').textContent = note+(unavailable ? ' A dash means the timing is unavailable.' : '');
}

async function runDecoderTrials() {
  const button = byId('run-decoder');
  if (button.disabled) return;
  const controls = [button,byId('motif'),byId('encoding'),byId('run-encoder')];
  const motif = byId('motif').value;
  const files = Object.keys(pictures[motif].bytes).map(key=>comparisonFile(motif,key));
  const status = byId('decoder-status');
  for (const control of controls) control.disabled = true;
  try {
    for (const [i,file] of files.entries()) {
      status.textContent = 'Timing '+file.name+' · '+(i+1)+' of '+files.length+'…';
      file.timings = {};
      let bytes;
      try {
        const response = await fetch('examples/'+file.file);
        if (!response.ok) throw new Error('Could not fetch '+file.file);
        bytes = await response.arrayBuffer();
        file.bytes = bytes.byteLength;
      } catch (error) {
        file.error = error.message || String(error);
        continue;
      }
      for (const method of decoderMethods) {
        try {
          file.timings[method] = await timeFile(file.type,bytes,method,pictures[motif].side);
        } catch (error) {
          file.timings[method] = {error:error.message || String(error)};
        }
      }
    }
    decoderTrials.push({motif,files});
    showDecoderResults();
    byId('decoder-results').open = true;
    status.textContent = '';
  } finally {
    for (const control of controls) control.disabled = false;
  }
}
byId('run-decoder').onclick = runDecoderTrials;
