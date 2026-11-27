import { lexiconStatus } from './lexicon/enrich.ts';
import express from 'express';
import { existsSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import 'dotenv/config';

import { claudeUsable, subscriptionConnection } from './ai/credentials.ts';
import { DATA_DIR, openDb } from './db.ts';
import { drillRouter } from './routes/drill.ts';
import { examsRouter } from './routes/exams.ts';
import { scheduledRouter } from './routes/scheduled.ts';
import { ingestRouter } from './routes/ingest.ts';
import { recoverOnBoot } from './parse/runner.ts';
import { parseRouter } from './routes/parse.ts';
import { insightRouter } from './routes/insight.ts';
import { libraryRouter } from './routes/library.ts';
import { levelsRouter } from './routes/levels.ts';
import { recoverLevelPapersOnBoot } from './levels/centre.ts';
import { classAppEnabled } from './config.ts';
import { isReachable } from './school/client.ts';
import * as store from './store.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
// Deliberately NOT `PORT`: that belongs to Vite, and the API silently binding
// to the same port is a maddening thing to debug.
const PORT = Number(process.env.API_PORT ?? 6278);

openDb();
// A document being read when the server stopped is paused, not lost.
const interrupted = recoverOnBoot();
if (interrupted > 0) console.log(`  ${interrupted} document job${interrupted === 1 ? '' : 's'} paused by the restart — resume from Import.`);

// Likewise a level-exam paper that was mid-write: what it had is kept.
recoverLevelPapersOnBoot();

const app = express();
app.use(express.json({ limit: '8mb' }));

/* ---------------------------------------------------------------- *
 * API
 * ---------------------------------------------------------------- */

app.use('/api', insightRouter);
app.use('/api', libraryRouter);
app.use('/api', ingestRouter);
app.use('/api/parse-jobs', parseRouter);
app.use('/api/sessions', drillRouter);
app.use('/api/tests', examsRouter);
app.use('/api/scheduled-tests', scheduledRouter);
app.use('/api/levels', levelsRouter);

app.get('/api/health', async (_req, res) => {
  res.json({
    ok: true,
    aiAvailable: claudeUsable(),
    claude: subscriptionConnection(),
    runs: store.runSummary(),
    classApp: classAppEnabled(),
    // Only asked when a class app is configured; otherwise no request is made.
    schoolReachable: classAppEnabled() ? await isReachable() : false,
    itemCount: store.countItems(),
    lexicon: lexiconStatus(),
  });
});

/* ---------------------------------------------------------------- *
 * Client
 * ---------------------------------------------------------------- */

const DIST = resolve(ROOT, 'dist');
if (existsSync(DIST)) {
  app.use(express.static(DIST));
  app.use((req, res, next) => {
    if (req.path.startsWith('/api/')) {
      next();
      return;
    }
    res.sendFile(resolve(DIST, 'index.html'));
  });
}

/* ---------------------------------------------------------------- *
 * Errors
 * ---------------------------------------------------------------- */

app.use((err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  console.error('[error]', err);
  res.status(500).json({ error: err.message });
});

/** The address to open on your phone while you're on the same Wi-Fi. */
function lanAddress(): string | null {
  for (const addresses of Object.values(networkInterfaces())) {
    for (const address of addresses ?? []) {
      if (address.family === 'IPv4' && !address.internal) return address.address;
    }
  }
  return null;
}

const server = app.listen(PORT, '0.0.0.0', () => {
  const lan = lanAddress();
  const items = store.countItems();
  const pending = store.countPendingTriage();

  console.log(`\n  Active Learn — ${items} ${items === 1 ? 'item' : 'items'} in rotation.\n`);
  console.log(`    on this machine http://localhost:${PORT}`);
  if (lan) console.log(`    on your phone http://${lan}:${PORT}   (same Wi-Fi)`);
  if (!existsSync(DIST)) console.log(`\n    dev mode — the UI is served by Vite on :${process.env.PORT ?? 6273}`);
  if (pending > 0) console.log(`    ${pending} waiting in triage`);
  if (!claudeUsable()) console.log(`    Claude Code isn't logged in — open-answer judging falls back to exact matching, and Paste notes is off`);
  console.log(`    data          ${DATA_DIR}\n`);
});

server.on('error', (err: NodeJS.ErrnoException) => {
  if (err.code === 'EADDRINUSE') {
    console.error(
      `\n  Port ${PORT} is already in use — Active Learn is probably already running.\n` +
        `  Close the other copy, or start this one with a different port:\n\n` +
        `      API_PORT=6279 npm run dev\n`,
    );
    process.exit(1);
  }
  throw err;
});
