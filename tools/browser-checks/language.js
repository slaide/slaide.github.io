// Small, original behaviour checks. Only syntax tests compile source text.
// Each expression is a fixed local string, never page or user input.
const languageSuites = {
  'Language syntax': [
    ['Optional chaining',0,'(() => { let i=0; null?.[i++]; return i; })()',
      'A null receiver skips the index expression.'],
    ['Nullish coalescing',0,'0 ?? 42','Zero survives the fallback.'],
    ['Logical assignment',3,'(() => { let n; n ??= 3; n ||= 4; return n; })()',
      'The second assignment keeps the first value.'],
    ['Private fields',7,'new (class { #n=7; read(){ return this.#n; } })().read()',
      'A method reads a private field on its instance.'],
    ['Object rest','b','(({a,...rest}) => Object.keys(rest).join())({a:1,b:2})',
      'Rest excludes the key that was already extracted.'],
    ['Strict mode early error',SyntaxError,'(function(a,a){ "use strict"; })',
      'Duplicate parameter names must fail during parsing.']
  ],
  'Objects and collections': [
    ['Object.hasOwn',false,() => Object.hasOwn(Object.create({x:1}),'x'),
      'An inherited property is absent from the object’s own keys.'],
    ['Object.groupBy',true,() => {
      const groups = Object.groupBy([1,3],() => '__proto__');
      return Object.getPrototypeOf(groups) === null && groups.__proto__.length === 2;
    },'A null prototype lets __proto__ act as a group name.'],
    ['Map.groupBy',2,() => {
      const key = {};
      return Map.groupBy(['a','b'],() => key).get(key).length;
    },'Group by object identity and retrieve both entries.'],
    ['Set intersection','2,3',() => [...new Set([2,3,7]).intersection(new Set([3,2,5]))].join(),
      'Equal-sized sets use the order of the receiver.'],
    ['Iterator helpers','4,6',() => Iterator.from([1,2,3,4]).drop(1).map(x => x*2).take(2).toArray().join(),
      'Drop one value, double the rest and take two.'],
    ['Proxy invariants',TypeError,() => {
      const target = Object.freeze({x:1});
      return new Proxy(target,{get:() => 2}).x;
    },'A get trap cannot change a frozen data property.']
  ],
  'Numbers and binary data': [
    ['BigInt division','-2','String(-7n / 3n)','Division rounds towards zero.'],
    ['Signed zero',-0,() => Math.trunc(-0.25),'Truncating a small negative value preserves its sign.'],
    ['NaN comparison',true,() => [NaN].includes(NaN),'Array membership recognises NaN.'],
    ['DataView byte order',0x3412,() => {
      const data = new DataView(new ArrayBuffer(2));
      data.setUint16(0,0x1234,true);
      return data.getUint16(0,false);
    },'Read a little-endian value in big-endian order.'],
    ['Resizable ArrayBuffer',4,() => {
      const buffer = new ArrayBuffer(2,{maxByteLength:4});
      const view = new Uint8Array(buffer);
      buffer.resize(4);
      return view.length;
    },'A length-tracking view grows with its buffer.'],
    ['Float16Array',1,() => new Float16Array([1 + 2 ** -11])[0],
      'A value halfway between two half floats rounds to even.']
  ],
  'Strings and regular expressions': [
    ['Unicode property escapes',true,() => new RegExp('\\p{Script=Greek}','u').test('π'),
      'Match a character by its Unicode script.'],
    ['Named capture groups','ab',() => new RegExp('(?<word>[a-z]+)').exec('01ab').groups.word,
      'Read a matched substring by name.'],
    ['Match indices','1,3',() => new RegExp('ab','d').exec('xab').indices[0].join(),
      'Return the start and exclusive end of the match.'],
    ['Unicode sets',true,() => {
      const pattern = new RegExp('[\\p{ASCII}&&\\p{Letter}]','v');
      return pattern.test('A') && !pattern.test('π') && !pattern.test('1');
    },'Intersect ASCII and Unicode letters with the v flag.'],
    ['RegExp.escape',true,() => {
      const pattern = new RegExp('^' + RegExp.escape('a.b') + '$');
      return pattern.test('a.b') && !pattern.test('axb');
    },'Escaping a dot makes it match a literal dot.'],
    ['Well-formed strings','�',() => '\ud800'.toWellFormed(),
      'Replace an unpaired surrogate with the replacement character.']
  ],
  'Arrays and promises': [
    ['Array.toSorted','1,2 / 2,1',() => {
      const a = [2,1];
      return a.toSorted().join() + ' / ' + a.join();
    },'Sort a copy and leave the input unchanged.'],
    ['Array.with','1,9',() => [1,2].with(-1,9).join(),'A negative index replaces the last element.'],
    ['Array.fromAsync','2,4',async () =>
      (await Array.fromAsync([Promise.resolve(1),2],x => x*2)).join(),
      'Await each element before applying a mapping function.'],
    ['Promise.any',7,() => Promise.any([{then(resolve,reject){ reject(0); }},Promise.resolve(7)]),
      'Skip a rejection and return the first fulfilment.'],
    ['Promise.allSettled','rejected,fulfilled',async () =>
      (await Promise.allSettled([{then(resolve,reject){ reject(0); }},1])).map(v => v.status).join(),
      'Keep both outcomes in input order.'],
    ['Promise.withResolvers',3,() => {
      const deferred = Promise.withResolvers();
      deferred.resolve(3);
      deferred.resolve(5);
      return deferred.promise;
    },'Resolving twice preserves the first value.']
  ],
  'Internationalisation': [
    ['Intl.PluralRules','one,other',() => {
      const rules = new Intl.PluralRules('en');
      return [rules.select(1),rules.select(2)].join();
    },'Distinguish singular and plural in English.'],
    ['Intl.Segmenter',1,() => [...new Intl.Segmenter('en').segment('e\u0301')].length,
      'A base letter and combining accent form one grapheme.'],
    ['Intl.Collator',true,() => new Intl.Collator('en',{numeric:true}).compare('2','10') < 0,
      'Compare decimal digits in numeric order.'],
    ['Intl.NumberFormat','007',() => new Intl.NumberFormat('en',{minimumIntegerDigits:3}).format(7),
      'Pad a number to three digits.']
  ]
};

