// Input is the binary string from atob. This is a type check only. The
// export test also asks the browser to decode the result and read its pixels.
function hasImageSignature(id, bytes) {
  const starts = s => bytes.startsWith(s);
  const u8 = i => bytes.charCodeAt(i);
  const le16 = i => u8(i) + 256*u8(i+1);
  switch (id) {
    case 'png': return starts('\x89PNG\r\n\x1a\n');
    case 'jpeg': return starts('\xff\xd8\xff');
    case 'webp': return starts('RIFF') && bytes.slice(8,12) === 'WEBP';
    case 'avif': case 'heic': {
      if (bytes.slice(4,8) !== 'ftyp') return false;
      const end = ((u8(0)*256 + u8(1))*256 + u8(2))*256 + u8(3);
      if (end < 16 || end > bytes.length || end%4) return false;
      // The four bytes after the major brand are the minor version.
      const brands = id === 'avif' ? ['avif','avis'] : ['heic','heix','hevc','hevx'];
      for (let p=8;p<end;p+=4) if (p !== 12 && brands.includes(bytes.slice(p,p+4))) return true;
      return false;
    }
    case 'gif': return starts('GIF87a') || starts('GIF89a');
    case 'svg': return /^(?:\xef\xbb\xbf)?\s*(?:<\?xml[^>]*>\s*)?(?:<!DOCTYPE[^>]*>\s*)?<svg[\s>]/i.test(bytes);
    case 'jxl': return starts('\xff\x0a') || starts('\0\0\0\x0cJXL \r\n\x87\n');
    case 'jp2': return starts('\0\0\0\x0cjP  \r\n\x87\n') || starts('\xff\x4f\xff\x51');
    case 'jxr': return starts('II\xbc\x01') || starts('WMPHOTO\0');
    case 'bmp': return starts('BM');
    case 'ico': return starts('\0\0\x01\0') && le16(4)>0;
    case 'tiff': return ['II*\0','MM\0*','II+\0','MM\0+'].some(starts);
    case 'mng': return starts('\x8aMNG\r\n\x1a\n');
    case 'jng': return starts('\x8bJNG\r\n\x1a\n');
    case 'qoi': return starts('qoif');
    // TGA has no fixed prefix. Check the image type, geometry and depth.
    case 'tga': return bytes.length >= 18 && u8(1)<=1 && [1,2,3,9,10,11].includes(u8(2)) &&
      le16(12)>0 && le16(14)>0 && [8,15,16,24,32].includes(u8(16));
    case 'sgi': return starts('\x01\xda');
    case 'xbm': return /#define\s+\w+_width\s+\d+/.test(bytes) && /#define\s+\w+_height\s+\d+/.test(bytes);
    case 'ppm': return /^P[36]\s/.test(bytes);
    case 'pgm': return /^P[25]\s/.test(bytes);
    case 'pbm': return /^P[14]\s/.test(bytes);
    case 'pam': return /^P7\s/.test(bytes);
    case 'hdr': return starts('#?RADIANCE') || starts('#?RGBE');
    case 'exr': return starts('\x76\x2f\x31\x01');
    case 'pfm': return /^P[Ff]\s/.test(bytes);
    case 'psd': return starts('8BPS\0\x01');
    case 'pcx': return bytes.length >= 128 && u8(0)===10 && [0,2,3,4,5].includes(u8(1)) &&
      u8(2)<=1 && [1,2,4,8].includes(u8(3)) && u8(65)>0 && le16(66)>0;
    case 'ktx2': return starts('\xabKTX 20\xbb\r\n\x1a\n');
    case 'dds': return starts('DDS \x7c\0\0\0');
    default: return false;
  }
}

// The Radiance canvas preview can be tone mapped. Check the actual linear
// samples in an exported 64 × 32 chart before attributing an error to storage.
function linearChannel(code) {
  const x = code/255;
  return x<=.04045 ? x/12.92 : ((x+.055)/1.055)**2.4;
}

function readRadianceChart(bytes, expected) {
  const header = /^(?:#\?RADIANCE|#\?RGBE)\r?\n([\s\S]*?)\r?\n\r?\n-Y (\d+) \+X (\d+)\r?\n/.exec(bytes);
  if (!header || !header[1].includes('FORMAT=32-bit_rle_rgbe'))
    return {state:'unknown',note:'Unrecognised RGBE header or orientation.'};
  if (+header[2]!==32 || +header[3]!==64) return {state:'fail',note:'Expected a 64 × 32 RGBE chart.'};
  const invalid = {state:'fail',note:'Incomplete or invalid RGBE scanline.'};
  const row = new Uint8Array(64*4);
  let pos = header[0].length;
  const next = () => bytes.charCodeAt(pos++);
  let worst = 0;
  for (let y=0;y<32;y++) {
    if (bytes.slice(pos,pos+4)==='\x02\x02\x00\x40') {
      pos+=4;
      for (let c=0;c<4;c++) {
        for (let x=0;x<64;) {
          const code = next();
          const count = code>128 ? code-128 : code;
          if (!count || x+count>64) return invalid;
          const value = code>128 ? next() : null;
          for (let j=0;j<count;j++) row[4*(x++)+c] = value===null ? next() : value;
        }
      }
    } else {
      for (let i=0;i<row.length;i+=4) {
        if (bytes.slice(pos,pos+3)==='\x01\x01\x01')
          return {state:'unknown',note:'Legacy RGBE runs need visual review.'};
        for (let j=0;j<4;j++) row[i+j]=next();
      }
    }
    if (pos>bytes.length) return invalid;
    if (y%16!==8) continue;
    for (let x=8;x<64;x+=16) {
      const i = (y>>4)*4 + (x>>4);
      const offset = 4*x;
      const scale = 2**(row[offset+3]-136);
      for (let c=0;c<3;c++) {
        const error = Math.abs(row[offset+c]*scale-linearChannel(expected[i][c]));
        if (scale>1/128 || error>scale+1e-7)
          return {state:'fail',note:'Linear RGBE values differ on tile '+(i+1)+'.'};
        worst = Math.max(worst,error);
      }
    }
  }
  return {state:'pass',maxLinearError:worst,note:'All eight linear RGBE tiles match within one mantissa step.'};
}

// Identify one curve for the entire image. Keep the ordinary sRGB pixel
// verdict independent of a recognised tone-mapped preview.
function radiancePreview(actual, expected, tolerance) {
  function aces(code) {
    const x = linearChannel(code);
    const v = x*(2.51*x+.03)/(x*(2.43*x+.59)+.14);
    return Math.round(255*(v<=.0031308 ? 12.92*v : 1.055*v**(1/2.4)-.055));
  }
  const matches = convert => expected.every((rgb,i) => actual[i][3]===255 &&
    rgb.every((code,c) => Math.abs(actual[i][c]-convert(code))<=tolerance));
  return matches(v=>v) ? 'sRGB' : matches(aces) ? 'ACES fit' : null;
}
