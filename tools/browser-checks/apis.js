// Automatic probes use local operations. The gamepad panel reads devices
// only in response to its own controls.
const pass = note => ['pass',note];
const fail = note => ['fail',note];
const unknown = note => ['unknown',note];

function capability(name, available, yes = 'Available', no = 'Unavailable') {
  return {name, state:available ? 'pass' : 'fail', note:available ? yes : no};
}

function attempt(name, test) {
  try {
    const [state,note] = test();
    return {name,state,note};
  } catch (error) {
    return {name,state:error.name === 'NotSupportedError' ? 'fail' : 'unknown',note:error.name};
  }
}

function methods(target, names) {
  const checks = names.map(name => capability(name,target && typeof target[name] === 'function'));
  const found = checks.filter(c => c.state === 'pass').map(c => c.name);
  const missing = names.filter(name => !found.includes(name));
  if (!found.length) return ['fail','Missing ' + missing.join(', '),checks];
  const result = 'Methods · ' + found.join(', ');
  return [missing.length ? 'unknown' : 'pass',
    missing.length ? result + ' · Missing ' + missing.join(', ') : result,checks];
}

// Keep each configuration independent. An unrecognised codec may reject
// a query instead of returning false.
async function codecs(samples, supports) {
  const checks = [];
  for (const [name, config] of samples) {
    try {
      checks.push(capability(name,await supports(config),'Accepted · ' + config,'Rejected · ' + config));
    } catch (error) {
      checks.push({name,state:'unknown',note:error.name});
    }
  }
  const yes = checks.filter(c => c.state === 'pass').map(c => c.name);
  const errors = checks.some(c => c.state === 'unknown');
  return [yes.length ? 'pass' : errors ? 'unknown' : 'fail',
    yes.length ? 'Supported · ' + yes.join(', ') : errors ? 'Some queries failed' : 'No tested format supported',checks];
}

function canvas2D() {
  const canvas = () => document.createElement('canvas');
  const ctx = canvas().getContext('2d');
  if (!ctx) return fail('No 2D context');
  ctx.fillStyle = '#00ff00';
  ctx.fillRect(0,0,1,1);
  const checks = [
    attempt('sRGB pixel',() => checkGreen(ctx)),
    attempt('Display P3',() => {
      const wide = canvas().getContext('2d',{colorSpace:'display-p3'});
      if (!wide || !wide.getContextAttributes || wide.getContextAttributes().colorSpace !== 'display-p3') {
        return fail('No Display P3 context');
      }
      wide.fillStyle = 'color(display-p3 1 0 0)';
      wide.fillRect(0,0,1,1);
      const pixel = wide.getImageData(0,0,1,1,{colorSpace:'display-p3'});
      return pixel.colorSpace === 'display-p3' && pixel.data.join() === '255,0,0,255' ?
        pass('P3 red survived readback') : fail('P3 red differed or fell back to sRGB');
    }),
    attempt('Float16 pixels',() => {
      const pixel = ctx.getImageData(0,0,1,1,{pixelFormat:'rgba-float16'});
      return pixel.pixelFormat === 'rgba-float16' && pixel.data.BYTES_PER_ELEMENT === 2 &&
        pixel.data.join() === '0,1,0,1' ? pass('Green read as four half floats') :
        fail('Expected half floats, got ' + pixel.data.constructor.name);
    })
  ];
  return [checks[0].state,checks[0].note,checks];
}

function cloneChecks() {
  if (!window.structuredClone) return fail('Missing structuredClone');
  const checks = [
    attempt('Circular reference',() => {
      const source = {};
      source.self = source;
      const copy = structuredClone(source);
      return copy !== source && copy.self === copy ? pass('Cycle preserved') : fail('Identity mismatch');
    }),
    attempt('ArrayBuffer transfer',() => {
      const bytes = new Uint8Array([37]);
      const copy = structuredClone(bytes,{transfer:[bytes.buffer]});
      return bytes.buffer.byteLength === 0 && copy[0] === 37 ?
        pass('Source detached and byte preserved') : fail('Source retained or byte lost');
    })
  ];
  return [checks[0].state,checks[0].note,checks];
}

