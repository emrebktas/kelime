import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ieltsRound, writingBand, overallBand, parseSetTitle, mockSets, normalizeWriting, stageAfter } from '../web/js/mock-core.js';

test('ieltsRound', () => {
  assert.equal(ieltsRound(6.125), 6); assert.equal(ieltsRound(6.25), 6.5); assert.equal(ieltsRound(6.625), 6.5); assert.equal(ieltsRound(6.75), 7);
});
test('writingBand: Task 2 iki kat', () => {
  assert.equal(writingBand(6, 7), 6.5);   // 20/3 = 6.67
  assert.equal(writingBand(7, 7), 7);
  assert.equal(writingBand(5.5, 7), 6.5); // 19.5/3 = 6.5
  assert.equal(writingBand(null, 7), null);
});
test('overallBand', () => {
  assert.equal(overallBand([7, 6.5, 6.5]), 6.5); // 6.67
  assert.equal(overallBand([7, 7.5, 6]), 7);     // 6.83
  assert.equal(overallBand([7, null, 6]), null);
});
test('parseSetTitle', () => {
  assert.deepEqual(parseSetTitle('Cambridge 17 · Reading Test 2'), { book: 17, test: 2, kind: 'reading' });
  assert.equal(parseSetTitle('Benim testim'), null);
});
test('mockSets', () => {
  const s = mockSets([
    { id: 'a', title: 'Cambridge 17 · Listening Test 2' }, { id: 'b', title: 'Cambridge 17 · Reading Test 2' },
    { id: 'c', title: 'Cambridge 17 · Writing Test 2' }, { id: 'd', title: 'Cambridge 15 · Reading Test 1' },
  ]);
  assert.deepEqual(s.map((x) => [x.key, x.complete]), [['15-1', false], ['17-2', true]]);
  assert.deepEqual([s[1].listening, s[1].reading, s[1].writing, s[1].label], ['a', 'b', 'c', 'Cambridge 17 · Test 2']);
});
test('normalizeWriting', () => {
  const w = normalizeWriting({ title: 'Cambridge 17 · Writing Test 2', task1: { prompt: 'P1', image: 'data:image/jpeg;base64,AAAA' }, task2: { prompt: 'P2' } });
  assert.equal(w.kind, 'writing'); assert.equal(w.minutes, 60);
  assert.throws(() => normalizeWriting({ title: 'x', task1: { prompt: '' }, task2: { prompt: 'P2' } }), /Task 1/);
});
test('normalizeWriting: görsel eksik ya da yanlış biçim', () => {
  assert.throws(() => normalizeWriting({ title: 'x', task1: { prompt: 'P1' }, task2: { prompt: 'P2' } }), /görsel/);
  assert.throws(() => normalizeWriting({ title: 'x', task1: { prompt: 'P1', image: 'http://x/y.png' }, task2: { prompt: 'P2' } }), /görsel/);
  assert.throws(() => normalizeWriting('{bozuk'), /JSON/);
  const w = normalizeWriting(JSON.stringify({ title: 't', task1: { prompt: 'P1', image: 'data:image/png;base64,AA' }, task2: { prompt: 'P2' } }));
  assert.equal(w.task2.prompt, 'P2');
});
test('stageAfter', () => {
  assert.equal(stageAfter('listening'), 'reading'); assert.equal(stageAfter('reading'), 'writing'); assert.equal(stageAfter('writing'), 'scoring');
});
