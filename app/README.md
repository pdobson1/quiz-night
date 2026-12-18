# Quiz night server

A pub quiz you run from your own server. Teams answer on their phones, the host sends
questions, marks (mostly automatically) and reveals answers and scores, and a projector
screen shows the room what's happening. Each quiz is its own instance, created from a
questions file, with a room code teams type in. No accounts.

This is the server and scoring. The host, team and projector screens are still to be
ported from the original single-page version (`../index.html`).

## Running it

Needs Node 22.18 or newer (it runs the TypeScript directly; there's no build step).

```sh
cd app
npm install
npm start            # http://localhost:3000
npm test             # scoring, file format, quiz rules and an end-to-end server test
npm run typecheck
```

`PORT` and `DATA_DIR` (default `app/data`) can be set in the environment. Each quiz is
saved as a JSON file in `DATA_DIR/quizzes`, and pictures in `DATA_DIR/images`.

## The questions file

```
Title: Christmas quiz 2026

# Famous firsts
In which city did Roger Bannister run the first sub-four-minute mile? | Oxford
What is the first letter of the Hebrew alphabet? | Aleph | Alef

# Wipeout [bonus] [wipeout]
Name any year of the French Revolution | 1789-1799

# Christmas film stills
[img: still1.jpg] Name the film | Home Alone
[img: still2.jpg] Name the film | Elf
Put the stills in release order, earliest first | 2, 1
```

- `# Title` starts a round. `[bonus]` marks an optional bonus round; `[wipeout]` means any
  wrong answer scores the whole round zero (blank answers are safe).
- After each question, `| answer | alternative | ...` lists accepted answers. The first is
  the one shown to teams.
- `[img: name.jpg]` attaches a picture, uploaded separately (see below).
- `//` starts a comment line.

Creating a quiz checks the file. **Errors** (no questions, a line with an answer but no
question, a bad picture name) stop it being created. **Warnings** don't: questions with no
answer, placeholders like "TODO" or "QUESTION STILL TO WRITE", ordering answers that don't
use each number once, unknown round options and duplicate round titles.

## Marking

Auto-marking runs when a round closes, including when sending the next round closes it.

- **Matches** ignore case, accents, punctuation, a leading "the/a/an", and number words
  ("seven" = 7).
- **Close answers** (a typo or two, swapped letters, extra or missing words) are flagged for
  the host to decide rather than guessed.
- **Year ranges**: an answer stored as `1789-1799` accepts any single year in it.
- **Orderings**: an answer like `3, 7, 9, 5, 1` scores one point per item in the right place.
- **Wipeout rounds**: blanks stay unmarked, and any answer marked wrong scores the round zero.
- **Manual marks** are never overwritten by auto-marking again.

## HTTP API

| Request | Body | Returns |
|---|---|---|
| `POST /api/preview` | `{"questions": "<file text>"}` | rounds, picture names, warnings and errors; creates nothing |
| `POST /api/quizzes` | `{"questions": "<file text>"}` | `id`, room `code`, secret `hostKey` and links (400 with errors if the file has any) |
| `PUT /api/quizzes/:id/images/:name` | picture bytes, `Authorization: Bearer <hostKey>` | the picture's URL. `name` must match an `[img: …]` in the file. JPEG, PNG, GIF or WebP, up to 10 MB |
| `GET /img/:storedId` | | a picture |
| `GET /healthz` | | `{"ok": true}` |

The host link is `/host#<id>.<hostKey>`. The key is in the `#` part so it never reaches
server logs. Keep it private: it's the only way to host that quiz. Teams use `/join/<code>`
and the projector `/display/<code>`.

## Live connection (WebSocket `/ws`)

Every screen connects to `/ws` and says hello:

```js
{t: 'hello', role: 'host', quiz: '<id>', key: '<hostKey>'}
{t: 'hello', role: 'team', code: 'ABCD'}                  // then {t: 'join', name: 'Team name'}
{t: 'hello', role: 'team', code: 'ABCD', team: 'K7QM2X'}  // rejoin with a team's code
{t: 'hello', role: 'display', code: 'ABCD'}
```

The server replies with `{t: 'view', view}` straight away and again after every change.
Screens never change state themselves: they send `{t: 'act', id, action}` and get
`{t: 'ack', id, ok, note?, error?}`. So a screen that was asleep or offline can't overwrite
newer state.

**What each screen can see:**
- **Host:** everything.
- **Team:** released questions, its own answers, revealed answers and its own marks once
  scores are revealed.
- **Projector:** the same, without any team's answers.

Accepted answers are never sent to teams or the projector before the host reveals them,
and team codes (which are also rejoin codes) are never shown to other teams.

**Host actions:**
- **Sending:** `send {round, oneAtATime?}`, `next {round}`, `showAll {round}`
- **Closing and marking:** `close {round}`, `reopen {round}`, `autoMark {round}`,
  `mark {team, round, q, value}` (`value`: 0, 0.5 or 1, a whole number of points for an
  ordering question, or `null` to clear), `markBlanksWrong {round}`
- **Revealing:** `showAnswer {round}`, `showAllAnswers {round}`, `revealScores {round}`,
  `hideScores {round}`
- **Running the quiz:** `removeTeam {team}`, `setTitle {title}`, `reset`

**Team actions:** `answer {round, q, value}`, `handIn {round}`, `unHandIn {round}`

## Code

| File | What it does |
|---|---|
| `src/scoring.ts` | answer matching and scoring (no I/O) |
| `src/format.ts` | reads and checks the questions file |
| `src/quiz.ts` | quiz state, host and team actions, and the per-screen views |
| `src/store.ts` | saves quizzes and pictures to disk |
| `src/server.ts` | HTTP API and WebSocket server |
| `src/main.ts` | starts the server |
