// Compares Books with the reconciled workbook again, reading only: every account sheet's closing balance, the
// trial balance, and the totals the mapping file lists. Run it any time after import-books.js --apply.
//
// Usage (from server/, after `npm run build`):
//   node dist/scripts/check-books.js --org <organization> --workbook <file.xlsx> --map <mapping.json>
//        --locked-through <YYYY-MM-DD> [--export <demo-export.xlsx>]
import { spawnSync } from 'child_process'
import path from 'path'

const run = spawnSync(process.execPath, [path.join(__dirname, 'import-books.js'), ...process.argv.slice(2), '--check'], { stdio: 'inherit' })
process.exit(run.status ?? 1)
