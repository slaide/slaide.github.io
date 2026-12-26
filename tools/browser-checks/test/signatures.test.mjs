import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

test('each export signature recognises its own format and rejects the other 28 charts', () => {
  const script = name => readFileSync(new URL('../'+name+'.js', import.meta.url),'utf8');
  const {formats,hasImageSignature} = runInNewContext(script('formats') + '\n' + script('signatures') +
    '\n({formats,hasImageSignature})');
  const files = formats.filter(f=>f.id !== 'cur').map(({id,ext}) => ({
    id, bytes:readFileSync(new URL('../images/chart.'+ext, import.meta.url)).toString('latin1')
  }));
  assert.equal(files.length,29);
  for (const {id} of files) {
    for (const f of files) assert.equal(hasImageSignature(id,f.bytes),id === f.id,id+' reading '+f.id);
    assert.equal(hasImageSignature(id,''),false,id);
  }
});
