#!/usr/bin/env node
// Fails when the leap second table of src/app/time.ts is about to run out, so that somebody updates it.
//   node scripts/leap-table-check.mjs [YYYY-MM-DD]     (the day to check for; default: today)
// Run weekly by .github/workflows/leap-table.yml, never by CI or a deploy: it depends on the date.
// IERS Bulletin C comes out every January and July, about six months before the date it is about, so with this many
// days left the next one has been out for weeks.
import { LEAP_TABLE_VALID_UNTIL_MS } from '../src/app/time.ts'; // (Node 22.18+ reads TypeScript)

const MIN_DAYS = 120;
const DAY_MS = 86_400_000;
const arg = process.argv[2];
const now = arg === undefined ? Date.now() : Date.parse(`${arg}T00:00:00Z`);
const real = Number.isFinite(now) && (arg === undefined || new Date(now).toISOString().startsWith(`${arg}T`)); // (no 31 February)
if (!real || !Number.isFinite(LEAP_TABLE_VALID_UNTIL_MS)) {
  console.error(`Usage: node scripts/leap-table-check.mjs [YYYY-MM-DD] (got ${arg}; the table ends at ${LEAP_TABLE_VALID_UNTIL_MS})`);
  process.exit(2);
}
const until = new Date(LEAP_TABLE_VALID_UNTIL_MS).toISOString().slice(0, 10);
const days = Math.floor((LEAP_TABLE_VALID_UNTIL_MS - now) / DAY_MS);
if (days < MIN_DAYS) {
  const message = `The leap second table is known complete only until ${until} (${days < 0 ? `${-days} days ago` : `${days} days left, fewer than ${MIN_DAYS}`}). `
    + 'Read https://hpiers.obspm.fr/iers/bul/bulc/bulletinc.dat and update LEAP_TABLE_VALID_UNTIL_MS in src/app/time.ts '
    + '(and LEAP_SECONDS there, if it announces a leap second).';
  console.error(process.env.GITHUB_ACTIONS ? `::error file=src/app/time.ts::${message}` : message);
  process.exit(1);
}
console.log(`The leap second table is known complete until ${until}: ${days} days left (it is due for an update below ${MIN_DAYS}).`);
