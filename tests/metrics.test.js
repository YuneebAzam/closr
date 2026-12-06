// eval/metrics.js: pure statistics, checked against values worked out by hand.
const { suite } = require('./lib/t');
const { percentile, mean } = require('../eval/metrics.js');

const t = suite('metrics');

t.group('percentile (nearest rank)');
const ten = [15, 20, 35, 40, 50, 3, 7, 9, 11, 13];   // sorted: 3 7 9 11 13 15 20 35 40 50
t.eq('p50 of 10 values is the 5th', percentile(ten, 50), 13);
t.eq('p90 of 10 values is the 9th', percentile(ten, 90), 40);
t.eq('p95 of 10 values is the 10th (ceil 9.5)', percentile(ten, 95), 50);
t.eq('p100 is the maximum', percentile(ten, 100), 50);
t.eq('p0 is the minimum', percentile(ten, 0), 3);
t.eq('p10 of 10 values is the 1st', percentile(ten, 10), 3);
t.eq('p11 of 10 values is the 2nd', percentile(ten, 11), 7);
t.eq('Wikipedia example: p30 of [15,20,35,40,50] is 20', percentile([15, 20, 35, 40, 50], 30), 20);
t.eq('p40 of the same is 20', percentile([15, 20, 35, 40, 50], 40), 20);
t.eq('p50 of the same is 35', percentile([15, 20, 35, 40, 50], 50), 35);
t.eq('p100 of the same is 50', percentile([15, 20, 35, 40, 50], 100), 50);
t.eq('one value', percentile([42], 90), 42);
t.eq('input order does not matter', percentile([3, 1, 2], 50), 2);
t.eq('the input is not modified', (() => { const a = [3, 1, 2]; percentile(a, 50); return a; })(), [3, 1, 2]);
t.eq('the answer is always an observed value', [10, 33, 66, 90].every(p => ten.includes(percentile(ten, p))), true);
t.group('percentile: bad input');
t.eq('empty list', percentile([], 50), null);
t.eq('not a list', percentile(undefined, 50), null);
t.eq('nulls and NaN are ignored', percentile([null, 5, NaN, 10, undefined, 'x'], 50), 5);
t.eq('only nulls', percentile([null, null], 50), null);
t.eq('p above 100 is clamped', percentile([1, 2, 3], 150), 3);
t.eq('p below 0 is clamped', percentile([1, 2, 3], -5), 1);
t.eq('p is not a number', percentile([1, 2, 3], 'x'), null);

t.group('mean');
t.eq('mean of 1..4', mean([1, 2, 3, 4]), 2.5);
t.eq('nulls ignored', mean([2, null, 4]), 3);
t.eq('empty', mean([]), null);

module.exports = t.report('metrics');
