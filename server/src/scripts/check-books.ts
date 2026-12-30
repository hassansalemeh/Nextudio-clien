// Compares Books with the export of the demo again, reading only: the postings, every account balance and the
// totals per supplier and per partner of the export. Run it any time after import-books.js --apply.
//
// Usage (from server/, after `npm run build`):
//   node dist/scripts/check-books.js --org <organization> --export <export.xlsx>
//        --locked-through <YYYY-MM-DD> [--label <name>]
import { spawnSync } from 'child_process'
import path from 'path'

const run = spawnSync(process.execPath, [path.join(__dirname, 'import-books.js'), ...process.argv.slice(2), '--check'], { stdio: 'inherit' })
process.exit(run.status ?? 1)
