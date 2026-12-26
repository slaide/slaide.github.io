// Presence checks do not enumerate devices, request permission or start capture.
const interfaces = {
  Graphics: [
    ['WebXR', () => navigator.xr], ['OffscreenCanvas', () => window.OffscreenCanvas],
    ['ImageBitmap', () => window.createImageBitmap], ['ImageDecoder', () => window.ImageDecoder]
  ],
  Devices: [
    ['WebHID', () => navigator.hid], ['WebUSB', () => navigator.usb],
    ['Web Serial', () => navigator.serial], ['Web Bluetooth', () => navigator.bluetooth],
    ['Web MIDI', () => navigator.requestMIDIAccess], ['Gamepad', () => navigator.getGamepads]
  ],
  Media: [
    ['WebCodecs · video', () => window.VideoDecoder], ['WebCodecs · audio', () => window.AudioDecoder],
    ['Web Audio', () => window.AudioContext], ['Media Source', () => window.MediaSource],
    ['MediaRecorder', () => window.MediaRecorder], ['Screen capture', () => navigator.mediaDevices && navigator.mediaDevices.getDisplayMedia]
  ],
  Storage: [
    ['IndexedDB', () => window.indexedDB], ['Cache Storage', () => window.caches],
    ['Origin private file system', () => navigator.storage && navigator.storage.getDirectory],
    ['File System Access', () => window.showOpenFilePicker]
  ],
  Networking: [
    ['WebSocket', () => window.WebSocket], ['WebTransport', () => window.WebTransport],
    ['EventSource', () => window.EventSource], ['WebRTC', () => window.RTCPeerConnection],
    ['RTCDataChannel', () => window.RTCDataChannel]
  ],
  Execution: [
    ['WebAssembly', () => window.WebAssembly], ['SharedArrayBuffer', () => window.SharedArrayBuffer],
    ['Web Workers', () => window.Worker], ['SharedWorker', () => window.SharedWorker],
    ['Service Worker', () => navigator.serviceWorker]
  ],
  Platform: [
    ['Notifications', () => window.Notification], ['Clipboard', () => navigator.clipboard],
    ['Geolocation', () => navigator.geolocation], ['Accelerometer', () => window.Accelerometer],
    ['Screen Wake Lock', () => navigator.wakeLock], ['Web Share', () => navigator.share]
  ]
};

const apiResults = {};
const tasks = [];
function probe(parent, name, test) {
  const line = element('div','api');
  const label = element('span','',name);
  parent.appendChild(line);
  function show(state, note) {
    apiResults[name] = {state, note};
    line.textContent = '';
    line.append(mark(state),label,element('small','',note));
  }
  show('pending','Running');
  async function run() {
    let timer;
    try {
      const timeout = new Promise(resolve => {
        timer = setTimeout(() => resolve(['unknown','Timed out']), 6000);
      });
      const result = await Promise.race([test(),timeout]);
      show(result[0],result[1]);
    } catch (error) {
      show('unknown',error.name || 'Blocked');
    } finally {
      clearTimeout(timer);
    }
  }
  tasks.push(run());
}

function webGL(version) {
  const gl = document.createElement('canvas').getContext(version);
  if (!gl) return ['fail','No context'];
  gl.clearColor(0,1,0,1);
  gl.clear(gl.COLOR_BUFFER_BIT);
  const pixel = new Uint8Array(4);
  gl.readPixels(0,0,1,1,gl.RGBA,gl.UNSIGNED_BYTE,pixel);
  const free = gl.getExtension('WEBGL_lose_context');
  if (free) free.loseContext();
  return pixel.join() === '0,255,0,255' ? ['pass','Pixel matched'] : ['fail','Pixel differed'];
}

async function webGPU() {
  if (!navigator.gpu) return ['fail','Not exposed'];
  const adapter = await navigator.gpu.requestAdapter();
  return adapter ? ['pass','Adapter found'] : ['unknown','No adapter'];
}

for (const group of Object.keys(interfaces)) {
  const block = element('div','api-group');
  block.appendChild(element('h3','',group));
  byId('api-list').appendChild(block);
  if (group === 'Graphics') {
    probe(block,'WebGL',() => webGL('webgl'));
    probe(block,'WebGL 2',() => webGL('webgl2'));
    probe(block,'WebGPU',webGPU);
  }
  if (group === 'Execution') {
    probe(block,'WebAssembly SIMD',() => {
      if (!window.WebAssembly) return ['fail','Not exposed'];
      // () -> v128 returning i32x4.splat(0).
      const module = new Uint8Array([0,97,115,109,1,0,0,0,1,5,1,96,0,1,123,3,2,1,0,10,8,1,6,0,65,0,253,17,11]);
      return WebAssembly.validate(module) ? ['pass','Validated'] : ['fail','Rejected'];
    });
    probe(block,'WebAssembly threads',() => {
      if (!window.WebAssembly || !window.SharedArrayBuffer) return ['fail','No shared memory'];
      const memory = new WebAssembly.Memory({initial:1, maximum:1, shared:true});
      return memory.buffer instanceof SharedArrayBuffer ? ['pass','Shared memory'] : ['fail','Unshared'];
    });
  }
  for (const [name, get] of interfaces[group]) {
    probe(block,name,() => get() ? ['pass','Exposed'] : ['fail','Not exposed']);
  }
}

Promise.all([imagesReady, ...tasks]).then(() => {
  const save = byId('save');
  save.disabled = false;
  save.onclick = () => {
    const result = {date:new Date().toISOString(), browser:navigator.userAgent, display:byId('display').textContent,
      secureContext:window.isSecureContext, images:reports, apis:apiResults};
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
