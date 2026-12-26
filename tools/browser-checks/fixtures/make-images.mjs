// Optional maintenance tool. The site and tests use the checked-in files directly.
// Run with Node 22+, ImageMagick 7, libjpeg-turbo, libavif, libheif (x265), libjxl, jxrlib and FFmpeg.
import {execFileSync} from 'node:child_process';
import {writeFileSync as write, readFileSync as read, mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import {crc32, deflateSync} from 'node:zlib';

process.chdir(fileURLToPath(new URL('../images/', import.meta.url)));
const work = mkdtempSync(join(tmpdir(), 'charts-'));
process.on('exit', () => rmSync(work, {recursive:true, force:true}));
const temp = name => join(work, name);
const run = (binary, ...args) => execFileSync(binary, args);
const magick = (...args) => run('magick', ...args);
const avif = (...args) => run('avifenc', '-j', '2', '-s', '8', ...args);
const jxl = (...args) => run('cjxl', '--num_threads=2', '-d', '0', ...args);
const jpg = (source, dest, ...args) => run('cjpeg', '-quality', '100', ...args, '-outfile', dest, source);
const byte = x => Math.round(Math.min(1, Math.max(0, x)) * 255);
const palette = ['183047', '0099ac', '76deca', 'ffede0', 'fc8a32', 'd94458', '6241a3', '386ee6'];
const colours = palette.map(c => [...Buffer.from(c, 'hex')]);

function raster(width, height, pixel) {
  const values = [];
  for (let y = 0; y < height; ++y) {
    for (let x = 0; x < width; ++x) values.push(...pixel(x, y));
  }
  return values;
}

function tiles(file, fn) {
  const raw = Buffer.from(raster(64, 32, (x, y) => fn((x >> 4) + (y >> 4) * 4)));
  write(temp('tiles.rgba'), raw);
  magick('-size', '64x32', '-depth', '8', 'rgba:' + temp('tiles.rgba'), '-strip', file);
}

tiles('png24:chart.png', i => [...colours[i], 255]);
tiles('png32:alpha.png', i => [...colours[i], [255, 255, 255, 255, 0, 64, 128, 192][i]]);
tiles('png32:cutout.png', i => [...colours[i], i === 4 ? 0 : 255]);
tiles('png24:mono.png', i => Array(3).fill((i % 3) ? 255 : 0).concat(255));
tiles('png24:gray.png', i => Array(3).fill(16 + 32*i).concat(255));
tiles('png24:' + temp('second.png'), i => [...colours[(i + 4) % 8], 255]);
write('chart.svg', '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="32">\n' +
  palette.map((c, i) => '  <rect x="' + (i % 4)*16 + '" y="' + (i >> 2)*16 +
    '" width="16" height="16" fill="#' + c + '"/>').join('\n') + '\n</svg>\n');

const svg = read('chart.svg', 'utf8');
write('cutout.svg', svg.replace('fill="#' + palette[4] + '"', 'fill="none"'));
write('alpha.svg', svg.replace(/fill="#(.*?)"/g, (attr, c) =>
  attr + ' fill-opacity="' + [1,1,1,1,0,64/255,128/255,192/255][palette.indexOf(c)] + '"'));
write('swap.svg', svg.replace(/fill="#(.*?)"\/>/g, (attr, c) =>
  'fill="#' + c + '"><animate attributeName="fill" calcMode="discrete" dur="1s" ' +
  'repeatCount="indefinite" values="#' + c + ';#' + palette[(palette.indexOf(c)+4)%8] + '"/></rect>'));

for (const ext of ['bmp','gif','mng','ico','tif','tga','sgi','ppm','pam','qoi','pcx','dds','psd']) {
  magick('chart.png', 'chart.' + ext);
}
for (const ext of ['jp2','jng','webp']) magick('chart.png', '-quality', '100', 'chart.' + ext);
for (const ext of ['ico','tif','tga','pam','qoi','webp','jp2']) magick('alpha.png', '-quality', '100', 'alpha.' + ext);
// Both charts hold scene-linear light. Keep EXR uncompressed for the numeric test.
magick('chart.png', '-colorspace', 'RGB', '-compress', 'None', 'chart.exr');
magick('chart.png', '-colorspace', 'RGB', 'chart.pfm');
// A stripped source can leave ImageMagick with zero chromaticities.
magick('chart.png', '-colorspace', 'RGB', '-red-primary', '.64,.33', '-green-primary', '.30,.60',
  '-blue-primary', '.15,.06', '-white-point', '.3127,.3290', 'chart.hdr');
magick('cutout.png', 'alpha.gif');
magick('mono.png', 'chart.xbm');
magick('mono.png', 'chart.pbm');
magick('gray.png', 'chart.pgm');
write('chart.xbm', read('chart.xbm', 'utf8').replace(/ +$/gm, ''));
magick('chart.png', 'bmp3:rgb.bmp');
magick('chart.png', '-type', 'Palette', '-compress', 'RLE', 'rle.bmp');
magick('chart.png', '-interlace', 'PNG', 'adam7.png');
magick('chart.png', 'png8:palette.png');
magick('chart.png', 'png48:rgb16.png');
magick('chart.png', '-depth', '16', 'rgb16.tif');
magick('chart.png', '-compress', 'LZW', 'lzw.tif');
magick('chart.png', '-compress', 'Zip', 'deflate.tif');
magick('chart.png', '-interlace', 'GIF', 'interlace.gif');
magick('chart.png', '-quality', '80', 'lossy.webp');
magick('chart.png', '-quality', '96', 'chart.heic');
magick('chart.png', '-colorspace', 'CMYK', '-quality', '100', 'cmyk.jpg');
jpg('chart.ppm', 'chart.jpg', '-baseline');
jpg('chart.ppm', 'progressive.jpg', '-progressive');
jpg('chart.ppm', 'arithmetic.jpg', '-arithmetic');
jpg('chart.ppm', 'lossless.jpg', '-lossless', '1');
jpg('chart.ppm', 'rgb.jpg', '-rgb');
jpg('chart.ppm', 'full.jpg', '-sample', '1x1');
jpg('chart.ppm', 'restart.jpg', '-restart', '1B');
jpg('chart.pgm', 'gray.jpg', '-grayscale');
magick('chart.png', '-rotate', '-90', temp('side.ppm'));
jpg(temp('side.ppm'), temp('side.jpg'));
const side = read(temp('side.jpg'));
const exif6 = Buffer.from('ffe100224578696600004d4d002a00000008000101120003000000010006000000000000', 'hex');
write('rotated.jpg', Buffer.concat([side.subarray(0,2), exif6, side.subarray(2)]));
run('JxrEncApp', '-i', 'rgb.bmp', '-c', '0', '-o', 'chart.jxr');
avif('-y', '420', '-q', '95', 'chart.png', 'chart.avif');
avif('-l', 'alpha.png', 'alpha.avif');
for (const depth of ['10', '12']) avif('-l', '-d', depth, 'chart.png', depth + 'bit.avif');
jxl('chart.png', 'chart.jxl');
jxl('alpha.png', 'alpha.jxl');
jxl('rgb16.png', 'rgb16.jxl');
run('cjxl', '--num_threads=2', '-d', '1', 'chart.png', 'lossy.jxl');

// Two rows swap places every half second. APNG needs an explicit loop count.
for (const ext of ['gif','webp','mng']) {
  magick('-delay', '50', 'chart.png', temp('second.png'), '-loop', '0', 'swap.' + ext);
}
run('ffmpeg', '-loglevel', 'error', '-y', '-i', 'swap.gif', '-plays', '0', '-f', 'apng', 'swap.png');
avif('-q', '92', '-k', '1', '--fps', '2', 'chart.png', temp('second.png'), 'swap.avif');
jxl('swap.png', 'swap.jxl');

// Display P3 primaries, sRGB transfer curve. Compare with independently
// converted, clipped sRGB values, never with a second decode of this ICC.
const icc = '../fixtures/p3.icc';
magick('chart.png', '-profile', icc, 'png24:profile.png');
for (const ext of ['jpg', 'webp', 'tif', 'heic']) {
  magick('profile.png', '-quality', '100', 'profile.' + ext);
}
avif('-l', 'profile.png', 'profile.avif');
jxl('profile.png', 'profile.jxl');
const linear = v => v <= .04045 ? v/12.92 : ((v+.055)/1.055)**2.4;
const srgb = v => byte(v <= .0031308 ? 12.92*v : 1.055*v**(1/2.4) - .055);
const expected = colours.map(rgb => {
  const [r,g,b] = rgb.map(v => linear(v/255));
  return [1.22494*r - .22494*g, -.042057*r + 1.042057*g, -.019638*r - .078636*g + 1.098274*b].map(srgb);
});
tiles('png24:srgb.png', i => [...expected[i], 255]);
console.log('sRGB targets', expected);

// Write the CUR type and hotspot explicitly. ImageMagick writes an ICO directory.
const cursor = read('chart.ico');
cursor.writeUInt16LE(2, 2);
cursor.writeUInt32LE(0, 10);
write('chart.cur', cursor);

// Replace the enumerated sRGB colr box inside jp2h with the embedded profile.
const u32 = n => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };
const bytes = (...parts) => Buffer.concat(parts.map(p => typeof p === 'string' ? Buffer.from(p) : p));
const jp2 = read('chart.jp2');
const parent = jp2.indexOf('jp2h') - 4;
const start = jp2.indexOf('colr') - 4;
const end = start + jp2.readUInt32BE(start);
const colr = bytes('colr', Buffer.from([2,0,0]), read(icc));
jp2.writeUInt32BE(jp2.readUInt32BE(parent) + 4 + colr.length - (end-start), parent);
write('profile.jp2', bytes(jp2.subarray(0,start), u32(colr.length+4), colr, jp2.subarray(end)));

