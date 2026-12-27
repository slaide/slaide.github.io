// The photo master is the sRGB crop documented in README.md.
// Render the illustration once so every raster encoder sees the same edges.
import {execFileSync as run} from 'node:child_process';
import {statSync} from 'node:fs';
import {fileURLToPath} from 'node:url';

process.chdir(fileURLToPath(new URL('../examples/',import.meta.url)));
run('rsvg-convert',['art.svg','-o','art.png']);
run('rsvg-convert',['art.svg','-w','160','-o','art-small.png']);
// Let the PNG writer keep the quantized alpha values in tRNS.
run('magick',['art.png','+dither','-colors','256','-depth','8','-strip','art-palette.png']);
run('magick',['photo.png','-resize','160x160','-quality','88','photo-small.jpg']);
for (const name of ['photo','art']) {
  const png = name+'.png';
  run('magick',[png,'-background','white','-alpha','remove','-alpha','off',
    '-sampling-factor','4:2:0','-quality','78',name+'.jpg']);
  run('cwebp',['-quiet','-q','75',png,'-o',name+'.webp']);
  run('avifenc',['-j','2','-q','52','--qalpha','100',png,name+'.avif']);
  run('cjxl',['--num_threads=2','-d','2',png,name+'.jxl']);
  const bytes = {png:statSync(png).size};
  if (name==='art') {
    bytes.svg = statSync('art.svg').size;
    bytes.palette = statSync('art-palette.png').size;
  }
  for (const ext of ['jpg','webp','avif','jxl']) bytes[ext] = statSync(name+'.'+ext).size;
  console.log(name,bytes);
}
