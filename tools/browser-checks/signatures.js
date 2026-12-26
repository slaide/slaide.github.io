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
    case 'dds': return starts('DDS \x7c\0\0\0');
    default: return false;
  }
}
