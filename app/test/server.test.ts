import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { WebSocket } from 'ws';
import { createQuizServer, type QuizServer } from '../src/server.ts';

const QUESTIONS = `Title: Test night
# Sport
Who won the 2026 Masters? | Rory McIlroy | McIlroy
Which nation topped the medal table? | Norway
# Films
[img: still1.png] Name the film | Home Alone`;

const PNG = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex');

async function start(dataDir: string) {
  const app = createQuizServer({ dataDir, publicDir: join(import.meta.dirname, '..', 'public') });
  await new Promise<void>((r) => app.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
  return { app, base };
}

/** A test screen: connects, records every view, and lets a test wait for a condition. */
class Screen {
  ws: WebSocket;
  views: any[] = [];
  msgs: any[] = [];
  private seq = 0;
  constructor(base: string) {
    this.ws = new WebSocket(base.replace('http', 'ws') + '/ws');
    this.ws.on('message', (d) => {
      const m = JSON.parse(d.toString());
      this.msgs.push(m);
      if (m.t === 'view') this.views.push(m.view);
    });
  }
  open() { return new Promise((r) => this.ws.once('open', r)); }
  send(m: unknown) { this.ws.send(JSON.stringify(m)); }
  get view() { return this.views.at(-1); }
  async until<T>(fn: () => T, what: string): Promise<T> {
    for (let i = 0; i < 200; i++) {
      const v = fn();
      if (v) return v;
      await new Promise((r) => setTimeout(r, 10));
    }
    throw new Error(`Timed out waiting for ${what}`);
  }
  async act(action: unknown) {
    const id = ++this.seq;
    this.send({ t: 'act', id, action });
    return this.until(() => this.msgs.find((m) => m.t === 'ack' && m.id === id), `ack ${id}`);
  }
}

test('create a quiz, play a round over WebSockets, upload a picture, survive a restart', async (t) => {
  const dataDir = mkdtempSync(join(tmpdir(), 'quiz-'));
  let { app, base } = await start(dataDir);
  const screens: Screen[] = [];
  t.after(async () => {
    for (const s of screens) s.ws.terminate();
    await app.close();
    rmSync(dataDir, { recursive: true, force: true });
  });
  const screen = async () => { const s = new Screen(base); screens.push(s); await s.open(); return s; };

  // preview, then create
  const preview = await (await fetch(`${base}/api/preview`, { method: 'POST', body: JSON.stringify({ questions: QUESTIONS }) })).json();
  assert.deepEqual(preview.rounds.map((r: any) => [r.title, r.questions]), [['Sport', 2], ['Films', 1]]);
  const bad = await fetch(`${base}/api/quizzes`, { method: 'POST', body: JSON.stringify({ questions: '' }) });
  assert.equal(bad.status, 400);
  const res = await fetch(`${base}/api/quizzes`, { method: 'POST', body: JSON.stringify({ questions: QUESTIONS }) });
  assert.equal(res.status, 201);
  const created = await res.json();
  assert.match(created.code, /^[A-Z2-9]{4}$/);
  assert.equal(created.links.host, `/host#${created.id}.${created.hostKey}`);

  // the single-page app is served for its routes
  assert.equal((await fetch(`${base}/join/${created.code}`)).status, 200);
  assert.equal((await fetch(`${base}/../../etc/passwd`)).status, 404);

  // a wrong host key is refused
  const intruder = await screen();
  intruder.send({ t: 'hello', role: 'host', quiz: created.id, key: 'wrong' });
  await intruder.until(() => intruder.msgs.find((m) => m.t === 'error'), 'refusal');
  assert.equal(intruder.views.length, 0);

  const host = await screen();
  host.send({ t: 'hello', role: 'host', quiz: created.id, key: created.hostKey });
  await host.until(() => host.view, 'host view');
  assert.deepEqual(host.view.missingImages, ['still1.png']);

  const display = await screen();
  display.send({ t: 'hello', role: 'display', code: created.code.toLowerCase() });
  await display.until(() => display.view, 'display view');

  const team = await screen();
  team.send({ t: 'hello', role: 'team', code: created.code });
  team.send({ t: 'join', name: 'The Quizzly Bears' });
  const joined = await team.until(() => team.msgs.find((m) => m.t === 'joined'), 'joined');
  await host.until(() => host.view.teams.length === 1, 'host sees the team');
  await display.until(() => display.view.teams[0] === 'The Quizzly Bears', 'projector sees the team name');

  // a team can't use host actions
  const refused: any = await team.act({ type: 'send', round: 'r1' });
  assert.equal(refused.ok, false);

  assert.equal(((await host.act({ type: 'send', round: 'r1', oneAtATime: true })) as any).ok, true);
  await team.until(() => team.view?.rounds[0]?.questions.length === 1, 'question 1 on the team screen');
  await display.until(() => display.view.rounds[0]?.questions[0]?.text === 'Who won the 2026 Masters?', 'question 1 on the projector');
  assert.ok(!JSON.stringify(team.view).includes('Rory McIlroy'));

  await team.act({ type: 'answer', round: 'r1', q: 0, value: 'mcilroy' });
  await host.act({ type: 'next', round: 'r1' });
  await team.until(() => team.view.rounds[0].questions.length === 2, 'question 2');
  await team.act({ type: 'answer', round: 'r1', q: 1, value: 'Sweden' });
  await team.act({ type: 'handIn', round: 'r1' });

  const closed: any = await host.act({ type: 'close', round: 'r1' });
  assert.match(closed.note, /Auto-marked 2/);
  await host.act({ type: 'revealScores', round: 'r1' });
  await team.until(() => team.view.rounds[0].revealed, 'scores revealed');
  assert.equal(team.view.rounds[0].score, 1);
  assert.deepEqual(team.view.leaderboard.rows, [{ rank: 1, name: 'The Quizzly Bears', per: [1], total: 1, you: true }]);
  await display.until(() => display.view.leaderboard.rows[0]?.total === 1, 'projector leaderboard');
  assert.equal(display.view.leaderboard.rows[0].you, undefined);

  // picture upload: needs the host key and a real image
  const url = `${base}/api/quizzes/${created.id}/images/still1.png`;
  assert.equal((await fetch(url, { method: 'PUT', body: PNG })).status, 403);
  assert.equal((await fetch(url, { method: 'PUT', body: Buffer.from('not an image'), headers: { Authorization: `Bearer ${created.hostKey}` } })).status, 400);
  const up = await (await fetch(url, { method: 'PUT', body: PNG, headers: { Authorization: `Bearer ${created.hostKey}` } })).json();
  assert.match(up.url, /^\/img\/[\w-]+\.png$/);
  const pic = await fetch(base + up.url);
  assert.equal(pic.headers.get('content-type'), 'image/png');
  await host.until(() => host.view.missingImages.length === 0, 'picture registered');

  // restart: everything is still there, and the team can rejoin with its code
  for (const s of screens) s.ws.terminate();
  screens.length = 0;
  await app.close();
  ({ app, base } = await start(dataDir));
  const again = await screen();
  again.send({ t: 'hello', role: 'team', code: created.code, team: joined.team.toLowerCase() });
  await again.until(() => again.view, 'view after restart');
  assert.equal(again.view.me.name, 'The Quizzly Bears');
  assert.equal(again.view.rounds[0].score, 1);
  assert.equal((await fetch(base + up.url)).status, 200);
});
