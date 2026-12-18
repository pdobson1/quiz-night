// HTTP API + WebSocket server.
//
// HTTP
//   POST /api/preview                   {questions}  -> what the file contains, with warnings/errors
//   POST /api/quizzes                   {questions}  -> new quiz: id, room code, secret host key, links
//   PUT  /api/quizzes/:id/images/:name  picture bytes (Authorization: Bearer <host key>)
//   GET  /img/:storedId                 a picture
//   GET  /healthz
//   anything else: files from the public folder
//
// WebSocket /ws, JSON messages
//   -> {t:'hello', role:'host', quiz, key} | {t:'hello', role:'team', code, team?} | {t:'hello', role:'display', code}
//   -> {t:'join', name}                         (team screen that hasn't joined yet)
//   -> {t:'act', id, action}                    (host or team action; see quiz.ts)
//   <- {t:'view', view}                         (sent after every change)
//   <- {t:'joined', team}                       (the team's id, which is also its rejoin code)
//   <- {t:'ack', id, ok, note?, error?}
//   <- {t:'error', message}

import { createServer as createHttpServer, type IncomingMessage, type ServerResponse, type Server } from 'node:http';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { extname, join, normalize, sep } from 'node:path';
import { WebSocketServer, type WebSocket } from 'ws';
import { parseQuestions } from './format.ts';
import {
  ActionError, CODE_ALPHABET, addTeam, hostAct, hostView, newQuiz, publicView, teamAct,
  type HostAction, type Quiz, type TeamAction,
} from './quiz.ts';
import { Store } from './store.ts';

const MAX_FILE = 1 << 20; // questions file
const MAX_IMAGE = 10 << 20;
const imageUrl = (storedId: string) => `/img/${storedId}`;

