import { readFileSync } from 'node:fs';

// Input is a GitHub CLI issue export, newest updates first.
const rows = JSON.parse(readFileSync(0, 'utf8'));
if (!Array.isArray(rows)) throw Error('Expected an array of GitHub issues');
const seen = new Set();
const counts = {blocked: 0, completed: 0, repeated: 0};
let ambiguous = 0;
for (const row of rows.slice().sort((a,b) => Date.parse(b.updatedAt)-Date.parse(a.updatedAt))) {
  const login = row.author?.login?.toLowerCase();
  if (!login || login === 'hemanthkunta' || row.author.is_bot ||
      login.endsWith('[bot]') || login.startsWith('app/') ||
      !row.title?.startsWith('[Twine pilot]') || seen.has(login)) continue;
  seen.add(login);
  const choices = [...(row.body ?? '').matchAll(/^Result:[ \t]*(blocked|completed|repeated)[ \t]*\r?$/gmi)];
  if (choices.length !== 1) { ambiguous++; continue; }
  counts[choices[0][1].toLowerCase()]++;
}
console.log(JSON.stringify({selfReportedAccounts: counts, ambiguous, atExportLimit: rows.length >= 1000}, null, 2));
