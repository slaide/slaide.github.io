// Check the stored representation independently of browser codec support.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {inflateSync} from 'node:zlib';

const file = name => readFileSync(new URL('../images/'+name,import.meta.url));
const levels = [25,80,203,203,203,203,25,80,203,400,650,1000];

function exr(name) {
  const b = file(name+'.exr');
  assert.equal(b.readUInt32LE(),20000630);
  let p = 8;
  function string() {
    const end = b.indexOf(0,p);
    assert.ok(end >= p);
    const v = b.toString('ascii',p,end);
    p = end+1;
    return v;
  }
  const attrs = {};
  for (let key=string(); key; key=string()) {
    string();
    const size = b.readUInt32LE(p);
    p += 4;
    attrs[key] = b.subarray(p,p+size);
    p += size;
  }
  const channels = {};
  for (let i=0; attrs.channels[i]; i+=18) {
    const id = String.fromCharCode(attrs.channels[i]);
    channels[id] = attrs.channels.readUInt32LE(i+2);
  }
  const offset = Number(b.readBigUInt64LE(p));
  const scanline = y => Number(b.readBigUInt64LE(p+8*y))+8;
  return {channels,compression:attrs.compression[0], scanline:y => b.subarray(scanline(y)), row:b.subarray(offset+8,offset+8+b.readUInt32LE(offset+4))};
}

test('EXR variants contain real compressed scanlines, full floats and opacity', () => {
  for (const [name,code] of [['rle',1],['zips',2],['zip',3]]) {
    const e = exr(name);
    assert.equal(e.compression,code);
    assert.ok(e.row.length < 64*6*(code === 3 ? 16 : 1));
  }
  assert.deepEqual(exr('float').channels,{B:2,G:2,R:2});
  assert.deepEqual(exr('alpha').channels,{A:1,B:1,G:1,R:1});
});

test('EXR opacity is applied exactly once to linear colour', () => {
  const image = exr('alpha');
  assert.equal(image.compression,0);
  const row = image.scanline(24);
  function half(i) {
    const bits = row.readUInt16LE(i*2);
    const exponent = bits >> 10;
    return exponent ? (1024+(bits&1023))*2**(exponent-25) : bits*2**-24;
  }
  for (const [i,red] of [252,217,98,56].entries()) {
    const x = 8+16*i, a = 64*i/255;
    const light = ((red/255+.055)/1.055)**2.4;
    assert.ok(Math.abs(half(x)-a) < .0003);
    assert.ok(Math.abs(half(3*64+x)-a*light) < .0003, 'red in lower tile '+(i+1));
  }
});

test('PFM variants exercise byte order, scale and a bottom-up gray raster', () => {
  const little = file('little.pfm'), scaled = file('scale.pfm'), gray = file('gray.pfm');
  assert.ok(little.toString('ascii',0,12).startsWith('PF\n64 32\n-1\n'));
  assert.ok(scaled.toString('ascii',0,11).startsWith('PF\n64 32\n2\n'));
  assert.ok(gray.toString('ascii',0,12).startsWith('Pf\n64 32\n-1\n'));
  assert.equal(gray.length,12+64*32*4);
  const linear = x => ((x/255+.055)/1.055)**2.4;
  assert.ok(Math.abs(gray.readFloatLE(12)-linear(144)) < 1e-6);
  assert.ok(Math.abs(little.readFloatLE(12)-linear(252)) < 1e-6);
  assert.equal(scaled.readFloatBE(11)*2,little.readFloatLE(12));
});

test('linear EXR and PFM store all twelve HDR targets including values above white', () => {
  const e = exr('linear'), pfm = file('linear.pfm');
  assert.equal(e.compression,0);
  assert.deepEqual(e.channels,{B:2,G:2,R:2});
  assert.equal(pfm.toString('ascii',0,13),'PF\n384 64\n-1\n');
  for (const [i,nits] of levels.entries()) {
    const x = 16+i*32;
    for (let c=0;c<3;c++) {
      for (const v of [e.row.readFloatLE(4*(c*384+x)),pfm.readFloatLE(13+4*(3*x+c))])
        assert.ok(Math.abs(v*203-nits) < .001,nits+' nit patch');
    }
  }
});

