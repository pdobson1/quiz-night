// A quiz instance: its rounds, teams, answers and marks, the actions that change it, and
// the views each kind of screen is allowed to see.
//
// The server is the only thing that changes a quiz. Screens send actions; the server
// applies them here and sends every screen its view. Answers are never sent to teams or the
// projector until the host reveals them, and team ids (which double as rejoin codes) are
// never shown to other teams.

import { autoMarkAnswer, isWipedOut, questionMax, roundScore, type Mark } from './scoring.ts';
import type { Round } from './format.ts';

export type Status = 'draft' | 'open' | 'closed';

export interface RoundState {
  status: Status;
  shown: number | null; // questions visible to teams; null = all of them
  answersShown: number; // answers revealed to teams, in order
  revealed: boolean; // scores revealed
}

export interface Team {
  id: string; // 6-character code; also how a team rejoins on another device
  name: string;
  answers: Record<string, string[]>;
  handedIn: Record<string, boolean>;
  joinedAt: number;
}

type PerQuestion<T> = Record<string, Record<string, Record<number, T>>>; // team -> round -> question

export interface Quiz {
  id: string;
  code: string; // room code teams type in
  title: string;
  hostKeyHash: string;
  createdAt: number;
  rounds: Round[];
  images: Record<string, string>; // file name in the questions file -> stored image id
  state: Record<string, RoundState>;
  open: string | null;
  sent: string[]; // round ids in the order they were first sent: gives round numbers
  teams: Record<string, Team>;
  marks: PerQuestion<Mark>;
  auto: PerQuestion<true>; // marks set by auto-marking (manual marks are never overwritten)
  flags: PerQuestion<true>; // close answers waiting for the host to decide
  version: number;
}

export class ActionError extends Error {}

export const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const MAX_TEAMS = 100;
export const MAX_NAME = 40;
export const MAX_ANSWER = 160;

export function newQuiz(fields: { id: string; code: string; title: string; hostKeyHash: string; rounds: Round[]; now: number }): Quiz {
  const state: Record<string, RoundState> = {};
  for (const r of fields.rounds) state[r.id] = { status: 'draft', shown: null, answersShown: 0, revealed: false };
  return {
    id: fields.id, code: fields.code, title: fields.title, hostKeyHash: fields.hostKeyHash,
    createdAt: fields.now, rounds: fields.rounds, images: {}, state, open: null, sent: [],
    teams: {}, marks: {}, auto: {}, flags: {}, version: 1,
  };
}

// ---------- helpers ----------

function roundOf(q: Quiz, id: unknown): Round {
  const r = q.rounds.find((x) => x.id === id);
  if (!r) throw new ActionError("That round doesn't exist.");
  return r;
}

const at = <T>(o: PerQuestion<T>, team: string, round: string): Record<number, T> =>
  ((o[team] ??= {})[round] ??= {});

const shownCount = (q: Quiz, r: Round) => Math.min(r.questions.length, q.state[r.id].shown ?? r.questions.length);

export const roundMax = (r: Round) => r.questions.reduce((n, x) => n + questionMax(x.accepted), 0);

export const teamRoundScore = (q: Quiz, team: string, r: Round) => roundScore(q.marks[team]?.[r.id], r.wipeout);

function integerIn(v: unknown, lo: number, hi: number, what: string): number {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < lo || v > hi) throw new ActionError(`Bad ${what}.`);
  return v;
}

/** Auto-mark a round for every team. Manual marks are kept. */
export function autoMark(q: Quiz, r: Round): { marked: number; flagged: number } {
  let marked = 0, flagged = 0;
  for (const team of Object.keys(q.teams)) {
    const answers = q.teams[team].answers[r.id] ?? [];
    r.questions.forEach((question, i) => {
      if (!question.accepted.length) return;
      const M = at(q.marks, team, r.id), A = at(q.auto, team, r.id), F = at(q.flags, team, r.id);
      if (M[i] !== undefined && !A[i]) return; // the host marked this one by hand
      const res = autoMarkAnswer(answers[i], question.accepted, r.wipeout);
      delete M[i]; delete A[i]; delete F[i];
      if (res.flag) { F[i] = true; flagged++; }
      else if (res.mark !== undefined) { M[i] = res.mark; A[i] = true; marked++; }
    });
  }
  return { marked, flagged };
}