// Draw one red point over the green clear colour. The second readback
// must differ, even on an implementation that accepts but ignores draws.
function drawPoint(gl, modern) {
  const program = gl.createProgram();
  const version = modern ? '#version 300 es\n' : '';
  try {
    const shaders = [
      [gl.VERTEX_SHADER,'Vertex','void main(){gl_Position=vec4(0.,0.,0.,1.);gl_PointSize=1.;}'],
      [gl.FRAGMENT_SHADER,'Fragment','precision mediump float;\n' + (modern ? 'out vec4 colour;\n' : '') +
        'void main(){' + (modern ? 'colour' : 'gl_FragColor') + '=vec4(1.,0.,0.,1.);}']
    ];
    for (const [kind,label,source] of shaders) {
      const shader = gl.createShader(kind);
      gl.shaderSource(shader,version + source);
      gl.compileShader(shader);
      const ok = gl.getShaderParameter(shader,gl.COMPILE_STATUS);
      if (ok) gl.attachShader(program,shader);
      gl.deleteShader(shader);
      if (!ok) return fail(label + ' shader failed to compile');
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program,gl.LINK_STATUS)) return fail('Program failed to link');
    gl.useProgram(program);
    gl.viewport(0,0,1,1);
    gl.drawArrays(gl.POINTS,0,1);
    const pixel = new Uint8Array(4);
    gl.readPixels(0,0,1,1,gl.RGBA,gl.UNSIGNED_BYTE,pixel);
    return pixel.join() === '255,0,0,255' ? pass('Compiled, linked and drew a red point') :
      fail('Expected red, read RGBA ' + pixel.join());
  } finally {
    gl.deleteProgram(program);
  }
}