test('PSD samples carry the requested composite, ICC resource and ZIP prediction', () => {
  function psd(name) {
    const bytes = file(name+'.psd');
    assert.equal(bytes.toString('ascii',0,4),'8BPS');
    let p = 26;
    for (let i=0;i<3;i++) p += 4+bytes.readUInt32BE(p);
    return {depth:bytes.readUInt16BE(22), mode:bytes.readUInt16BE(24), channels:bytes.readUInt16BE(12),
      compression:bytes.readUInt16BE(p), data:bytes.subarray(p+2)};
  }
  const raw = psd('raw'), zip=psd('zip'), predicted=psd('predict');
  assert.equal(raw.compression,0);
  assert.equal(psd('rgb16').depth,16);
  assert.equal(psd('gray').mode,1);
  assert.equal(psd('cmyk').mode,4);
  assert.equal(psd('alpha').channels,4);
  assert.ok(file('profile.psd').includes(readFileSync(new URL('../fixtures/p3.icc',import.meta.url))));
  assert.equal(zip.compression,2);
  assert.equal(predicted.compression,3);
  assert.deepEqual(inflateSync(zip.data),raw.data);
  const rows = inflateSync(predicted.data);
  assert.notDeepEqual(rows,raw.data);
  for (let i=0;i<rows.length;i++) if (i%64) rows[i] += rows[i-1];
  assert.deepEqual(rows,raw.data);
});

test('PSD 16-bit samples expose swapped bytes in the sRGB preview', () => {
  const data = file('rgb16.psd');
  assert.equal(data.readUInt16BE(38),0);
  const first = data.readUInt16BE(40);
  assert.equal(Math.round(first/257),24);
  assert.notEqual(first&255,24);
});

test('PCX samples use distinct bit depths, plane counts and palettes', () => {
  for (const [name,rle,bits,planes] of [['raw',0,8,3],['indexed',1,8,1],['planar',1,1,4],['mono',1,1,1]]) {
    const pcx = file(name+'.pcx');
    assert.deepEqual([pcx[0],pcx[2],pcx[3],pcx[65]],[10,rle,bits,planes]);
    if (name==='indexed') assert.equal(pcx.at(-769),12);
  }
});

test('DDS variants carry the intended block formats, alpha, DX10 header and mip chain', () => {
  for (const [name,code] of [['cutout','DXT1'],['bc2','DXT3'],['bc3','DXT5'],['bc4','ATI1'],['bc5','ATI2'],['dx10','DX10']])
    assert.equal(file(name+'.dds').toString('ascii',84,88),code);
  assert.equal(file('dx10.dds').readUInt32LE(128),87);
  assert.equal(file('rgba.dds').readUInt32LE(88),32);
  assert.equal(file('alpha.dds').readUInt32LE(104),0xff000000);
  const mips = file('mips.dds');
  assert.equal(mips.readUInt32LE(28),7);
  assert.equal(mips.length,128+4*(2048+512+128+32+8+2+1));
  assert.deepEqual([...mips.subarray(128+8192,128+8196)],[255,0,255,255]);
});

test('QOI run sample crosses row boundaries with full 62-pixel runs', () => {
  const qoi = file('runs.qoi');
  assert.equal(qoi.toString('ascii',0,4),'qoif');
  assert.ok(qoi.includes(Buffer.from([0xfd,0xfd,0xfd])));
});

