// The photo master is the sRGB crop documented in README.md.
// Render the illustration once so every raster encoder sees the same edges.
import {execFileSync as run} from 'node:child_process';
import {statSync} from 'node:fs';
import {fileURLToPath} from 'node:url';

process.chdir(fileURLToPath(new URL('../examples/',import.meta.url)));
run('rsvg-convert',['art.svg','-o','art.png']);
run('rsvg-convert',['art.svg','-w','160','-o','art-small.png']);
run('magick',['photo.png','-resize','160x160','-quality','88','photo-small.jpg']);
for (const name of ['photo','art']) {
  const png = name+'.png';
  run('magick',[png,'-background','white','-alpha','remove','-alpha','off',
    '-sampling-factor','4:2:0','-quality','78',name+'.jpg']);
  run('cwebp',['-quiet','-q','75',png,'-o',name+'.webp']);
  run('avifenc',['-j','2','-q','52','--qalpha','100',png,name+'.avif']);
  run('cjxl',['--num_threads=2','-d','2',png,name+'.jxl']);
  const types = ['png','jpg','webp','avif','jxl'];
  if (name==='art') types.push('svg');
  console.log(name,Object.fromEntries(types.map(ext=>[ext,statSync(name+'.'+ext).size])));
}