const hash = (s: string) => createHash('sha256').update(s).digest('hex');
const randomCode = (n: number) => Array.from(randomBytes(n), (b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('');

function sameSecret(key: unknown, expectedHash: string): boolean {
  if (typeof key !== 'string' || !key) return false;
  const a = Buffer.from(hash(key), 'hex'), b = Buffer.from(expectedHash, 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
}

function imageType(data: Buffer): 'jpg' | 'png' | 'gif' | 'webp' | null {
  if (data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return 'jpg';
  if (data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (data.subarray(0, 4).toString('latin1') === 'GIF8') return 'gif';
  if (data.subarray(0, 4).toString('latin1') === 'RIFF' && data.subarray(8, 12).toString('latin1') === 'WEBP') return 'webp';
  return null;
}

const CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.ico': 'image/x-icon', '.json': 'application/json',
};

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; connect-src 'self' ws: wss:; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; frame-ancestors 'none'",
};

interface Client {
  ws: WebSocket;
  quiz?: Quiz;
  role?: 'host' | 'team' | 'display';
  team?: string;
  budget: number; // messages left in the current rate-limit window
}

export interface QuizServer {
  server: Server;
  store: Store;
  close(): Promise<void>;
}

export function createQuizServer(opts: { dataDir: string; publicDir: string }): QuizServer {
  const store = new Store(opts.dataDir);
  const clients = new Set<Client>();
  const pendingBroadcast = new Set<string>();
  const createdBy = new Map<string, number[]>(); // ip -> recent creation times

  // ---------- broadcasting ----------

  function viewFor(c: Client) {
    const q = c.quiz!;
    if (c.role === 'host') return hostView(q, imageUrl);
    if (c.role === 'team' && c.team && q.teams[c.team]) return publicView(q, imageUrl, c.team);
    return publicView(q, imageUrl);
  }

  function send(c: Client, msg: unknown) {
    if (c.ws.readyState === c.ws.OPEN) c.ws.send(JSON.stringify(msg));
  }

  /** Send every screen on this quiz its new view, once per burst of changes. */
  function changed(q: Quiz) {
    store.save(q.id);
    if (pendingBroadcast.has(q.id)) return;
    pendingBroadcast.add(q.id);
    setImmediate(() => {
      pendingBroadcast.delete(q.id);
      for (const c of clients) if (c.quiz?.id === q.id && c.role) send(c, { t: 'view', view: viewFor(c) });
    });
  }

  // ---------- HTTP ----------

  function json(res: ServerResponse, status: number, body: unknown) {
    res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...SECURITY_HEADERS });
    res.end(JSON.stringify(body));
  }

  function readBody(req: IncomingMessage, limit: number): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      const chunks: Buffer[] = [];
      let size = 0;
      req.on('data', (c: Buffer) => {
        size += c.length;
        if (size > limit) { reject(new ActionError('That upload is too big.')); req.destroy(); return; }
        chunks.push(c);
      });
      req.on('end', () => resolve(Buffer.concat(chunks)));
      req.on('error', reject);
    });
  }

  async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
    const body = await readBody(req, MAX_FILE);
    try {
      const v = JSON.parse(body.toString('utf8'));
      if (v && typeof v === 'object') return v;
    } catch { /* fall through */ }
    throw new ActionError('Expected a JSON body.');
  }

  function summary(p: ReturnType<typeof parseQuestions>) {
    return {
      title: p.title,
      rounds: p.rounds.map((r) => ({
        title: r.title, bonus: r.bonus, wipeout: r.wipeout,
        questions: r.questions.length, withAnswers: r.questions.filter((x) => x.accepted.length).length,
      })),
      images: p.images, warnings: p.warnings, errors: p.errors,
    };
  }

  function allowCreate(ip: string): boolean {
    const now = Date.now(), recent = (createdBy.get(ip) ?? []).filter((t) => now - t < 3600_000);
    if (recent.length >= 30) return false;
    recent.push(now);
    createdBy.set(ip, recent);
    return true;
  }

  function serveFile(res: ServerResponse, path: string, cache: string) {
    res.writeHead(200, {
      'Content-Type': CONTENT_TYPES[extname(path).toLowerCase()] ?? 'application/octet-stream',
      'Cache-Control': cache, ...SECURITY_HEADERS,
    });
    res.end(readFileSync(path));
  }

  function serveStatic(req: IncomingMessage, res: ServerResponse, pathname: string) {
    // /host, /join/ABCD and /display/ABCD are pages of the single-page app
    const page = /^\/(host|join|display)(\/[A-Za-z0-9]*)?\/?$/.test(pathname) ? '/index.html' : pathname === '/' ? '/index.html' : pathname;
    const root = normalize(opts.publicDir);
    const file = normalize(join(root, decodeURIComponent(page)));
    if (!file.startsWith(root + sep) || !existsSync(file) || !statSync(file).isFile()) {
      json(res, 404, { error: 'Not found.' });
      return;
    }
    serveFile(res, file, 'no-cache');
  }

  async function handle(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url ?? '/', 'http://x');
    const path = url.pathname;
    try {
      if (req.method === 'GET' && path === '/healthz') return json(res, 200, { ok: true });

      if (req.method === 'POST' && path === '/api/preview') {
        const body = await readJson(req);
        return json(res, 200, summary(parseQuestions(String(body.questions ?? ''))));
      }

      if (req.method === 'POST' && path === '/api/quizzes') {
        if (!allowCreate(req.socket.remoteAddress ?? '')) return json(res, 429, { error: 'Too many quizzes created. Try again later.' });
        const body = await readJson(req);
        const parsed = parseQuestions(String(body.questions ?? ''));
        if (parsed.errors.length) return json(res, 400, { error: 'The questions file has problems.', ...summary(parsed) });
        let code = randomCode(4);
        while (store.codeInUse(code)) code = randomCode(4);
        const id = randomBytes(12).toString('base64url');
        const hostKey = randomBytes(24).toString('base64url');
        const q = newQuiz({ id, code, title: parsed.title, hostKeyHash: hash(hostKey), rounds: parsed.rounds, now: Date.now() });
        store.add(q);
        return json(res, 201, {
          id, code, hostKey,
          links: { host: `/host#${id}.${hostKey}`, join: `/join/${code}`, display: `/display/${code}` },
          ...summary(parsed),
        });
      }

      const up = /^\/api\/quizzes\/([A-Za-z0-9_-]+)\/images\/([^/]+)$/.exec(path);
      if (req.method === 'PUT' && up) {
        const q = store.quizzes.get(up[1]);
        const key = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1];
        if (!q || !sameSecret(key, q.hostKeyHash)) return json(res, 403, { error: 'Not allowed.' });
        const name = decodeURIComponent(up[2]);
        if (!q.rounds.some((r) => r.questions.some((x) => x.image === name))) {
          return json(res, 400, { error: `No question uses a picture called "${name}".` });
        }
        const data = await readBody(req, MAX_IMAGE);
        const type = imageType(data);
        if (!type) return json(res, 400, { error: 'That file isn’t a JPEG, PNG, GIF or WebP picture.' });
        const storedId = `${randomBytes(18).toString('base64url')}.${type}`;
        store.writeImage(storedId, data);
        q.images[name] = storedId;
        q.version++;
        changed(q);
        return json(res, 200, { ok: true, url: imageUrl(storedId) });
      }

      const img = /^\/img\/([^/]+)$/.exec(path);
      if (req.method === 'GET' && img) {
        const p = store.imagePath(img[1]);
        if (!p) return json(res, 404, { error: 'Not found.' });
        return serveFile(res, p, 'public, max-age=31536000, immutable');
      }

      if (req.method === 'GET' || req.method === 'HEAD') return serveStatic(req, res, path);
      return json(res, 405, { error: 'Not allowed.' });
    } catch (e) {
      if (e instanceof ActionError) return json(res, 400, { error: e.message });
      console.error(e);
      return json(res, 500, { error: 'Something went wrong.' });
    }
  }

  // ---------- WebSocket ----------

  function onMessage(c: Client, raw: string) {
    if (--c.budget < 0) { c.ws.close(1008, 'Too many messages'); return; }
    let m: Record<string, any>;
    try { m = JSON.parse(raw); } catch { return send(c, { t: 'error', message: 'Bad message.' }); }

    if (m.t === 'hello') {
      if (m.role === 'host') {
        const q = store.quizzes.get(String(m.quiz ?? ''));
        if (!q || !sameSecret(m.key, q.hostKeyHash)) return send(c, { t: 'error', message: 'That host link isn’t valid.' });
        Object.assign(c, { quiz: q, role: 'host', team: undefined });
      } else if (m.role === 'team' || m.role === 'display') {
        const q = store.byRoomCode(String(m.code ?? ''));
        if (!q) return send(c, { t: 'error', message: 'There’s no quiz with that code.' });
        const team = m.role === 'team' && typeof m.team === 'string' ? m.team.toUpperCase() : undefined;
        if (team && !q.teams[team]) return send(c, { t: 'error', message: 'There’s no team with that rejoin code in this quiz.' });
        Object.assign(c, { quiz: q, role: m.role, team });
        if (team) send(c, { t: 'joined', team });
      } else return send(c, { t: 'error', message: 'Bad hello.' });
      return send(c, { t: 'view', view: viewFor(c) });
    }

    const q = c.quiz;
    if (!q || !c.role) return send(c, { t: 'error', message: 'Say hello first.' });

    if (m.t === 'join') {
      if (c.role !== 'team' || c.team) return send(c, { t: 'error', message: 'Already joined.' });
      try {
        let id = randomCode(6);
        while (q.teams[id]) id = randomCode(6);
        addTeam(q, id, m.name, Date.now());
        c.team = id;
        send(c, { t: 'joined', team: id });
        changed(q);
      } catch (e) {
        send(c, { t: 'error', message: e instanceof ActionError ? e.message : 'Couldn’t join.' });
      }
      return;
    }

    if (m.t === 'act') {
      try {
        let note: string | undefined;
        if (c.role === 'host') note = hostAct(q, m.action as HostAction);
        else if (c.role === 'team' && c.team) teamAct(q, c.team, m.action as TeamAction);
        else throw new ActionError('Not allowed.');
        send(c, { t: 'ack', id: m.id, ok: true, ...(note ? { note } : {}) });
        changed(q);
      } catch (e) {
        if (!(e instanceof ActionError)) console.error(e);
        send(c, { t: 'ack', id: m.id, ok: false, error: e instanceof ActionError ? e.message : 'Something went wrong.' });
      }
      return;
    }
    send(c, { t: 'error', message: 'Unknown message.' });
  }

  const server = createHttpServer((req, res) => { void handle(req, res); });
  const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 64 * 1024 });
  wss.on('connection', (ws) => {
    const c: Client = { ws, budget: 60 };
    clients.add(c);
    let alive = true;
    ws.on('pong', () => { alive = true; });
    const ping = setInterval(() => {
      if (!alive) { ws.terminate(); return; }
      alive = false;
      ws.ping();
    }, 30_000);
    const refill = setInterval(() => { c.budget = 60; }, 10_000);
    ws.on('message', (data) => onMessage(c, data.toString()));
    ws.on('close', () => { clients.delete(c); clearInterval(ping); clearInterval(refill); });
  });

  return {
    server, store,
    close: () => new Promise<void>((resolve) => {
      for (const c of clients) c.ws.terminate();
      wss.close();
      store.flushAll();
      server.close(() => resolve());
    }),
  };
}
