// Run independently to regenerate the extended chart set. Each writer
// builds a specific file layout for the eight tiles or the HDR strips.
import {execFileSync} from 'node:child_process';
import {writeFileSync as write, readFileSync as read} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {deflateSync} from 'node:zlib';
import {colours, opacity, steps, linear} from './patterns.mjs';

process.chdir(fileURLToPath(new URL('../images/', import.meta.url)));
const tile = (x,y) => (x >> 4) + (y >> 4)*4;
const grid = Array.from({length:64*32}, (_,i) => tile(i%64,i>>6));
const gray = i => 16+32*i;
const light = colours.map(rgb => rgb.map(c => linear(c/255)));
const highlights = Array.from({length:384*64}, (_,i) => Array(3).fill(steps[(i%384)>>5]/203));
function reference(name, pixels) {
  const rgba = grid.flatMap(i => [...pixels(i),255].slice(0,4));
  execFileSync('magick',['-size','64x32','-depth','8','rgba:-','-strip','png32:'+name+'.png'],
    {input:Buffer.from(rgba)});
}

// Feed straight planar linear G,B,R[,A]. FFmpeg associates RGB with alpha when writing EXR.
function exr(name, samples, compression, precision, size='64x32') {
  const order = samples[0].length === 4 ? [1,2,0,3] : [1,2,0];
  const input = Buffer.alloc(samples.length*order.length*4);
  order.forEach((c,plane) => samples.forEach((v,i) =>
    input.writeFloatLE(v[c],4*(samples.length*plane+i))));
  execFileSync('ffmpeg',['-v','error','-y','-f','rawvideo','-s',size,'-pix_fmt',
    order.length === 4 ? 'gbrapf32le' : 'gbrpf32le','-i','pipe:0','-frames:v','1',
    '-threads','1','-c:v','exr','-compression',compression,'-format',precision,name+'.exr'],{input});
}
exr('float',grid.map(i => light[i]),'none','float');
for (const [name,mode] of [['rle','rle'],['zips','zip1'],['zip','zip16']])
  exr(name,grid.map(i => light[i]),mode,'half');
exr('alpha',grid.map(i => [...light[i],opacity[i]/255]),'none','half');
exr('linear',highlights,'none','float','384x64');

// Negative scales signal little endian. Store samples bottom row first.
function pfm(name, samples, scale, w=64, h=32) {
  const channels = samples[0].length;
  const buf = Buffer.alloc(w*h*channels*4);
  samples.forEach((v,i) => {
    const pos = (h-1-Math.floor(i/w))*w + i%w;
    v.forEach((c,k) => {
      const offset = (pos*channels+k)*4;
      if (scale < 0) buf.writeFloatLE(c/-scale,offset);
      else buf.writeFloatBE(c/scale,offset);
    });
  });
  const header = (channels === 1 ? 'Pf' : 'PF')+'\n'+w+' '+h+'\n'+scale+'\n';
  write(name+'.pfm',Buffer.concat([Buffer.from(header),buf]));
}
pfm('little',grid.map(i=>light[i]),-1);
pfm('gray',grid.map(i=>[linear(gray(i)/255)]),-1);
pfm('scale',grid.map(i=>light[i]),2);
pfm('linear',highlights,-1,384,64);

// Version 1 PSD, no layers. Compression 3 predicts horizontal differences
// independently on each row of each channel before the single zlib stream.
function psd(name, values, {mode=3, depth=8, compression=0, profile}={}) {
  const channels = values(0).length;
  const header = Buffer.alloc(34);
  header.write('8BPS');
  header.writeUInt16BE(1,4);
  header.writeUInt16BE(channels,12);
  header.writeUInt32BE(32,14);
  header.writeUInt32BE(64,18);
  header.writeUInt16BE(depth,22);
  header.writeUInt16BE(mode,24);
  const resources = Buffer.alloc(profile ? 12+profile.length+(profile.length%2) : 0);
  header.writeUInt32BE(resources.length,30);
  if (profile) {
    resources.write('8BIM');
    resources.writeUInt16BE(1039,4);
    resources.writeUInt32BE(profile.length,8);
    profile.copy(resources,12);
  }
  const merged = Buffer.alloc(6);
  merged.writeUInt16BE(compression,4);
  const planes = Buffer.alloc(channels*grid.length*depth/8);
  for (let c=0;c<channels;c++) grid.forEach((t,i)=>{
    const x = c*grid.length+i, v = values(t)[c];
    // Keep the 8-bit preview while making a byte-order mistake visible.
    if (depth === 16) planes.writeUInt16BE(v*257 + (v<128 ? 73 : -73),x*2);
    else planes[x] = v;
  });
  if (compression === 3) for (let i=planes.length-1;i>0;i--) if (i%64) planes[i] -= planes[i-1];
  write(name+'.psd',Buffer.concat([header,resources,merged,compression ? deflateSync(planes) : planes]));
}
const rgb = i => colours[i];
psd('raw',rgb);
psd('rgb16',rgb,{depth:16});
psd('gray',i=>[gray(i)],{mode:1});
// PSD stores inverted inks. The final plane is the unattenuated black channel.
psd('cmyk',i=>{
  const k = Math.max(...colours[i]);
  return [...colours[i].map(v=>Math.round(255*v/k)),k];
},{mode:4});
psd('alpha',i=>[...colours[i],opacity[i]]);
psd('profile',rgb,{profile:read('../fixtures/p3.icc')});
psd('zip',rgb,{compression:2});
psd('predict',rgb,{compression:3});

