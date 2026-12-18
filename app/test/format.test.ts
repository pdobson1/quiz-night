import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseQuestions } from '../src/format.ts';

const SAMPLE = `Title: Christmas quiz 2026

# Famous firsts
In which city did Roger Bannister run the first sub-four-minute mile? | Oxford
What is the first letter of the Hebrew alphabet? | Aleph | Alef

// a comment
# Wipeout [bonus] [wipeout]
Name any year of the French Revolution | 1789-1799

# Christmas film stills
[img: still1.jpg] Name the film | Home Alone
[img: still2.jpg] Name the film | Elf
Put the stills in release order, earliest first | 2, 1
`;

test('parses rounds, flags, answers and pictures', () => {
  const p = parseQuestions(SAMPLE);
  assert.deepEqual(p.errors, []);
  assert.equal(p.title, 'Christmas quiz 2026');
  assert.deepEqual(p.rounds.map((r) => [r.title, r.bonus, r.wipeout, r.questions.length]), [
    ['Famous firsts', false, false, 2],
    ['Wipeout', true, true, 1],
    ['Christmas film stills', false, false, 3],
  ]);
  assert.deepEqual(p.rounds[0].questions[1].accepted, ['Aleph', 'Alef']);
  assert.equal(p.rounds[2].questions[0].image, 'still1.jpg');
  assert.equal(p.rounds[2].questions[0].text, 'Name the film');
  assert.deepEqual(p.images, ['still1.jpg', 'still2.jpg']);
  assert.deepEqual(p.warnings, []);
});

test('warns about placeholders, missing answers, bad orderings and unknown options', () => {
  const p = parseQuestions(`# General knowledge [bonsu]
Art and literature: QUESTION STILL TO WRITE
Which Dutch artist painted Girl with a Pearl Earring?
Put these in order | 1, 2, 2, 4
# Empty`);
  const text = p.warnings.map((w) => `${w.line}: ${w.message}`).join('\n');
  assert.match(text, /^1: Unknown round option \[bonsu\]/m);
  assert.match(text, /^2: .*looks like a placeholder/m);
  assert.match(text, /^2: .*has no answer/m);
  assert.match(text, /^3: .*has no answer/m);
  assert.match(text, /^4: .*should use each number from 1 to 4 once/m);
  assert.match(text, /Round "Empty" has no questions/);
  assert.deepEqual(p.errors, []);
});

test('questions before any round heading go into "Round 1"', () => {
  const p = parseQuestions('What is 2 + 2? | 4');
  assert.equal(p.rounds[0].title, 'Round 1');
  assert.equal(p.warnings.length, 1);
});

test('errors stop a quiz being created', () => {
  assert.match(parseQuestions('').errors[0].message, /no questions/);
  assert.match(parseQuestions('# Round\n| just an answer').errors[0].message, /no question/);
  assert.match(parseQuestions('# Round\n[img: ../../etc/passwd] Hm | x').errors[0].message, /isn't a picture file name/);
});

test('handles Windows line endings and a byte-order mark', () => {
  const p = parseQuestions('\uFEFFTitle: Quiz\r\n# One\r\nQ? | A\r\n');
  assert.equal(p.title, 'Quiz');
  assert.deepEqual(p.rounds[0].questions[0], { text: 'Q?', accepted: ['A'] });
});
