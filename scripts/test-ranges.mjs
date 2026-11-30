// Page-range helpers (packages/pdf-editor/src/ranges.ts) in Node:  node scripts/test-ranges.mjs
const { parsePageRanges: p, formatPageRanges: f } = await import('../packages/pdf-editor/src/ranges.ts');

let pass = 0, fail = 0;
const eq = (a, b, msg) => { if (JSON.stringify(a) === JSON.stringify(b)) pass++; else { fail++; console.log('FAIL', msg, JSON.stringify(a), '!=', JSON.stringify(b)); } };

eq(p('1-3, 7, 10-', 12), [1, 2, 3, 7, 10, 11, 12], 'mixed');
eq(p('-4', 9), [1, 2, 3, 4], 'open start');
eq(p('all', 5), [1, 2, 3, 4, 5], 'all');
eq(p(' ALL ', 3), [1, 2, 3], 'all, case and spaces');
eq(p('9,2-3,3,1', 9), [1, 2, 3, 9], 'any order, unique');
eq(p('2 - 4 ,  6', 6), [2, 3, 4, 6], 'spaces around dash');
eq(p('2–4', 6), [2, 3, 4], 'en dash');
eq(p('5', 5), [5], 'single, last page');
eq(p('', 5), null, 'empty');
eq(p('  ', 5), null, 'blank');
eq(p('0', 5), null, 'zero');
eq(p('6', 5), null, 'past the end');
eq(p('1-6', 5), null, 'range past the end');
eq(p('6-', 5), null, 'open range starting past the end');
eq(p('4-2', 5), null, 'backwards');
eq(p('1,,2', 5), null, 'empty item');
eq(p('1,', 5), null, 'trailing comma');
eq(p('-', 5), null, 'lone dash');
eq(p('a', 5), null, 'letters');
eq(p('1 3', 5), null, 'two numbers without a separator');
eq(p('1.5', 5), null, 'decimal');
eq(p('-0', 5), null, 'minus zero');
eq(p('1', 0), null, 'no pages');

eq(f([2, 3, 4, 5, 9]), '2-5,9', 'format run + single');
eq(f([9, 2, 3, 3]), '2-3,9', 'format unsorted, duplicates');
eq(f([1]), '1', 'format one');
eq(f([1, 3, 5]), '1,3,5', 'format singles');
eq(f([]), '', 'format empty');
eq(f(p('all', 4)), '1-4', 'format all');

console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