function close(q: Quiz, r: Round) {
  q.state[r.id].status = 'closed';
  if (q.open === r.id) q.open = null;
  return autoMark(q, r);
}

// ---------- actions ----------

export type HostAction =
  | { type: 'send'; round: string; oneAtATime?: boolean }
  | { type: 'next'; round: string }
  | { type: 'showAll'; round: string }
  | { type: 'close'; round: string }
  | { type: 'reopen'; round: string }
  | { type: 'autoMark'; round: string }
  | { type: 'mark'; team: string; round: string; q: number; value: number | null }
  | { type: 'markBlanksWrong'; round: string }
  | { type: 'showAnswer'; round: string }
  | { type: 'showAllAnswers'; round: string }
  | { type: 'revealScores'; round: string }
  | { type: 'hideScores'; round: string }
  | { type: 'removeTeam'; team: string }
  | { type: 'setTitle'; title: string }
  | { type: 'reset' };

export type TeamAction =
  | { type: 'answer'; round: string; q: number; value: string }
  | { type: 'handIn'; round: string }
  | { type: 'unHandIn'; round: string };

/** Applies a host action. Returns a short message for the host, if there's something to say. */
export function hostAct(q: Quiz, a: HostAction): string | undefined {
  let note: string | undefined;
  switch (a?.type) {
    case 'send': {
      const r = roundOf(q, a.round), s = q.state[r.id];
      if (s.status === 'open') throw new ActionError('That round is already open.');
      if (q.open && q.open !== r.id) {
        const prev = roundOf(q, q.open);
        const res = close(q, prev);
        note = `Round "${prev.title}" closed and auto-marked: ${res.marked} marked${res.flagged ? `, ${res.flagged} to check` : ''}.`;
      }
      if (s.status === 'draft') s.shown = a.oneAtATime ? 1 : null;
      s.status = 'open';
      q.open = r.id;
      if (!q.sent.includes(r.id)) q.sent.push(r.id);
      break;
    }
    case 'next': {
      const r = roundOf(q, a.round), s = q.state[r.id];
      if (s.status !== 'open') throw new ActionError("That round isn't open.");
      s.shown = Math.min(r.questions.length, (s.shown ?? r.questions.length) + 1);
      if (s.shown >= r.questions.length) s.shown = null;
      break;
    }
    case 'showAll': roundOf(q, a.round); q.state[a.round].shown = null; break;
    case 'close': {
      const r = roundOf(q, a.round);
      if (q.state[r.id].status !== 'open') throw new ActionError("That round isn't open.");
      const res = close(q, r);
      note = `Answers closed. Auto-marked ${res.marked}${res.flagged ? `; ${res.flagged} to check` : ''}.`;
      break;
    }
    case 'reopen': {
      const r = roundOf(q, a.round);
      if (q.state[r.id].status !== 'closed') throw new ActionError("That round isn't closed.");
      note = hostAct(q, { type: 'send', round: r.id });
      break;
    }
    case 'autoMark': {
      const r = roundOf(q, a.round);
      if (q.state[r.id].status === 'draft') throw new ActionError("That round hasn't been sent.");
      const res = autoMark(q, r);
      note = `Auto-marked ${res.marked}${res.flagged ? `; ${res.flagged} to check` : ''}.`;
      break;
    }
    case 'mark': {
      const r = roundOf(q, a.round);
      if (!q.teams[a.team]) throw new ActionError("That team doesn't exist.");
      const i = integerIn(a.q, 0, r.questions.length - 1, 'question');
      const max = questionMax(r.questions[i].accepted);
      const M = at(q.marks, a.team, r.id);
      if (a.value === null) delete M[i];
      else {
        const v = a.value;
        const ok = max > 1 ? Number.isInteger(v) && v >= 0 && v <= max : v === 0 || v === 0.5 || v === 1;
        if (!ok) throw new ActionError('Bad mark.');
        M[i] = v;
      }
      delete at(q.auto, a.team, r.id)[i];
      delete at(q.flags, a.team, r.id)[i];
      break;
    }
    case 'markBlanksWrong': {
      const r = roundOf(q, a.round);
      for (const team of Object.keys(q.teams)) {
        const M = at(q.marks, team, r.id), ans = q.teams[team].answers[r.id] ?? [];
        r.questions.forEach((_, i) => {
          if (M[i] !== undefined || at(q.flags, team, r.id)[i]) return;
          if (r.wipeout && !String(ans[i] ?? '').trim()) return; // blanks are safe in wipeout
          M[i] = 0;
        });
      }
      break;
    }
    case 'showAnswer':
    case 'showAllAnswers': {
      const r = roundOf(q, a.round), s = q.state[r.id];
      if (s.status !== 'closed') throw new ActionError('Close the round before showing answers.');
      s.answersShown = a.type === 'showAllAnswers' ? r.questions.length : Math.min(r.questions.length, s.answersShown + 1);
      break;
    }
    case 'revealScores': {
      const r = roundOf(q, a.round), s = q.state[r.id];
      if (s.status !== 'closed') throw new ActionError('Close the round before revealing scores.');
      s.revealed = true;
      s.answersShown = r.questions.length;
      break;
    }
    case 'hideScores': roundOf(q, a.round); q.state[a.round].revealed = false; break;
    case 'removeTeam': {
      if (!q.teams[a.team]) throw new ActionError("That team doesn't exist.");
      delete q.teams[a.team]; delete q.marks[a.team]; delete q.auto[a.team]; delete q.flags[a.team];
      break;
    }
    case 'setTitle': {
      const t = String(a.title ?? '').trim().slice(0, 80);
      if (!t) throw new ActionError('The title can’t be empty.');
      q.title = t;
      break;
    }
    case 'reset': {
      q.teams = {}; q.marks = {}; q.auto = {}; q.flags = {}; q.open = null; q.sent = [];
      for (const r of q.rounds) q.state[r.id] = { status: 'draft', shown: null, answersShown: 0, revealed: false };
      note = 'Quiz reset. Teams, answers and scores are cleared.';
      break;
    }
    default: throw new ActionError('Unknown action.');
  }
  q.version++;
  return note;
}

