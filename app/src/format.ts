// The questions file: plain text, one question per line.
//
//   Title: Christmas quiz 2026
//
//   # Famous firsts
//   In which city did Roger Bannister run the first sub-four-minute mile? | Oxford
//   What is the first letter of the Hebrew alphabet? | Aleph | Alef
//
//   # Wipeout [bonus] [wipeout]
//   Name any year of the French Revolution | 1789-1799
//
//   # Christmas film stills
//   [img: still1.jpg] Name the film | Home Alone
//   Put the stills in release order, earliest first | 3, 7, 9, 5, 1, 8, 10, 2, 4, 6
//
// - "# Title" starts a round. [bonus] marks an optional bonus round; [wipeout] uses the
//   wipeout rule (any wrong answer scores the round zero).
// - After the question, "| answer | alternative | ..." lists accepted answers.
// - "[img: name.jpg]" at the start attaches a picture, uploaded alongside the file.
// - Lines starting with // are comments. Blank lines are ignored.

import { orderLength } from './scoring.ts';

export interface Question {
  text: string;
  accepted: string[];
  image?: string; // file name as written in the questions file
}

export interface Round {
  id: string;
  title: string;
  bonus: boolean;
  wipeout: boolean;
  questions: Question[];
}

export interface Problem {
  line: number; // 1-based; 0 for problems with the file as a whole
  message: string;
}

export interface ParsedQuiz {
  title: string;
  rounds: Round[];
  images: string[]; // picture file names the rounds need
  warnings: Problem[]; // worth fixing, but the quiz can run
  errors: Problem[]; // the quiz can't be created until these are fixed
}

const PLACEHOLDER = /\b(todo|tbc|tbd|placeholder|still to write|question to come)\b|\?\?\?/i;
const KNOWN_FLAGS = new Set(['bonus', 'wipeout']);
export const LIMITS = { rounds: 40, questionsPerRound: 60, textLength: 500, answerLength: 160 };

export function parseQuestions(source: string): ParsedQuiz {
  const out: ParsedQuiz = { title: '', rounds: [], images: [], warnings: [], errors: [] };
  const warn = (line: number, message: string) => out.warnings.push({ line, message });
  const fail = (line: number, message: string) => out.errors.push({ line, message });
  let round: Round | null = null;

  const lines = String(source ?? '').replace(/^\uFEFF/, '').split(/\r?\n/);
  lines.forEach((raw, i) => {
    const n = i + 1;
    const line = raw.trim();
    if (!line || line.startsWith('//')) return;

    const title = /^title\s*:\s*(.*)$/i.exec(line);
    if (title && !round && !out.title) {
      out.title = title[1].trim().slice(0, 80);
      return;
    }

    if (line.startsWith('#')) {
      let head = line.replace(/^#+/, '').trim();
      const flags: string[] = [];
      head = head.replace(/\[([^\]]*)\]/g, (_, f: string) => {
        flags.push(f.trim().toLowerCase());
        return '';
      }).trim();
      for (const f of flags) if (!KNOWN_FLAGS.has(f)) warn(n, `Unknown round option [${f}]. Use [bonus] or [wipeout].`);
      round = {
        id: `r${out.rounds.length + 1}`,
        title: head.slice(0, 80) || `Round ${out.rounds.length + 1}`,
        bonus: flags.includes('bonus'),
        wipeout: flags.includes('wipeout'),
        questions: [],
      };
      if (out.rounds.some((r) => r.title.toLowerCase() === round!.title.toLowerCase())) {
        warn(n, `There's already a round called "${round.title}".`);
      }
      out.rounds.push(round);
      return;
    }

    if (!round) {
      round = { id: 'r1', title: 'Round 1', bonus: false, wipeout: false, questions: [] };
      out.rounds.push(round);
      warn(n, 'Questions before the first "# Round title" line were put in a round called "Round 1".');
    }

    let rest = line;
    let image: string | undefined;
    const img = /^\[(?:img|image|pic|picture)\s*:\s*([^\]]+)\]\s*/i.exec(rest);
    if (img) {
      image = img[1].trim();
      rest = rest.slice(img[0].length);
      if (!/^[\w .()-]+\.(jpe?g|png|gif|webp)$/i.test(image)) {
        fail(n, `"${image}" isn't a picture file name I can use (letters, numbers, spaces, - and _, ending .jpg, .png, .gif or .webp).`);
      } else if (!out.images.includes(image)) out.images.push(image);
    }

    const parts = rest.split('|').map((p) => p.trim());
    const text = parts[0];
    const accepted = parts.slice(1).filter(Boolean);
    if (!text) {
      fail(n, 'This line has an answer but no question.');
      return;
    }
    if (text.length > LIMITS.textLength) fail(n, `This question is over ${LIMITS.textLength} characters.`);
    if (accepted.some((a) => a.length > LIMITS.answerLength)) fail(n, `An answer is over ${LIMITS.answerLength} characters.`);
    const q = round.questions.length + 1;
    if (PLACEHOLDER.test(text)) warn(n, `Round "${round.title}", question ${q} looks like a placeholder: "${text}".`);
    if (!accepted.length) warn(n, `Round "${round.title}", question ${q} has no answer, so it can't be auto-marked.`);

    const len = orderLength(accepted[0]);
    if (len) {
      const nums = (accepted[0].match(/\d+/g) ?? []).map(Number);
      const sorted = [...nums].sort((a, b) => a - b);
      if (sorted.some((v, k) => v !== k + 1)) {
        warn(n, `The order answer for round "${round.title}", question ${q} should use each number from 1 to ${len} once.`);
      }
    }
    round.questions.push({ text, accepted, ...(image ? { image } : {}) });
  });

  for (const r of out.rounds) {
    if (!r.questions.length) warn(0, `Round "${r.title}" has no questions.`);
    if (r.questions.length > LIMITS.questionsPerRound) fail(0, `Round "${r.title}" has more than ${LIMITS.questionsPerRound} questions.`);
  }
  if (out.rounds.length > LIMITS.rounds) fail(0, `A quiz can have at most ${LIMITS.rounds} rounds.`);
  if (!out.rounds.some((r) => r.questions.length)) fail(0, 'The file has no questions in it.');
  out.title ||= 'Quiz night';
  return out;
}
