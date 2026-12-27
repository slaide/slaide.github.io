import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

test('each export signature recognises its own format and rejects the other 28 charts', () => {
  const script = name => readFileSync(new URL('../'+name+'.js', import.meta.url),'utf8');
  const {formats,hasImageSignature} = runInNewContext(script('formats') + '\n' + script('signatures') +
    '\n({formats,hasImageSignature})');
  const files = formats.filter(f=>f.canvas !== false).map(({id,ext}) => ({
    id, bytes:readFileSync(new URL('../images/chart.'+ext, import.meta.url)).toString('latin1')
  }));
  assert.equal(files.length,29);
  for (const {id} of files) {
    for (const f of files) assert.equal(hasImageSignature(id,f.bytes),id === f.id,id+' reading '+f.id);
    assert.equal(hasImageSignature(id,''),false,id);
  }
});

test('Radiance exports check linear RGBE tiles separately from the canvas tone curve', () => {
  const script = name => readFileSync(new URL('../'+name+'.js', import.meta.url),'utf8');
  const {chart,readRadianceChart,radiancePreview} = runInNewContext(script('formats') + '\n' +
    script('signatures') + '\n({chart,readRadianceChart,radiancePreview})');
  const file = readFileSync(new URL('../images/chart.hdr', import.meta.url)).toString('latin1');
  const result = readRadianceChart(file,chart);
  assert.equal(result.state,'pass',result.note);
  assert.equal(readRadianceChart(file.slice(0,-2),chart).state,'fail');
  const altered = file.replaceAll('\x90\x12','\x90\xf0');
  assert.equal(readRadianceChart(altered,chart).state,'fail');
  assert.equal(readRadianceChart(file.replace('+X 64','+X 16'),chart).state,'fail');
  const mapped = [[11,38,71],[0,181,196],[142,222,213],[232,227,223],[231,166,41],[220,67,98],[113,62,189],[49,131,225]];
  const opaque = values => values.map(c=>[...c,255]);
  assert.equal(radiancePreview(opaque(chart),chart,4),'sRGB');
  assert.equal(radiancePreview(opaque(mapped),chart,4),'ACES fit');
  mapped[3] = [...chart[3]];
  assert.equal(radiancePreview(opaque(mapped),chart,4),null);
  const transparent = opaque(chart);
  transparent[7][3]=0;
  assert.equal(radiancePreview(transparent,chart,4),null);
});
