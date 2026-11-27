/**
 * Runs the grammar pass over every Irish, French and Spanish card already in
 * the database (see server/lexicon/retrofit.ts).
 *
 *   npx tsx scripts/regrammar.ts           # dry run on a COPY — touches nothing
 *   npx tsx scripts/regrammar.ts --apply   # backs up, then rewrites the live database
 *
 * Both modes write a tab-separated report to `reports/` listing every card
 * that changed, was flagged, or collided.
 */
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { closeDb, getDb, openDb } from '../server/db.ts';
import { lexiconDir } from '../server/lexicon/lexicon.ts';
import { retrofit } from '../server/lexicon/retrofit.ts';

const apply = process.argv.includes('--apply');
const live = process.env.ACTIVELEARN_DB ?? path.resolve('data/activelearn.db');
const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
process.env.ACTIVELEARN_LEXICON ??= lexiconDir();

// A consistent snapshot (WAL-safe): VACUUM INTO writes a single clean file.
openDb(live);
const backupDir = path.resolve('data/backups');
mkdirSync(backupDir, { recursive: true });
const backup = path.join(backupDir, `activelearn-before-regrammar-${stamp}.db`);
getDb().exec(`VACUUM INTO '${backup.replace(/'/g, "''")}'`);
closeDb();
console.log(`backup → ${backup}`);

let target = live;
if (!apply) {
  target = path.resolve(`/tmp/regrammar-dryrun-${stamp}.db`);
  copyFileSync(backup, target);
}
openDb(target);
const rows = await retrofit({ apply: true, onProgress: (m) => console.log(m) });
closeDb();

mkdirSync('reports', { recursive: true });
const file = path.resolve('reports', `regrammar-${apply ? 'applied' : 'dryrun'}-${stamp}.tsv`);
writeFileSync(
  file,
  ['action\tlang\tdeck\treviews\tbefore\tafter\tnew verb card\tflag',
    ...rows.filter((r) => r.action !== 'unchanged').map((r) => [r.action, r.lang, r.deck, r.reps, r.before, r.after, r.created ?? '', r.flag ?? ''].join('\t'))].join('\n'),
);
const tally: Record<string, number> = {};
for (const r of rows) tally[`${r.lang} ${r.action}`] = (tally[`${r.lang} ${r.action}`] ?? 0) + 1;
console.log(tally);
console.log(`${apply ? 'APPLIED to' : 'dry run on a copy of'} the database. Report → ${file}`);