export function teamAct(q: Quiz, teamId: string, a: TeamAction): void {
  const team = q.teams[teamId];
  if (!team) throw new ActionError('Your team has been removed by the host.');
  const r = roundOf(q, a?.round), s = q.state[r.id];
  if (s.status !== 'open') throw new ActionError('Answers for that round are closed.');
  switch (a.type) {
    case 'answer': {
      const i = integerIn(a.q, 0, shownCount(q, r) - 1, 'question');
      if (team.handedIn[r.id]) throw new ActionError('You’ve handed in. Choose “Change answers” first.');
      const list = (team.answers[r.id] ??= []);
      while (list.length < r.questions.length) list.push('');
      list[i] = String(a.value ?? '').slice(0, MAX_ANSWER);
      break;
    }
    case 'handIn':
      if (shownCount(q, r) < r.questions.length) throw new ActionError('Wait for the last question before handing in.');
      team.handedIn[r.id] = true;
      break;
    case 'unHandIn': team.handedIn[r.id] = false; break;
    default: throw new ActionError('Unknown action.');
  }
  q.version++;
}

export function addTeam(q: Quiz, id: string, rawName: unknown, now: number): Team {
  const name = String(rawName ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_NAME);
  if (!name) throw new ActionError('Enter a team name.');
  if (Object.keys(q.teams).length >= MAX_TEAMS) throw new ActionError('This quiz is full.');
  if (Object.values(q.teams).some((t) => t.name.toLowerCase() === name.toLowerCase())) {
    throw new ActionError('Another team already has that name.');
  }
  const team: Team = { id, name, answers: {}, handedIn: {}, joinedAt: now };
  q.teams[id] = team;
  q.version++;
  return team;
}

// ---------- views ----------

export type ImageUrl = (storedId: string) => string;

