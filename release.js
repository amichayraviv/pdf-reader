#!/usr/bin/env node
// פרסום גרסה חדשה: npm run release 1.1.1
//
// הסדר כאן חשוב — GitHub דוחה יצירת release מפורסם אם ה-tag עוד לא קיים
// (422 Unprocessable Entity), ולכן ה-tag נדחף לפני שקוראים ל-electron-builder.

const { execSync } = require('child_process');
const fs = require('fs');

const run = (cmd, opts = {}) => execSync(cmd, { stdio: 'inherit', ...opts });
const out = (cmd) => execSync(cmd, { encoding: 'utf8' }).trim();
const die = (msg) => { console.error(`\n✗ ${msg}\n`); process.exit(1); };

const version = process.argv[2];
if (!/^\d+\.\d+\.\d+$/.test(version || '')) {
  die('שימוש: npm run release 1.1.1');
}

if (out('git status --porcelain')) {
  die('יש שינויים שלא נשמרו ב-git. לעשות commit או stash לפני פרסום.');
}

const pkgPath = 'package.json';
const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
if (pkg.version === version) die(`הגרסה כבר ${version}. צריך מספר חדש.`);

let token;
try {
  token = out('gh auth token');
} catch {
  die('gh לא מחובר. להריץ: gh auth login');
}

console.log(`\n→ ${pkg.version} → ${version}\n`);

pkg.version = version;
fs.writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`);

run(`git add package.json`);
run(`git commit -m "v${version}"`);
run(`git tag v${version}`);
run(`git push origin main --follow-tags`);   // ה-tag חייב להיות ב-GitHub לפני הפרסום

run('npm run dist -- --publish always', { env: { ...process.env, GH_TOKEN: token } });

console.log(`\n✓ גרסה ${version} פורסמה. מותקנים קיימים יקבלו אותה בבדיקה הבאה.\n`);