test('the HEIC image sequence declares its sequence type and two timed sync frames', () => {
  const b = file('swap.heics');
  assert.equal(b.toString('ascii',4,12),'ftyphevx');
  const compatible = b.toString('ascii',16,b.readUInt32BE());
  assert.match(compatible,/hevx/);
  assert.match(compatible,/msf1/);
  const stts = b.indexOf('stts');
  assert.ok(stts > 0);
  assert.equal(b.readUInt32BE(stts+12),2);
  assert.equal(b.readUInt32BE(stts+16),500);
  assert.equal(b.indexOf('stss'),-1);
});

test('the orientation set contains all EXIF values and both stored sizes', () => {
  for (let i=1;i<=8;i++) {
    const b = file('orientation-'+i+'.jpg');
    assert.equal(b.readUInt16BE(),0xffd8);
    assert.equal(b.toString('ascii',6,10),'Exif');
    assert.equal(b.readUInt16LE(22),274);
    assert.equal(b.readUInt16LE(30),i);
    const frame = b.indexOf(Buffer.from([255,192]));
    assert.ok(frame > 0);
    assert.equal(b.readUInt16BE(frame+5), i<5 ? 32 : 64);
    assert.equal(b.readUInt16BE(frame+7), i<5 ? 64 : 32);
  }
});

test('JP2 stores separate RGB and transformed wavelet variants losslessly', () => {
  for (const [name,levels,transform] of [['direct',0,0],['wavelet',5,1]]) {
    const b = file(name+'.jp2');
    assert.equal(b.toString('ascii',4,8),'jP  ');
    const cod = b.indexOf(Buffer.from([0xff,0x52]));
    assert.ok(cod > 0);
    assert.equal(b[cod+8],transform);
    assert.equal(b[cod+9],levels);
    assert.equal(b[cod+13],1);
    assert.equal(b.readUInt16BE(b.length-2),0xffd9);
  }
});

test('KTX 2 alpha chart has seven independently compressed mip levels', () => {
  const b = file('alpha.ktx2');
  assert.equal(b.readUInt32LE(12),43);
  assert.equal(b.readUInt32LE(40),7);
  assert.equal(b.readUInt32LE(44),3);
  let end = b.length;
  for (let i=0;i<7;i++) {
    const p = 80+24*i;
    const start = Number(b.readBigUInt64LE(p));
    assert.equal(Number(b.readBigUInt64LE(p+8)),end-start);
    const raw = inflateSync(b.subarray(start,end));
    assert.equal(raw.length,Number(b.readBigUInt64LE(p+16)));
    assert.equal(raw.length,4*(64>>i)*Math.max(1,32>>i));
    if (i===0) {
      for (let x=0;x<64;x++) {
        assert.equal(raw[4*x+3],255);
        assert.equal(raw[4*(64*31+x)+3],64*(x>>4));
      }
    }
    end = start;
  }
});

test('JPEG XR uses a spatial tile with interleaved alpha or a nonzero quantizer', () => {
  for (const name of ['alpha','profile','lossy']) {
    const b = file(name+'.jxr');
    assert.equal(b.readUInt32LE(0),0x01bc4949);
    const dir = b.readUInt32LE(4), tags = new Map();
    for (let i=0; i<b.readUInt16LE(dir); i++) {
      const entry = dir+2+12*i;
      tags.set(b.readUInt16LE(entry),b.readUInt32LE(entry+8));
    }
    const start = tags.get(0xbcc0), end = start+tags.get(0xbcc1);
    assert.ok(end <= b.length);
    assert.equal(b.toString('ascii',start,start+7),'WMPHOTO');
    assert.equal(b[start+9] & 0xc3,0);
    assert.equal(b[start+10] & 1,Number(name==='alpha'));
    assert.equal(b[start+11],0x71);
    assert.equal(b.readUInt16BE(start+12)+1,64);
    assert.equal(b.readUInt16BE(start+14)+1,32);
    assert.equal(b[start+16],0x60);
    assert.equal(b.readUInt16BE(start+18) >> 13,4);
    assert.equal(((b.readUInt16BE(start+18) >> 5) & 255) > 0,name==='lossy');
    assert.equal(tags.has(0x8773),name==='profile');
  }
});