function webGL(version) {
  const gl = document.createElement('canvas').getContext(version);
  if (!gl) return fail(version === 'webgl' ? 'No WebGL 1 context' : 'No WebGL 2 context');
  try {
    gl.clearColor(0,1,0,1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    const pixel = new Uint8Array(4);
    gl.readPixels(0,0,1,1,gl.RGBA,gl.UNSIGNED_BYTE,pixel);
    const clear = capability('Clear and read',pixel.join() === '0,255,0,255',
      'Green pixel matched','Expected green, read RGBA ' + pixel.join());
    const draw = attempt('Shader draw',() => drawPoint(gl,version === 'webgl2'));
    const checks = [clear,draw];
    const extensions = gl.getSupportedExtensions() || [];
    for (const name of ['EXT_texture_filter_anisotropic','WEBGL_compressed_texture_s3tc',
      'WEBGL_compressed_texture_astc',version === 'webgl2' ? 'EXT_color_buffer_float' : 'OES_texture_float']) {
      checks.push(capability(name,extensions.includes(name),'Extension listed','Extension absent'));
    }
    const error = checks.slice(0,2).find(c => c.state !== 'pass');
    return error ? [error.state,error.note,checks] :
      ['pass','Both pixels matched · Max texture ' + gl.getParameter(gl.MAX_TEXTURE_SIZE) + ' px',checks];
  } finally {
    const free = gl.getExtension('WEBGL_lose_context');
    if (free) free.loseContext();
  }
}

async function webGPU() {
  if (!navigator.gpu) return fail('GPU interface unavailable');
  const adapter = await navigator.gpu.requestAdapter();
  if (!adapter) return unknown('No adapter available');
  const checks = ['shader-f16','timestamp-query','texture-compression-bc','texture-compression-etc2',
    'texture-compression-astc','float32-filterable'].map(name =>
    capability(name,adapter.features.has(name),'Adapter feature listed','Adapter feature absent'));
  return ['pass','Adapter found · Max 2D texture ' + adapter.limits.maxTextureDimension2D + ' px',checks];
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
    ['Canvas 2D','CanvasRenderingContext2D/getImageData','Read a green pixel, then check P3 and half-float readback.',canvas2D],
    ['WebGL','WebGL_API','Read back a green clear and a red point drawn by shaders.',() => webGL('webgl')],
    ['WebGL 2','WebGL2RenderingContext','Repeat both pixel checks with GLSL ES 3.00 shaders.',() => webGL('webgl2')],
    ['WebGPU','WebGPU_API','Request an adapter and inspect its texture limit and optional features.',webGPU],
    ['WebXR','WebXR_Device_API','Ask whether an inline XR session can run within the page.',async () => {
      if (!navigator.xr) return fail('XR interface unavailable');
      return await navigator.xr.isSessionSupported('inline') ? pass('Inline sessions supported') :
        fail('Inline sessions unsupported');
    }],
    ['OffscreenCanvas','OffscreenCanvas','Paint and read a pixel on a detached 2D canvas.',offscreen],
    ['ImageBitmap','Window/createImageBitmap','Copy a pixel to a bitmap, clear the canvas and draw it back.',bitmap],
    ['ImageDecoder','ImageDecoder','Query still image types. Use Time all formats in Compare images to measure every encoding of the selected picture.',() => {
      if (!window.ImageDecoder) return fail('ImageDecoder unavailable');
      return codecs([['PNG','image/png'],['JPEG','image/jpeg'],['WebP','image/webp'],['AVIF','image/avif'],['JPEG XL','image/jxl']],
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
    ['Gamepad','Gamepad_API','Check the input method, connection events and haptic interfaces.',gamepadAPI]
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
    ['Structured clone','Window/structuredClone','Copy a cyclic object, then transfer a byte buffer.',cloneChecks],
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

function checkList(checks) {
  const panel = element('div','check-list');
  for (const check of checks) {
    const row = element('div','check-item');
    const icon = mark(check.state);
    if (check.state === 'unknown') icon.setAttribute('aria-label','Inconclusive');
    const title = element('span','check-name',check.name);
    if (check.description) title.appendChild(element('small','purpose',check.description));
    row.append(icon,title,element('span','check-note',check.note));
    panel.appendChild(row);
  }
  return panel;
}

const apiResults = {};
const tasks = [];
function probe(parent, [name, doc, description, test]) {
  const line = element('div','api');
  const label = element('a','',name);
  label.href = doc.startsWith('https:') ? doc : 'https://developer.mozilla.org/en-US/docs/Web/API/' + doc;
  label.target = '_blank';
  label.rel = 'noopener noreferrer';
  parent.appendChild(line);
  function show(state, note, checks) {
    apiResults[name] = {state, note, checks};
    line.textContent = '';
    const icon = mark(state);
    if (state === 'unknown') icon.setAttribute('aria-label','Inconclusive');
    const result = element('div','api-notes');
    result.appendChild(element('span','api-result',note));
    line.append(icon,label,element('small','',description),result);
    if (checks && checks.length > 1) {
      const panel = checkList(checks);
      panel.hidden = true;
      panel.id = 'checks-' + name.toLowerCase().replace(/[^a-z0-9]+/g,'-');
      const count = checks.filter(c => c.state === 'pass').length;
      const button = element('button','api-toggle',count + ' of ' + checks.length + ' checks passed');
      button.setAttribute('aria-controls',panel.id);
      button.setAttribute('aria-expanded','false');
      button.onclick = () => {
        panel.hidden = !panel.hidden;
        button.setAttribute('aria-expanded',String(!panel.hidden));
      };
      result.appendChild(button);
      line.appendChild(panel);
    }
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
      show(...result);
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
  if (group === 'Devices') block.appendChild(byId('gamepad-test'));
}

byId('scan-pads').onclick = scanGamepads;
tasks.push(runLanguageSuites());

Promise.all([imagesReady, ...tasks]).then(() => {
  const save = byId('save');
  save.disabled = false;
  save.onclick = () => {
    const result = {date:new Date().toISOString(), browser:navigator.userAgent, display:byId('display').textContent,
      secureContext:window.isSecureContext, crossOriginIsolated:window.crossOriginIsolated,
      images:reports, decoderTrials, encoderTrials, apis:apiResults, gamepads, javascript:languageResults};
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
