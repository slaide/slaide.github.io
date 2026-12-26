// Run small local operations when possible. Device, picker and network
// methods are inspected without calling them.
const pass = note => ['pass',note];
const fail = note => ['fail',note];
const unknown = note => ['unknown',note];

function methods(target, names) {
  const found = names.filter(name => target && typeof target[name] === 'function');
  const missing = names.filter(name => !found.includes(name));
  if (!found.length) return fail('Missing ' + missing.join(', '));
  const result = 'Methods · ' + found.join(', ');
  return missing.length ? unknown(result + ' · Missing ' + missing.join(', ')) : pass(result);
}

// Keep each configuration independent. An unrecognised codec may reject
// a query instead of returning false.
async function codecs(samples, supports) {
  const yes = [], no = [], errors = [];
  for (const [label, config] of samples) {
    try {
      (await supports(config) ? yes : no).push(label);
    } catch (error) {
      errors.push(label + ' (' + error.name + ')');
    }
  }
  const notes = [];
  if (yes.length) notes.push('Supported · ' + yes.join(', '));
  if (no.length) notes.push('Unsupported · ' + no.join(', '));
  if (errors.length) notes.push('Unknown · ' + errors.join(', '));
  return [yes.length ? 'pass' : errors.length ? 'unknown' : 'fail',notes.join(' / ')];
}