// Both P3 reds clip to sRGB red. The shape guide shows the same channel
// values with sRGB primaries, so the diamond is visible on an SDR screen.
for (const name of ['diamond-clipped', 'diamond-guide', 'diamond']) {
  const shape = raster(192, 64, (x, y) => {
    const diamond = Math.abs(x-95.5) + Math.abs(y-31.5) <= 23;
    return [255, diamond && name !== 'diamond-clipped' ? 51 : 0, 0];
  });
  write(temp('shape.rgb'), Buffer.from(shape));
  const tag = name === 'diamond' ? ['-profile', icc] : ['-strip'];
  magick('-size', '192x64', '-depth', '8', 'rgb:' + temp('shape.rgb'), ...tag, 'png24:' + name + '.png');
}

// The left half is the sRGB rendition, limited to diffuse white. Encode
// both halves together so the browser applies one display transform.
// The sRGB guide scales the *whole pair* by the same peak in linear light.
const hdr = [25, 80, 203, 400, 650, 1000];
const steps = [...hdr.map(n => Math.min(n,203)), ...hdr];
const width = steps.length * 32;
const height = 64;
const size = width + 'x' + height;
const stride = width * 6;
const pq = n => {
  const x = (n/10000)**(2610/16384);
  return ((3424/4096 + 2413/128*x) / (1 + 2392/128*x))**(2523/32);
};
const hlg = n => {
  const x = (n/1000)**(1/1.2);
  return x <= 1/12 ? Math.sqrt(3*x) : .17883277*Math.log(12*x - .28466892) + .55991073;
};
const chunk = (id, body) => bytes(u32(body.length), id, body, u32(crc32(bytes(id,body))));
const strip = fn => raster(width, height, x => Array(3).fill(fn(steps[x >> 5])));
write(temp('ladder.rgb'), Buffer.from(strip(n => srgb(n/1000))));
magick('-size', size, '-depth', '8', 'rgb:' + temp('ladder.rgb'), '-strip', 'png24:ladder.png');
for (const [name, transfer, fn] of [['pq',16,pq], ['hlg',18,hlg]]) {
  const rgb = Buffer.alloc(stride * height);
  strip(fn).forEach((value,i) => rgb.writeUInt16BE(Math.round(value*65535), 2*i));
  const rows = [];
  for (let i=0; i<height; i++) rows.push(Buffer.of(0), rgb.subarray(i*stride, (i+1)*stride));
  const png = bytes(Buffer.from('89504e470d0a1a0a','hex'),
    chunk('IHDR', bytes(u32(width),u32(height),Buffer.of(16,2,0,0,0))),
    chunk('cICP', Buffer.of(9,transfer,0,1)),
    chunk('IDAT',deflateSync(Buffer.concat(rows))),chunk('IEND',Buffer.alloc(0)));
  write(name + '.png', png);
  avif('-l', '-d', '10', '--cicp', '9/' + transfer + '/0', name + '.png', name + '.avif');
  if (name === 'pq') {
    write(temp('pq.ppm'), bytes('P6\n' + width + ' ' + height + '\n65535\n', rgb));
    jxl('-x', 'color_space=RGB_D65_202_Rel_PeQ', '--intensity_target=1000', temp('pq.ppm'), 'pq.jxl');
  }
}

