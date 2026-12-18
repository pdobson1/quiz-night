import { test } from 'node:test';
import assert from 'node:assert/strict';
import { autoMarkAnswer, judge, normalise, orderLength, orderScore, questionMax, roundScore } from '../src/scoring.ts';

test('normalise ignores case, accents, punctuation, articles and number words', () => {
  assert.equal(normalise('The Lion, the Witch & the Wardrobe'), 'lion witch and wardrobe');
  assert.equal(normalise('Beyoncé'), 'beyonce');
  assert.equal(normalise('Seven'), '7');
  assert.equal(normalise("  It's a  Wonderful Life! "), 'it s wonderful life');
});

const cases: [string, string[], 1 | 0 | '?'][] = [
  // exact after normalising
  ['norway', ['Norway'], 1],
  ['Polar Express', ['The Polar Express'], 1],
  ['Its a wonderful life', ["It's a Wonderful Life"], 1],
  ['Canadian', ['Canada', 'Canadian'], 1],
  ['Romeo & Juliet', ['Romeo and Juliet'], 1],
  ['7', ['Seven'], 1],
  ['TRex', ['T-Rex', 'Tyrannosaurus Rex'], 1],
  ['AC DC', ['AC/DC'], 1],
  // close: the host decides
  ['Rory McIlory', ['Rory McIlroy', 'McIlroy'], '?'],
  ['Slopagander', ['Slopaganda'], '?'],
  ['Jessie Buckly', ['Jessie Buckley', 'Buckley'], '?'],
  ['Bulgeria', ['Bulgaria'], '?'],
  ['Polar Expres', ['The Polar Express'], '?'],
  ['Muppets Christmas Carol', ['The Muppet Christmas Carol', 'A Muppet Christmas Carol'], '?'],
  ['Paris St Germain', ['Paris Saint-Germain', 'PSG', 'Paris'], '?'],
  ['Home Alone 2', ['Home Alone'], '?'],
  ['William 1st', ['William I', 'William the Conqueror', 'William 1'], '?'],
  ['Oxfrod', ['Oxford'], '?'], // swapped letters count as one typo
  ['Gruebr', ['Gruber'], '?'],
  // wrong
  ['Slop', ['Slopaganda'], 0],
  ['Anora', ['One Battle After Another'], 0],
  ['Holiday Inn', ['White Christmas'], 0],
  ['1964', ['1963'], 0],
  ['', ['Oxford'], 0],
];

test('judge: right, close and wrong answers from the Christmas quiz', () => {
  for (const [answer, accepted, want] of cases) {
    assert.equal(judge(answer, accepted), want, `${JSON.stringify(answer)} vs ${JSON.stringify(accepted)}`);
  }
});

test('judge: a stored year range accepts any year inside it', () => {
  assert.equal(judge('1801', ['1762–1812']), 1);
  assert.equal(judge('1762', ['1762-1812']), 1);
  assert.equal(judge('1812', ['1762-1812']), 1);
  assert.equal(judge('1700', ['1762-1812']), 0);
  assert.equal(judge('1790', ['1789–1799']), 1);
});

test('judge: no stored answer means it cannot be auto-marked', () => {
  assert.equal(judge('anything', []), null);
});

test('ordering questions score one point per item in the right place', () => {
  const key = '3, 7, 9, 5, 1, 8, 10, 2, 4, 6';
  assert.equal(orderLength(key), 10);
  assert.equal(orderLength('1963'), 0);
  assert.equal(orderLength('1762-1812'), 0);
  assert.equal(questionMax([key]), 10);
  assert.equal(questionMax(['Oxford']), 1);
  assert.equal(orderScore(key, key), 10);
  assert.equal(orderScore('3, 7, 5, 9, 1, 8, 10, 2, 4, 6', key), 8); // two swapped
  assert.equal(orderScore('1, 2, 3, 4, 5, 6, 7, 8, 9, 10', key), 0);
  assert.equal(orderScore('', key), 0);
});

test('a reshuffle of the right numbers is not flagged as close', () => {
  assert.equal(judge('1, 2, 3, 4, 5, 6, 7, 8, 9, 10', ['3, 7, 9, 5, 1, 8, 10, 2, 4, 6']), 0);
});

test('wipeout: any answer marked wrong scores the round zero; unmarked blanks are safe', () => {
  assert.equal(roundScore({ 0: 1, 1: 1, 2: 1, 3: 1 }, true), 4);
  assert.equal(roundScore({ 0: 1, 1: 1, 2: 1, 3: 1, 4: 0 }, true), 0);
  assert.equal(roundScore({ 0: 1, 1: 1, 2: 1, 3: 1, 4: 0 }, false), 4);
  assert.equal(roundScore({ 0: 1, 1: 0.5 }, false), 1.5);
  assert.equal(roundScore(undefined, true), 0);
});

test('autoMarkAnswer', () => {
  assert.deepEqual(autoMarkAnswer('Oxford', ['Oxford'], false), { mark: 1, flag: false });
  assert.deepEqual(autoMarkAnswer('Oxfrod', ['Oxford'], false), { flag: true });
  assert.deepEqual(autoMarkAnswer('', ['Oxford'], false), { mark: 0, flag: false });
  assert.deepEqual(autoMarkAnswer('', ['Oxford'], true), { flag: false }); // blank in wipeout: unmarked
  assert.deepEqual(autoMarkAnswer('Sydney', ['Melbourne'], true), { mark: 0, flag: false });
  assert.deepEqual(autoMarkAnswer('anything', [], false), { flag: false });
  assert.deepEqual(autoMarkAnswer('3, 7, 5, 9, 1, 8, 10, 2, 4, 6', ['3, 7, 9, 5, 1, 8, 10, 2, 4, 6'], false), { mark: 8, flag: false });
});
