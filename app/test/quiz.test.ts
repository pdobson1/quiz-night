import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseQuestions } from '../src/format.ts';
import { ActionError, addTeam, hostAct, hostView, newQuiz, publicView, teamAct, type Quiz } from '../src/quiz.ts';

const img = (id: string) => `/img/${id}`;

function quiz(src: string): Quiz {
  const p = parseQuestions(src);
  assert.deepEqual(p.errors, []);
  return newQuiz({ id: 'q1', code: 'ABCD', title: p.title, hostKeyHash: 'x', rounds: p.rounds, now: 0 });
}

const SRC = `# Sport
Who won the 2026 Masters? | Rory McIlroy | McIlroy
Which nation topped the 2026 Winter Olympics medal table? | Norway
# Wipeout [bonus] [wipeout]
Eurostar goes under which body of water? | English Channel | Channel
In which city was Foster's first brewed? | Melbourne
Name any year of the French Revolution | 1789-1799
# Films
[img: s1.jpg] Name the film | Home Alone
[img: s2.jpg] Name the film | Elf
[img: s3.jpg] Name the film | Die Hard
Put the stills in release order | 3, 1, 2`;

function answerAll(q: Quiz, team: string, round: string, answers: string[]) {
  answers.forEach((value, i) => teamAct(q, team, { type: 'answer', round, q: i, value }));
}

test('a full round: send, answer, close, auto-mark, decide flags, reveal', () => {
  const q = quiz(SRC);
  addTeam(q, 'AAAAAA', 'Quizzly Bears', 0);
  addTeam(q, 'BBBBBB', 'Agatha Quiztie', 0);
  hostAct(q, { type: 'send', round: 'r1' });
  answerAll(q, 'AAAAAA', 'r1', ['Rory McIlory', 'Norway']);
  answerAll(q, 'BBBBBB', 'r1', ['Scottie Scheffler', 'norway']);
  const note = hostAct(q, { type: 'close', round: 'r1' });
  assert.match(note!, /Auto-marked 3; 1 to check/);
  assert.deepEqual(q.marks.AAAAAA.r1, { 1: 1 });
  assert.deepEqual(q.flags.AAAAAA.r1, { 0: true });
  hostAct(q, { type: 'mark', team: 'AAAAAA', round: 'r1', q: 0, value: 1 });
  assert.deepEqual(q.flags.AAAAAA.r1, {});
  hostAct(q, { type: 'autoMark', round: 'r1' }); // manual marks survive auto-marking again
  assert.equal((q.marks.AAAAAA.r1 as Record<number, number>)[0], 1);
  hostAct(q, { type: 'revealScores', round: 'r1' });
  const lb = hostView(q, img).leaderboard;
  assert.deepEqual(lb.rows.map((r) => [r.rank, r.name, r.total]), [[1, 'Quizzly Bears', 2], [2, 'Agatha Quiztie', 1]]);
});

test('sending the next round closes and auto-marks the open one', () => {
  const q = quiz(SRC);
  addTeam(q, 'AAAAAA', 'A', 0);
  hostAct(q, { type: 'send', round: 'r1' });
  answerAll(q, 'AAAAAA', 'r1', ['McIlroy', 'Sweden']);
  const note = hostAct(q, { type: 'send', round: 'r3' });
  assert.match(note!, /"Sport" closed and auto-marked: 2 marked/);
  assert.equal(q.state.r1.status, 'closed');
  assert.deepEqual(q.marks.AAAAAA.r1, { 0: 1, 1: 0 });
});

test('wipeout: blanks stay unmarked, one wrong answer zeroes the round', () => {
  const q = quiz(SRC);
  addTeam(q, 'AAAAAA', 'Careful', 0);
  addTeam(q, 'BBBBBB', 'Reckless', 0);
  hostAct(q, { type: 'send', round: 'r2' });
  answerAll(q, 'AAAAAA', 'r2', ['English Channel', '', '1790']);
  answerAll(q, 'BBBBBB', 'r2', ['English Channel', 'Sydney', '1790']);
  hostAct(q, { type: 'close', round: 'r2' });
  hostAct(q, { type: 'markBlanksWrong', round: 'r2' });
  assert.deepEqual(q.marks.AAAAAA.r2, { 0: 1, 2: 1 });
  hostAct(q, { type: 'revealScores', round: 'r2' });
  const v = hostView(q, img);
  assert.deepEqual(v.leaderboard.rows.map((r) => [r.name, r.total]), [['Careful', 2], ['Reckless', 0]]);
  assert.equal(v.teams.find((t) => t.name === 'Reckless')!.wipedOut.r2, true);
});