const languageResults = {};

function describeValue(value) {
  if (Object.is(value,-0)) return '-0';
  if (typeof value === 'string') return JSON.stringify(value);
  return String(value);
}

async function languageCase([name,expected,test,description]) {
  const throws = expected === SyntaxError || expected === TypeError;
  const want = throws ? expected.name : describeValue(expected);
  let timer;
  try {
    const run = typeof test === 'string' ? new Function('"use strict"; return (' + test + ');') : test;
    const timeout = new Promise((_,reject) => {
      timer = setTimeout(() => reject(new Error('Timed out')),3000);
    });
    const value = await Promise.race([run(),timeout]);
    const ok = !throws && Object.is(value,expected);
    return {name,description,state:ok ? 'pass' : 'fail',
      note:ok ? 'Returned ' + want : 'Expected ' + want + ', got ' + describeValue(value)};
  } catch (error) {
    if (error.name === 'EvalError' || error.message === 'Timed out') {
      return {name,description,state:'unknown',note:error.name === 'EvalError' ? 'Compilation blocked' : 'Timed out'};
    }
    const ok = throws && error.name === expected.name;
    return {name,description,state:ok ? 'pass' : 'fail',
      note:ok ? 'Threw ' + want : 'Expected ' + want + ', got ' + error.name};
  } finally {
    clearTimeout(timer);
  }
}

async function runLanguageSuites() {
  let total = 0, passed = 0;
  const groups = Object.keys(languageSuites);
  const runs = groups.map(group => Promise.all(languageSuites[group].map(languageCase)));
  for (const [i,group] of groups.entries()) {
    const checks = await runs[i];
    languageResults[group] = checks;
    const count = checks.filter(c => c.state === 'pass').length;
    const failed = checks.some(c => c.state === 'fail');
    const box = element('details','language-group');
    const heading = element('summary');
    const state = count === checks.length ? 'pass' : failed ? 'fail' : 'unknown';
    heading.append(element('span','',group),element('span','count ' + state,count + ' / ' + checks.length));
    box.append(heading,checkList(checks));
    byId('suite-list').appendChild(box);
    total += checks.length;
    passed += count;
  }
  byId('js-summary').textContent = passed + ' of ' + total + ' passed across ' + groups.length + ' suites';
  const toggle = byId('toggle-suites');
  toggle.disabled = false;
  const boxes = Array.from(byId('suite-list').children);
  function updateToggle() {
    toggle.textContent = boxes.every(box => box.open) ? 'Collapse all' : 'Expand all';
  }
  for (const box of boxes) box.addEventListener('toggle',updateToggle);
  toggle.onclick = () => {
    const open = boxes.some(box => !box.open);
    for (const box of boxes) box.open = open;
    updateToggle();
  };
}
