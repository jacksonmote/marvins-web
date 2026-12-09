#!/usr/bin/env node
// Checks that every Lighthouse report from the collect steps ran with the
// settings the Lighthouse workflow means to pass. Scores stay at 100 whether or
// not a setting took effect, so without this a dropped setting goes unnoticed
// (any --collect.settings.* flag replaces lighthouserc.json's whole settings
// block, see README "Lighthouse"). No dependencies; run from the repo root
// after lhci collect, with the form factor the reports should have:
//   node .github/scripts/check-lighthouse-settings.js mobile
//   node .github/scripts/check-lighthouse-settings.js desktop
// Exits with code 1 and a message for each report and setting that is wrong.
//
// Every report must have:
// - disableFullPageScreenshot true (the full-page screenshot loads the map),
// - formFactor equal to the argument,
// - skipAudits exactly ["is-crawlable"] for /404.html, and none for the others.

const fs = require('fs');
const path = require('path');

const formFactor = process.argv[2];
if (formFactor !== 'mobile' && formFactor !== 'desktop') {
  console.error('Usage: node .github/scripts/check-lighthouse-settings.js mobile|desktop');
  process.exit(1);
}

const dir = path.join(process.cwd(), '.lighthouseci');
const files = fs.existsSync(dir)
  ? fs.readdirSync(dir).filter((f) => /^lhr-.*\.json$/.test(f)).sort()
  : [];
const problems = [];
if (files.length === 0) problems.push('no reports (.lighthouseci/lhr-*.json) found; run lhci collect first');

for (const file of files) {
  let lhr;
  try {
    lhr = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
  } catch (e) {
    problems.push(`${file}: not valid JSON (${e.message})`);
    continue;
  }
  const settings = lhr.configSettings || {};
  let page = lhr.requestedUrl;
  try { page = new URL(lhr.requestedUrl).pathname; } catch (e) { /* keep as is */ }
  const where = `${file} (${page})`;

  if (settings.disableFullPageScreenshot !== true) {
    problems.push(`${where}: disableFullPageScreenshot is ${JSON.stringify(settings.disableFullPageScreenshot)}, expected true`);
  }
  if (settings.formFactor !== formFactor) {
    problems.push(`${where}: formFactor is ${JSON.stringify(settings.formFactor)}, expected "${formFactor}"`);
  }
  const skip = settings.skipAudits;
  if (page === '/404.html') {
    if (!Array.isArray(skip) || skip.length !== 1 || skip[0] !== 'is-crawlable') {
      problems.push(`${where}: skipAudits is ${JSON.stringify(skip)}, expected ["is-crawlable"]`);
    }
  } else if (skip != null && !(Array.isArray(skip) && skip.length === 0)) {
    problems.push(`${where}: skipAudits is ${JSON.stringify(skip)}, expected none`);
  }
}

if (problems.length) {
  console.error(`Lighthouse settings check FAILED (${problems.length} problem${problems.length === 1 ? '' : 's'}):`);
  for (const p of problems) console.error(`  - ${p}`);
  process.exit(1);
}
console.log(`Lighthouse settings check passed: ${files.length} ${formFactor} reports, each with disableFullPageScreenshot true, formFactor ${formFactor}, and skipAudits only on /404.html (is-crawlable).`);
