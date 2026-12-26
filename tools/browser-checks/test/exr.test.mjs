// The chart is an uncompressed, single-part scanline EXR with half-float B,G,R.
// Verify scene light directly, even on browsers that cannot open EXR files.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

function half(bits) {
  const exponent = (bits >>> 10) & 31;
  assert.ok(bits < 0x7c00, 'expected finite nonnegative chart samples');
  return exponent ? (1 + (bits & 1023) / 1024) * 2 ** (exponent - 15) : bits * 2 ** -24;
}

test('the EXR stores linear half floats for all eight sRGB patches', () => {
  const file = readFileSync(new URL('../images/chart.exr', import.meta.url));
  assert.equal(file.readUInt32LE(0), 20000630);
  assert.equal(file.readUInt32LE(4), 2);
  let p = 8;
  function name() {
    const end = file.indexOf(0, p);
    assert.ok(end >= p);
    const s = file.toString('ascii', p, end);
    p = end + 1;
    return s;
  }
  const header = new Map();
  for (let key = name(); key; key = name()) {
    name();
    const length = file.readUInt32LE(p);
    p += 4;
    header.set(key, file.subarray(p, p + length));
    p += length;
  }
  assert.equal(header.get('compression')[0], 0);
  const channels = header.get('channels');
  const chart = ['183047','0099ac','76deca','ffede0','fc8a32','d94458','6241a3','386ee6'];
  for (let c = 0; c < 3; c++) {
    assert.equal(channels[18 * c], 'BGR'.charCodeAt(c));
    assert.equal(channels.readUInt32LE(18 * c + 2), 1);
    for (let i = 0; i < chart.length; i++) {
      const y = 8 + 16 * (i >> 2), x = 8 + 16 * (i % 4);
      const row = Number(file.readBigUInt64LE(p + 8 * y));
      assert.equal(file.readInt32LE(row), y);
      const actual = half(file.readUInt16LE(row + 8 + 2 * (64 * c + x)));
      const v = Buffer.from(chart[i], 'hex')[2 - c] / 255;
      const expected = v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4;
      assert.ok(Math.abs(actual - expected) < .00025, 'tile '+i+' '+ 'BGR'[c]+' expected '+expected+', got '+actual);
    }
  }
});
