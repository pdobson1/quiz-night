// Starts the quiz server.  PORT (default 3000) and DATA_DIR (default ./data) can be set
// in the environment.

import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import { createQuizServer } from './server.ts';

const here = dirname(fileURLToPath(import.meta.url));
const port = Number(process.env.PORT ?? 3000);
const dataDir = resolve(process.env.DATA_DIR ?? join(here, '..', 'data'));
const app = createQuizServer({ dataDir, publicDir: join(here, '..', 'public') });

app.server.listen(port, () => console.log(`Quiz server on http://localhost:${port} (data in ${dataDir})`));

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => { void app.close().then(() => process.exit(0)); });
}