function leaderboard(q: Quiz, me?: string) {
  const revealed = q.sent.map((id) => roundOf(q, id)).filter((r) => q.state[r.id].revealed);
  const rows = Object.values(q.teams).map((t) => {
    const per = revealed.map((r) => teamRoundScore(q, t.id, r));
    return { name: t.name, per, total: per.reduce((a, b) => a + b, 0), ...(me === t.id ? { you: true } : {}) };
  });
  rows.sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));
  let rank = 0, prev: number | null = null;
  const ranked = rows.map((row, i) => {
    if (row.total !== prev) { rank = i + 1; prev = row.total; }
    return { rank, ...row };
  });
  return { rounds: revealed.map((r) => ({ number: q.sent.indexOf(r.id) + 1, title: r.title })), rows: ranked };
}

/** What a team's screen or the projector sees. `teamId` is omitted for the projector. */
export function publicView(q: Quiz, img: ImageUrl, teamId?: string) {
  const team = teamId ? q.teams[teamId] : undefined;
  const rounds = q.sent.map((id, idx) => {
    const r = roundOf(q, id), s = q.state[id], n = shownCount(q, r);
    const marks = team && s.revealed ? q.marks[team.id]?.[id] ?? {} : undefined;
    return {
      id, number: idx + 1, title: r.title, bonus: r.bonus, wipeout: r.wipeout,
      status: s.status, total: r.questions.length, shown: n, answersShown: s.answersShown, revealed: s.revealed,
      max: s.revealed ? roundMax(r) : undefined,
      questions: r.questions.slice(0, s.status === 'open' ? n : r.questions.length).map((x, i) => ({
        text: x.text,
        ...(x.image && q.images[x.image] ? { image: img(q.images[x.image]) } : {}),
        ...(i < s.answersShown ? { answer: x.accepted[0] ?? '' } : {}),
        ...(questionMax(x.accepted) > 1 && s.revealed ? { points: questionMax(x.accepted) } : {}),
        ...(x.accepted.length && questionMax(x.accepted) > 1 ? { ordering: true } : {}),
      })),
      ...(team ? { mine: team.answers[id] ?? [], handedIn: !!team.handedIn[id] } : {}),
      ...(marks ? { marks, score: roundScore(marks, r.wipeout), wipedOut: isWipedOut(marks, r.wipeout) } : {}),
    };
  });
  return {
    role: team ? 'team' : 'display',
    title: q.title, code: q.code, open: q.open, version: q.version,
    teams: Object.values(q.teams).map((t) => t.name).sort((a, b) => a.localeCompare(b)),
    ...(team ? { me: { id: team.id, name: team.name } } : {}),
    rounds,
    leaderboard: leaderboard(q, team?.id),
  };
}

/** Everything, for the host. */
export function hostView(q: Quiz, img: ImageUrl) {
  return {
    role: 'host',
    id: q.id, title: q.title, code: q.code, open: q.open, version: q.version,
    missingImages: q.rounds.flatMap((r) => r.questions.map((x) => x.image).filter((f): f is string => !!f && !q.images[f])),
    rounds: q.rounds.map((r) => ({
      ...r,
      number: q.sent.includes(r.id) ? q.sent.indexOf(r.id) + 1 : null,
      max: roundMax(r),
      ...q.state[r.id],
      questions: r.questions.map((x) => ({ ...x, ...(x.image && q.images[x.image] ? { imageUrl: img(q.images[x.image]) } : {}) })),
    })),
    teams: Object.values(q.teams).map((t) => ({
      id: t.id, name: t.name, answers: t.answers, handedIn: t.handedIn,
      marks: q.marks[t.id] ?? {}, auto: q.auto[t.id] ?? {}, flags: q.flags[t.id] ?? {},
      scores: Object.fromEntries(q.rounds.map((r) => [r.id, teamRoundScore(q, t.id, r)])),
      wipedOut: Object.fromEntries(q.rounds.filter((r) => r.wipeout).map((r) => [r.id, isWipedOut(q.marks[t.id]?.[r.id], true)])),
    })),
    leaderboard: leaderboard(q),
  };
}