// ISO 21496-1 JPEG. The SDR base stops at diffuse white. A monochrome
// gain map restores just the right side's highlights as headroom grows.
const u16 = n => { const b = Buffer.alloc(2); b.writeUInt16BE(n); return b; };
const app2 = data => bytes(Buffer.of(255,226), u16(data.length+2), data);
const gainRange = Math.log2(1000/203);
function jpegStep(fn, metadata) {
  write(temp('strip.pgm'), bytes('P5\n' + width + ' ' + height + '\n255\n', Buffer.from(raster(width,height,x => [fn(steps[x>>5])]))));
  jpg(temp('strip.pgm'),temp('strip.jpg'));
  const original = read(temp('strip.jpg'));
  const iso = app2(bytes('urn:iso:std:iso:ts:21496:-1\0', u32(0), metadata));
  return bytes(original.subarray(0,2), iso, original.subarray(2));
}
const baseSample = n => srgb(n/203);
const gainSample = n => byte(Math.log2(n/203)/gainRange);
const base = jpegStep(baseSample, Buffer.alloc(0));
const ratios = [0,gainRange,0,gainRange,1,0,0].map(x => bytes(u32(Math.round(x*65536)), u32(65536)));
const parameters = bytes(Buffer.of(64), ...ratios);
const gain = jpegStep(gainSample, parameters);
const total = base.length + 90;
const mpf = app2(bytes('MPF\0MM',u16(42),u32(8),u16(3),
  u16(0xb000),u16(7),u32(4),'0100', u16(0xb001),u16(4),u32(1),u32(2),
  u16(0xb002),u16(7),u32(32),u32(50),u32(0),
  u32(0x030000),u32(total),u32(0),u32(0),u32(0),u32(gain.length),u32(total-10),u32(0)));