function webGL(version) {
  const gl = document.createElement('canvas').getContext(version);
  if (!gl) return fail(version === 'webgl' ? 'No WebGL 1 context' : 'No WebGL 2 context');
  try {
    gl.clearColor(0,1,0,1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    const pixel = new Uint8Array(4);
    gl.readPixels(0,0,1,1,gl.RGBA,gl.UNSIGNED_BYTE,pixel);
    if (pixel.join() !== '0,255,0,255') return fail('Expected green, read RGBA ' + pixel.join());
    return pass('Green pixel matched · Max texture ' + gl.getParameter(gl.MAX_TEXTURE_SIZE) + ' px');
  } finally {
    const free = gl.getExtension('WEBGL_lose_context');
    if (free) free.loseContext();
  }
}

async function webGPU() {
  if (!navigator.gpu) return fail('GPU interface unavailable');
  const adapter = await navigator.gpu.requestAdapter();
  if (!adapter) return unknown('No adapter available');
  return pass('Adapter found · Max 2D texture ' + adapter.limits.maxTextureDimension2D + ' px');
}

function checkGreen(ctx) {
  const pixel = ctx.getImageData(0,0,1,1).data;
  return pixel.join() === '0,255,0,255' ? pass('Green pixel matched') :
    fail('Expected green, read RGBA ' + pixel.join());
}

function offscreen() {
  if (!window.OffscreenCanvas) return fail('OffscreenCanvas unavailable');
  const ctx = new OffscreenCanvas(1,1).getContext('2d');
  if (!ctx) return fail('No offscreen 2D context');
  ctx.fillStyle = '#00ff00';
  ctx.fillRect(0,0,1,1);
  return checkGreen(ctx);
}

async function bitmap() {
  if (!window.createImageBitmap) return fail('Missing createImageBitmap');
  const ctx = document.createElement('canvas').getContext('2d');
  if (!ctx) return unknown('Needs a 2D canvas');
  ctx.fillStyle = '#00ff00';
  ctx.fillRect(0,0,1,1);
  const copy = await createImageBitmap(ctx.canvas,0,0,1,1);
  try {
    ctx.clearRect(0,0,1,1);
    ctx.drawImage(copy,0,0);
    return checkGreen(ctx);
  } finally {
    copy.close();
  }
}

async function audio() {
  if (!window.OfflineAudioContext) return fail('Offline audio unavailable');
  const ctx = new OfflineAudioContext(1,128,44100);
  const source = ctx.createBufferSource();
  source.buffer = ctx.createBuffer(1,128,44100);
  source.buffer.getChannelData(0)[0] = 0.5;
  source.connect(ctx.destination);
  source.start();
  const buffer = await ctx.startRendering();
  return buffer.getChannelData(0)[0] === 0.5 ? pass('128 samples rendered · Impulse matched') :
    fail('Rendered impulse differed');
}

function dataChannel() {
  if (!window.RTCPeerConnection || !window.RTCDataChannel) return fail('No WebRTC data channel');
  const pc = new RTCPeerConnection({iceServers:[]});
  try {
    const channel = pc.createDataChannel('test');
    const ordered = channel.ordered;
    channel.close();
    return ordered ? pass('Ordered channel created') : fail('Channel was unordered');
  } finally {
    pc.close();
  }
}

function wasm() {
  if (!window.WebAssembly) return fail('WebAssembly unavailable');
  // (module (func (export "f") (result i32) i32.const 42))
  const bytes = new Uint8Array([0,97,115,109,1,0,0,0,1,5,1,96,0,1,127,3,2,1,0,
    7,5,1,1,102,0,0,10,6,1,4,0,65,42,11]);
  const instance = new WebAssembly.Instance(new WebAssembly.Module(bytes));
  return instance.exports.f() === 42 ? pass('Module returned 42') : fail('Unexpected return value');
}

function simd() {
  if (!window.WebAssembly) return fail('WebAssembly unavailable');
  // () -> v128 returning i32x4.splat(0).
  const bytes = new Uint8Array([0,97,115,109,1,0,0,0,1,5,1,96,0,1,123,3,2,1,0,10,8,1,6,0,65,0,253,17,11]);
  return WebAssembly.validate(bytes) ? pass('i32x4.splat validated') : fail('SIMD module rejected');
}

function threads() {
  if (!window.WebAssembly) return fail('WebAssembly unavailable');
  const memory = new WebAssembly.Memory({initial:1, maximum:1, shared:true});
  // The global SharedArrayBuffer constructor may be hidden even though
  // WebAssembly.Memory can allocate a shared buffer.
  return Object.prototype.toString.call(memory.buffer) === '[object SharedArrayBuffer]' ?
    pass('64 KiB shared memory allocated') : fail('Memory was unshared');
}

function atomic() {
  if (!window.SharedArrayBuffer) return fail(window.crossOriginIsolated ?
    'SharedArrayBuffer unavailable' : 'Constructor unavailable · Check cross-origin isolation');
  if (!window.Atomics) return fail('Atomics unavailable');
  const view = new Int32Array(new SharedArrayBuffer(4));
  Atomics.add(view,0,1);
  return Atomics.load(view,0) === 1 ? pass('Atomic increment matched') : fail('Atomic increment differed');
}

function workerEcho(shared, cleanup) {
  if (shared ? !window.SharedWorker : !window.Worker) return fail('Worker constructor unavailable');
  const source = shared ? 'onconnect = e => { const p = e.ports[0]; p.onmessage = m => p.postMessage(m.data); }' :
    'onmessage = m => postMessage(m.data)';
  const url = URL.createObjectURL(new Blob([source],{type:'text/javascript'}));
  cleanup.push(() => URL.revokeObjectURL(url));
  const worker = shared ? new SharedWorker(url) : new Worker(url);
  const port = shared ? worker.port : worker;
  cleanup.push(() => shared ? port.close() : worker.terminate());
  return new Promise(resolve => {
    worker.onerror = () => resolve(unknown('Could not start a local worker'));
    port.onmessage = event => resolve(event.data === 'ping' ? pass('Message round trip matched') :
      fail('Reply differed'));
    port.postMessage('ping');
  });
}

// Each row has a documentation target, a description and a probe.
// Keep API access inside the probe so blocked getters affect only one row.
const interfaces = {
  Graphics: [
    ['WebGL','WebGL_API','Clear a WebGL 1 canvas to green and read back a pixel.',() => webGL('webgl')],
    ['WebGL 2','WebGL2RenderingContext','Repeat the pixel check in a WebGL 2 context.',() => webGL('webgl2')],
    ['WebGPU','WebGPU_API','Request a graphics adapter and read its texture limit.',webGPU],
    ['WebXR','WebXR_Device_API','Ask whether an inline XR session can run within the page.',async () => {
      if (!navigator.xr) return fail('XR interface unavailable');
      return await navigator.xr.isSessionSupported('inline') ? pass('Inline sessions supported') :
        fail('Inline sessions unsupported');
    }],
    ['OffscreenCanvas','OffscreenCanvas','Paint and read a pixel on a detached 2D canvas.',offscreen],
    ['ImageBitmap','Window/createImageBitmap','Copy a pixel to a bitmap, clear the canvas and draw it back.',bitmap],
    ['ImageDecoder','ImageDecoder','Query WebCodecs still image types separately from the image table.',() => {
      if (!window.ImageDecoder) return fail('ImageDecoder unavailable');
      return codecs([['PNG','image/png'],['WebP','image/webp'],['AVIF','image/avif'],['JPEG XL','image/jxl']],
        type => ImageDecoder.isTypeSupported(type));
    }]
  ],
  Devices: [
    ['WebHID','WebHID_API','List authorised human interface devices or ask to pair one.',
      () => methods(navigator.hid,['getDevices','requestDevice'])],
    ['WebUSB','WebUSB_API','List authorised USB devices or open the USB chooser.',
      () => methods(navigator.usb,['getDevices','requestDevice'])],
    ['Web Serial','Web_Serial_API','Find granted serial ports or ask the user to select a port.',
      () => methods(navigator.serial,['getPorts','requestPort'])],
    ['Web Bluetooth','Web_Bluetooth_API','Check Bluetooth availability or select a nearby BLE device.',
      () => methods(navigator.bluetooth,['getAvailability','requestDevice'])],
    ['Web MIDI','Web_MIDI_API','Request access to MIDI input and output ports.',
      () => methods(navigator,['requestMIDIAccess'])],
    ['Gamepad','Gamepad_API','Read controller buttons and axes after user interaction.',
      () => methods(navigator,['getGamepads'])]
  ],
  Media: [
    ['WebCodecs · video','VideoDecoder/isConfigSupported_static','Query video decoder configurations at 640 × 360.',() => {
      if (!window.VideoDecoder) return fail('VideoDecoder unavailable');
      return codecs([['VP8','vp8'],['VP9','vp09.00.30.08'],['H.264','avc1.42E01E'],['AV1','av01.0.04M.08']],
        async codec => (await VideoDecoder.isConfigSupported({codec,codedWidth:640,codedHeight:360})).supported);
    }],
    ['WebCodecs · audio','AudioDecoder/isConfigSupported_static','Query stereo audio decoders at 48 kHz.',() => {
      if (!window.AudioDecoder) return fail('AudioDecoder unavailable');
      return codecs([['Opus','opus'],['AAC','mp4a.40.2'],['FLAC','flac']],
        async codec => (await AudioDecoder.isConfigSupported({codec,sampleRate:48000,numberOfChannels:2})).supported);
    }],
    ['Web Audio','OfflineAudioContext','Render a short impulse offline and check its first sample.',audio],
    ['Media Source','MediaSource/isTypeSupported_static','Check which video segments a media buffer accepts.',() => {
      if (!window.MediaSource) return fail('MediaSource unavailable');
      return codecs([['WebM (VP8)','video/webm; codecs="vp8"'],['MP4 (H.264)','video/mp4; codecs="avc1.42E01E"']],
        type => MediaSource.isTypeSupported(type));
    }],
    ['MediaRecorder','MediaRecorder/isTypeSupported_static','Query recording formats without starting a recording.',() => {
      if (!window.MediaRecorder) return fail('MediaRecorder unavailable');
      return codecs([['WebM (Opus)','audio/webm; codecs=opus'],['WebM (VP8)','video/webm; codecs=vp8'],
        ['MP4 (H.264)','video/mp4; codecs=avc1.42E01E']],type => MediaRecorder.isTypeSupported(type));
    }],
    ['Screen capture','MediaDevices/getDisplayMedia','Ask the user to share a screen, window or tab.',
      () => methods(navigator.mediaDevices,['getDisplayMedia'])]
  ],
  Storage: [
    ['IndexedDB','IDBFactory/cmp','Compare two numeric keys without creating a database.',() => {
      if (!window.indexedDB) return fail('IndexedDB unavailable');
      return indexedDB.cmp(1,2) === -1 ? pass('Key 1 sorted before key 2') : fail('Unexpected key order');
    }],
    ['Cache Storage','CacheStorage','Look up a test cache name without creating a cache.',async () => {
      if (!window.caches) return fail('Cache Storage unavailable');
      return typeof await caches.has('browser-checks-test') === 'boolean' ?
        pass('Cache lookup completed') : fail('Unexpected lookup result');
    }],
    ['Origin private file system','File_System_API/Origin_private_file_system','Get a private storage directory for this site.',
      () => methods(navigator.storage,['getDirectory'])],
    ['File System Access','Window/showOpenFilePicker','Choose a file to open, a save location or a directory.',
      () => methods(window,['showOpenFilePicker','showSaveFilePicker','showDirectoryPicker'])]
  ],
  Networking: [
    ['WebSocket','WebSocket','Send messages over a two-way connection to a server.',
      () => methods(window.WebSocket && WebSocket.prototype,['send','close'])],
    ['WebTransport','WebTransport','Create one-way and two-way streams over HTTP/3.',
      () => methods(window.WebTransport && WebTransport.prototype,['createUnidirectionalStream','createBidirectionalStream'])],
    ['EventSource','EventSource','Listen for server-sent events and close the stream.',
      () => methods(window.EventSource && EventSource.prototype,['addEventListener','close'])],
    ['WebRTC','RTCPeerConnection','Negotiate a peer connection and add media tracks.',
      () => methods(window.RTCPeerConnection && RTCPeerConnection.prototype,['createOffer','createAnswer','addTrack'])],
    ['RTCDataChannel','RTCDataChannel','Create an ordered data channel locally, then close it without connecting.',dataChannel]
  ],
  Execution: [
    ['WebAssembly','../JavaScript/Reference/Global_Objects/WebAssembly','Compile and run a tiny module with a known return value.',wasm],
    ['WebAssembly SIMD','https://v8.dev/features/simd','Validate an instruction that fills four integer lanes at once.',simd],
    ['WebAssembly threads','../JavaScript/Reference/Global_Objects/WebAssembly/Memory','Allocate a shared memory page, a prerequisite for threads.',threads],
    ['SharedArrayBuffer','../JavaScript/Reference/Global_Objects/SharedArrayBuffer','Allocate a shared integer and increment it atomically.',atomic],
    ['Web Workers','Worker','Send a message to a dedicated worker and check the reply.',
      cleanup => workerEcho(false,cleanup)],
    ['SharedWorker','SharedWorker','Exchange a message through a shared worker’s port.',
      cleanup => workerEcho(true,cleanup)],
    ['Service Worker','ServiceWorkerContainer','Register background scripts and look up registrations for this site.',
      () => methods(navigator.serviceWorker,['register','getRegistration'])]
  ],
  Platform: [
    ['Notifications','Notification/permission_static','Read the current notification permission without asking for it.',() => {
      if (!window.Notification) return fail('Notifications unavailable');
      const permission = Notification.permission;
      const note = 'Permission · ' + (permission || 'unknown');
      return permission === 'denied' || !permission ? unknown(note) : pass(note);
    }],
    ['Clipboard','Clipboard','Read and write plain text or other clipboard formats.',
      () => methods(navigator.clipboard,['readText','writeText','read','write'])],
    ['Geolocation','Geolocation','Request a single position or follow changes in location.',
      () => methods(navigator.geolocation,['getCurrentPosition','watchPosition','clearWatch'])],
    ['Accelerometer','Accelerometer','Start and stop readings of acceleration along three axes.',
      () => methods(window.Accelerometer && Accelerometer.prototype,['start','stop'])],
    ['Screen Wake Lock','Screen_Wake_Lock_API','Request that the screen stay awake while the page is visible.',
      () => methods(navigator.wakeLock,['request'])],
    ['Web Share','Navigator/canShare','Check whether a short text can be shared without opening the share sheet.',() => {
      if (!navigator.share || !navigator.canShare) return methods(navigator,['share','canShare']);
      return navigator.canShare({text:'Hello'}) ? pass('Text can be shared') : fail('Text sharing unavailable');
    }]
  ]
};

const apiResults = {};
const tasks = [];
function probe(parent, [name, doc, description, test]) {
  const line = element('div','api');
  const label = element('a','',name);
  label.href = doc.startsWith('https:') ? doc : 'https://developer.mozilla.org/en-US/docs/Web/API/' + doc;
  label.target = '_blank';
  label.rel = 'noopener noreferrer';
  parent.appendChild(line);
  function show(state, note) {
    apiResults[name] = {state, note};
    line.textContent = '';
    const icon = mark(state);
    if (state === 'unknown') icon.setAttribute('aria-label','Inconclusive');
    line.append(icon,label,element('small','',description),element('span','api-result',note));
  }
  show('pending','Running');
  async function run() {
    let timer;
    const cleanup = [];
    try {
      const timeout = new Promise(resolve => {
        timer = setTimeout(() => resolve(unknown('Timed out after 6 seconds')), 6000);
      });
      const result = await Promise.race([test(cleanup),timeout]);
      show(result[0],result[1]);
    } catch (error) {
      show('unknown',error.name || 'Blocked');
    } finally {
      clearTimeout(timer);
      for (const close of cleanup.reverse()) close();
    }
  }
  tasks.push(run());
}

byId('api-context').textContent = (window.isSecureContext ? 'Secure context' : 'Insecure context') +
  ' · Cross-origin isolation ' + (window.crossOriginIsolated ? 'on' : 'off');
for (const group of Object.keys(interfaces)) {
  const block = element('div','api-group');
  block.id = 'api-' + group.toLowerCase();
  block.appendChild(element('h3','',group));
  byId('api-list').appendChild(block);
  const link = element('a','',group);
  link.href = '#' + block.id;
  byId('api-links').appendChild(link);
  for (const entry of interfaces[group]) probe(block,entry);
}

Promise.all([imagesReady, ...tasks]).then(() => {
  const save = byId('save');
  save.disabled = false;
  save.onclick = () => {
    const result = {date:new Date().toISOString(), browser:navigator.userAgent, display:byId('display').textContent,
      secureContext:window.isSecureContext, crossOriginIsolated:window.crossOriginIsolated,
      images:reports, apis:apiResults};
    const link = element('a');
    link.download = 'browser-checks.json';
    link.href = URL.createObjectURL(new Blob([JSON.stringify(result,null,2)],{type:'application/json'}));
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(link.href), 30000);
  };
  document.documentElement.setAttribute('data-ready','true');
});