// PCX packs the most significant pixel first, but the first plane holds
// the least significant bit of the palette index. Use all four planes.
function pcx(name, bits, planes, runs) {
  const b = Buffer.alloc(128);
  b.set([10,5,Number(runs),bits]);
  b.writeUInt16LE(63,8);
  b.writeUInt16LE(31,10);
  b[65] = planes;
  b.writeUInt16LE(8*bits,66);
  b.writeUInt16LE(1,68);
  const indices = [1,2,4,8,7,10,13,15];
  if (name==='mono') b.set([255,255,255],19);
  if (name==='planar') colours.forEach((v,i)=>b.set(v,16+3*indices[i]));
  const data = [];
  for (let y=0;y<32;y++) for (let c=0;c<planes;c++) {
    const row = Buffer.alloc(bits*8);
    for (let x=0;x<64;x++) {
      const t = tile(x,y);
      if (bits===8) row[x] = planes===3 ? colours[t][c] : t;
      else {
        const bit = planes===1 ? Number(t%3 !== 0) : (indices[t]>>c)&1;
        row[x>>3] |= bit << (7-x%8);
      }
    }
    for (let p=0;p<row.length;) {
      let count=1;
      if (runs) {
        while (count<63 && row[p+count]===row[p]) count++;
        if (count>1 || row[p]>=192) data.push(192+count);
      }
      data.push(row[p]);
      p+=count;
    }
  }
  if (name==='indexed') {
    const palette = Buffer.alloc(768);
    palette.set(colours.flat());
    data.push(12,...palette);
  }
  write(name+'.pcx',Buffer.concat([b,Buffer.from(data)]));
}
pcx('raw',8,3,false);
pcx('indexed',8,1,true);
pcx('mono',1,1,true);
pcx('planar',1,4,true);

// Solid 4x4 blocks make selector and channel expectations deterministic.
// BC1 cutouts use selector 3 with ordered endpoints. BC2 stores two alpha
// nibbles per byte. BC3, BC4 and BC5 select their first scalar endpoint.
const alpha4 = i => 17*Math.round(opacity[i]/17);
reference('alpha4', i=>[...colours[i],alpha4(i)]);
reference('red', i=>[colours[i][0],0,0]);
reference('rg', i=>[...colours[i].slice(0,2),0]);
function blocks(code) {
  const size = code==='DXT1' || code==='ATI1' ? 8 : 16;
  const data = Buffer.alloc(16*8*size);
  for (let i=0;i<128;i++) {
    const t = tile((i%16)*4,(i>>4)*4);
    const [r,g,b] = colours[t];
    const p = i*size;
    if (code==='ATI1' || code==='ATI2') {
      data[p] = r;
      if (code==='ATI2') data[p+8] = g;
    } else if (code==='DXT1' && t===4) {
      data.fill(255,p+4,p+8);
    } else {
      if (code==='DXT3') data.fill(alpha4(t),p,p+8);
      if (code==='DXT5') data[p] = opacity[t];
      const color = (Math.round(r*31/255)<<11) | (Math.round(g*63/255)<<5) | Math.round(b*31/255);
      data.writeUInt16LE(color,p+size-8);
    }
  }
  return data;
}

function dds(name, code='') {
  const dx10 = code==='DX10', compressed = code && !dx10, mips = name==='mips';
  const header = Buffer.alloc(dx10 ? 148 : 128);
  header.write('DDS ');
  header.writeUInt32LE(124,4);
  header.writeUInt32LE(0x1007 | (compressed ? 0x80000 : 8) | (mips ? 0x20000 : 0),8);
  header.writeUInt32LE(32,12);
  header.writeUInt32LE(64,16);
  header.writeUInt32LE(mips ? 7 : 1,28);
  header.writeUInt32LE(32,76);
  header.writeUInt32LE(code ? 4 : 65,80);
  header.writeUInt32LE(mips ? 0x401008 : 0x1000,108);
  if (code) header.write(code,84);
  else {
    header.writeUInt32LE(32,88);
    for (let c=0;c<4;c++) header.writeUInt32LE(255*256**c,92+4*c);
  }
  if (dx10) {
    header.writeUInt32LE(87,128); // B8G8R8A8_UNORM
    header.writeUInt32LE(3,132);  // TEXTURE2D
    header.writeUInt32LE(1,140);
  }
  const pixels = compressed ? blocks(code) : Buffer.from(grid.flatMap(i=>{
    const [r,g,b] = colours[i];
    return dx10 ? [b,g,r,255] : [r,g,b,name==='alpha' ? opacity[i] : 255];
  }));
  header.writeUInt32LE(compressed ? pixels.length : 64*4,20);
  // A conspicuously different lower level exposes a wrong default selection.
  const tail = mips ? Buffer.alloc(4*(512+128+32+8+2+1),Buffer.of(255,0,255,255)) : Buffer.alloc(0);
  write(name+'.dds',Buffer.concat([header,pixels,tail]));
}
for (const name of ['rgba','alpha','mips']) dds(name);
for (const [name,code] of [['cutout','DXT1'],['bc2','DXT3'],['bc3','DXT5'],['bc4','ATI1'],['bc5','ATI2'],['dx10','DX10']])
  dds(name,code);

// QOI runs are allowed to continue onto the next scanline.
reference('bands',i=>colours[i<4 ? 1 : 4]);
const bands = [];
for (const i of [1,4]) {
  bands.push(0xfe,...colours[i]);
  for (let n=64*16-1;n>0;n-=62) bands.push(0xc0 + Math.min(n,62)-1);
}
write('runs.qoi',Buffer.concat([Buffer.from('qoif'),Buffer.of(0,0,0,64,0,0,0,32,3,0),
  Buffer.from(bands),Buffer.of(0,0,0,0,0,0,0,1)]));