write('gain.jpg', bytes(base.subarray(0,2), mpf, base.subarray(2), gain));

// Use identical samples and ISO 21496-1 metadata across containers. Encoding
// a pair of finished images with an automatic gain estimator would introduce
// different offsets, chromaticities and headroom.
const metadata = bytes(u32(0),parameters);
const box = (type,...data) => {
  const payload = bytes(type,...data);
  return bytes(u32(4 + payload.length),payload);
};
const full = (type,...data) => box(type,u32(0),...data);
for (const [layer,fn,primaries,transfer] of [['base',baseSample,1,13],['map',gainSample,2,2]]) {
  const path = temp(layer);
  write(path + '.ppm',bytes('P6\n' + width + ' ' + height + '\n255\n',Buffer.from(strip(fn))));
  magick(path + '.ppm','-strip','png24:' + path + '.png');
  avif('-q','100','-y','420','--cicp',primaries + '/' + transfer + '/6',path + '.png',path + '.avif');
  run('heif-enc','-q','100','-p','lossless=1','--colour_primaries',String(primaries),
    '--transfer_characteristic',String(transfer),'--matrix_coefficients','6',path + '.png','-o',path + '.heic');
  jxl('--container=0',path + '.ppm',path + '.jxl');
}

// AVIF and HEIC both use a HEIF tone-map derived image. Copy only the
// codec properties and payload of each single-image encoder output.
function layerData(layer,ext,config) {
  const file = read(temp(layer + '.' + ext));
  function part(tag) {
    const start = file.indexOf(tag) - 4;
    if (start < 0 || file.indexOf(tag,start + 8) !== -1) throw Error('Expected one ' + tag);
    return file.subarray(start,start + file.readUInt32BE(start));
  }
  if (part('iinf').readUInt16BE(12) !== 1) throw Error('Expected a single coded image');
  return {config:part(config),pixels:part('mdat').subarray(8),colour:part('colr'),bits:part('pixi')};
}
for (const [ext,codec,config] of [['avif','av01','av1C'],['heic','hvc1','hvcC']]) {
  const sdr = layerData('base',ext,config);
  const map = layerData('map',ext,config);
  const type = box('ftyp',ext,u32(0),ext,'mif1','tmap');
  const tone = bytes(Buffer.of(0),metadata);
  const item = (id,kind,hidden) => box('infe',u32(0x02000000 + hidden),u16(id),u16(0),kind,Buffer.of(0));
  const location = (id,start,length) => bytes(u16(id),u16(0),u16(1),u32(start),u32(length));
  // Item 1 is the primary SDR image. Item 2 combines items 1 and 3 in
  // that order. Item 3 is the hidden gain image. Prefer 2 in the altr group.
  function meta(start) {
    return full('meta',
      full('hdlr',u32(0),'pict',Buffer.alloc(13)),
      full('pitm',u16(1)),
      full('iloc',u16(0x4400),u16(3),location(1,start,sdr.pixels.length),
        location(2,start + sdr.pixels.length,tone.length),
        location(3,start + sdr.pixels.length + tone.length,map.pixels.length)),
      full('iinf',u16(3),item(1,codec,0),item(2,'tmap',0),item(3,codec,1)),
      full('iref',box('dimg',u16(2),u16(2),u16(1),u16(3))),
      box('iprp',box('ipco',
        full('ispe',u32(width),u32(height)),sdr.bits,sdr.config,sdr.colour,
        full('pixi',Buffer.of(3,12,12,12)),box('colr','nclx',u16(9),u16(16),u16(0),Buffer.of(128)),
        map.bits,map.config,map.colour),
      full('ipma',u32(3),u16(1),Buffer.of(4,1,2,0x83,4),
        u16(2),Buffer.of(3,1,5,6),u16(3),Buffer.of(4,1,7,0x88,9))),
      box('grpl',full('altr',u32(4),u32(2),u32(2),u32(1))));
  }
  const header = meta(type.length + meta(0).length + 8);
  write('gain.' + ext,bytes(type,header,box('mdat',sdr.pixels,tone,map.pixels)));
}

// JPEG XL jhgm v0. The alternate colour encoding and ICC profile are
// omitted. Both layers are naked lossless codestreams.
write('gain.jxl',bytes(box('JXL ',Buffer.from('0d0a870a','hex')),box('ftyp','jxl ',u32(0),'jxl '),
  box('jhgm',Buffer.of(0),u16(metadata.length),metadata,Buffer.of(0),u32(0),read(temp('map.jxl'))),
  box('jxlc',read(temp('base.jxl')))));
