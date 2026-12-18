// Saves each quiz as a JSON file in the data folder, plus uploaded pictures.
// Writes go to a temporary file first and are then renamed into place, so a crash can't
// leave a half-written quiz behind.

import { mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Quiz } from './quiz.ts';

export class Store {
  readonly quizzes = new Map<string, Quiz>(); // by quiz id
  private readonly byCode = new Map<string, string>(); // room code -> quiz id
  private readonly timers = new Map<string, NodeJS.Timeout>();
  private readonly quizDir: string;
  readonly imageDir: string;

  constructor(dataDir: string) {
    this.quizDir = join(dataDir, 'quizzes');
    this.imageDir = join(dataDir, 'images');
    mkdirSync(this.quizDir, { recursive: true });
    mkdirSync(this.imageDir, { recursive: true });
    for (const f of readdirSync(this.quizDir)) {
      if (!f.endsWith('.json')) continue;
      try {
        const q = JSON.parse(readFileSync(join(this.quizDir, f), 'utf8')) as Quiz;
        this.quizzes.set(q.id, q);
        this.byCode.set(q.code, q.id);
      } catch (e) {
        console.error(`Skipping unreadable quiz file ${f}:`, e);
      }
    }
  }

  byRoomCode(code: string): Quiz | undefined {
    const id = this.byCode.get(String(code ?? '').toUpperCase());
    return id ? this.quizzes.get(id) : undefined;
  }

  codeInUse(code: string): boolean {
    return this.byCode.has(code);
  }

  add(q: Quiz): void {
    this.quizzes.set(q.id, q);
    this.byCode.set(q.code, q.id);
    this.writeNow(q.id);
  }

  /** Save soon; several changes in quick succession become one write. */
  save(id: string): void {
    if (this.timers.has(id)) return;
    this.timers.set(id, setTimeout(() => this.writeNow(id), 150));
  }

  writeNow(id: string): void {
    clearTimeout(this.timers.get(id));
    this.timers.delete(id);
    const q = this.quizzes.get(id);
    if (!q) return;
    const file = join(this.quizDir, `${id}.json`);
    writeFileSync(`${file}.tmp`, JSON.stringify(q));
    renameSync(`${file}.tmp`, file);
  }

  flushAll(): void {
    for (const id of [...this.timers.keys()]) this.writeNow(id);
  }

  imagePath(storedId: string): string | null {
    if (!/^[A-Za-z0-9_-]{16,64}\.(jpg|png|gif|webp)$/.test(storedId)) return null;
    const p = join(this.imageDir, storedId);
    return existsSync(p) ? p : null;
  }

  writeImage(storedId: string, data: Buffer): void {
    writeFileSync(join(this.imageDir, storedId), data);
  }
}