test('ordering question: points per placing, with a points stepper for the host', () => {
  const q = quiz(SRC);
  addTeam(q, 'AAAAAA', 'A', 0);
  hostAct(q, { type: 'send', round: 'r3' });
  answerAll(q, 'AAAAAA', 'r3', ['Home Alone', 'Elf', 'Die Hard', '3, 2, 1']);
  hostAct(q, { type: 'close', round: 'r3' });
  assert.equal(q.marks.AAAAAA.r3[3], 1); // only "3" is in the right place
  hostAct(q, { type: 'mark', team: 'AAAAAA', round: 'r3', q: 3, value: 2 });
  assert.throws(() => hostAct(q, { type: 'mark', team: 'AAAAAA', round: 'r3', q: 3, value: 4 }), ActionError);
  assert.throws(() => hostAct(q, { type: 'mark', team: 'AAAAAA', round: 'r3', q: 0, value: 2 }), ActionError);
  hostAct(q, { type: 'revealScores', round: 'r3' });
  const mine = publicView(q, img, 'AAAAAA').rounds[0];
  assert.equal(mine.max, 6);
  assert.equal(mine.score, 5);
});

test('one question at a time: teams only see and answer released questions', () => {
  const q = quiz(SRC);
  addTeam(q, 'AAAAAA', 'A', 0);
  hostAct(q, { type: 'send', round: 'r2', oneAtATime: true });
  assert.equal(publicView(q, img, 'AAAAAA').rounds[0].questions.length, 1);
  assert.throws(() => teamAct(q, 'AAAAAA', { type: 'answer', round: 'r2', q: 1, value: 'x' }), /Bad question/);
  assert.throws(() => teamAct(q, 'AAAAAA', { type: 'handIn', round: 'r2' }), /last question/);
  hostAct(q, { type: 'next', round: 'r2' });
  hostAct(q, { type: 'next', round: 'r2' });
  assert.equal(publicView(q, img, 'AAAAAA').rounds[0].questions.length, 3);
  teamAct(q, 'AAAAAA', { type: 'handIn', round: 'r2' });
  assert.throws(() => teamAct(q, 'AAAAAA', { type: 'answer', round: 'r2', q: 0, value: 'x' }), /handed in/);
  teamAct(q, 'AAAAAA', { type: 'unHandIn', round: 'r2' });
  teamAct(q, 'AAAAAA', { type: 'answer', round: 'r2', q: 0, value: 'x' });
});

test('teams and the projector never see answers early, other teams’ answers or team codes', () => {
  const q = quiz(SRC);
  addTeam(q, 'AAAAAA', 'Alpha', 0);
  addTeam(q, 'BBBBBB', 'Bravo', 0);
  hostAct(q, { type: 'send', round: 'r1' });
  answerAll(q, 'AAAAAA', 'r1', ['secret-alpha-answer', 'x']);
  const leaks = (v: unknown) => {
    const s = JSON.stringify(v);
    return ['Rory McIlroy', 'Norway', 'secret-alpha-answer', 'AAAAAA', 'Home Alone', 'Wipeout', 'hostKeyHash'].filter((x) => s.includes(x));
  };
  const bravo = publicView(q, img, 'BBBBBB');
  assert.deepEqual(leaks(bravo), []);
  assert.equal(bravo.me?.id, 'BBBBBB'); // a team does see its own rejoin code
  assert.deepEqual(leaks(publicView(q, img)), []);
  assert.ok(!JSON.stringify(publicView(q, img)).includes('BBBBBB'));
  hostAct(q, { type: 'close', round: 'r1' });
  hostAct(q, { type: 'showAnswer', round: 'r1' });
  const v = publicView(q, img, 'BBBBBB');
  assert.equal(v.rounds[0].questions[0].answer, 'Rory McIlroy');
  assert.equal(v.rounds[0].questions[1].answer, undefined);
});

test('pictures appear only once uploaded, and only for released questions', () => {
  const q = quiz(SRC);
  hostAct(q, { type: 'send', round: 'r3', oneAtATime: true });
  assert.equal(publicView(q, img).rounds[0].questions[0].image, undefined);
  q.images['s1.jpg'] = 'one.jpg';
  q.images['s2.jpg'] = 'two.jpg';
  const v = publicView(q, img);
  assert.equal(v.rounds[0].questions[0].image, '/img/one.jpg');
  assert.ok(!JSON.stringify(v).includes('two.jpg'));
  assert.deepEqual(hostView(q, img).missingImages, ['s3.jpg']);
});

test('team names must be unique and non-empty', () => {
  const q = quiz(SRC);
  addTeam(q, 'AAAAAA', 'The Quizzly Bears', 0);
  assert.throws(() => addTeam(q, 'BBBBBB', 'the quizzly  bears', 0), /already has that name/);
  assert.throws(() => addTeam(q, 'CCCCCC', '   ', 0), /Enter a team name/);
});

test('reset clears teams and scores and returns rounds to drafts', () => {
  const q = quiz(SRC);
  addTeam(q, 'AAAAAA', 'A', 0);
  hostAct(q, { type: 'send', round: 'r1' });
  hostAct(q, { type: 'reset' });
  assert.deepEqual(q.teams, {});
  assert.equal(q.state.r1.status, 'draft');
  assert.deepEqual(q.sent, []);
});
