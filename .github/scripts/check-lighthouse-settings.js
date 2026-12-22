#!/usr/bin/env node
// Checks that every Lighthouse report from the collect steps ran with the
// settings the Lighthouse workflow means to pass. Scores stay at 100 whether or
// not a setting took effect, so without this a dropped setting goes unnoticed
// (any --collect.settings.* flag replaces lighthouserc.json's whole settings
// block, see README "Lighthouse"). No dependencies; run from the repo root
// after lhci collect, with the form factor the reports should have:
//   node .github/scripts/check-lighthouse-settings.js mobile
//   node .github/scripts/check-lighthouse-settings.js desktop
// Exits with code 1 and a message for each report and setting that is wrong,
// and for each page that is missing, extra, or has the wrong number of reports.
//
// Every report must have:
// - disableFullPageScreenshot true (the full-page screenshot loads the map),
// - formFactor equal to the argument,
// - skipAudits exactly ["is-crawlable"] for /404.html, and none for the others.
//
// And the reports must cover exactly the pages in PAGES below, RUNS reports
// for each, and nothing else. Without this, a collect command that lost
// --additive (each collect deletes the earlier reports unless it has it) or a
// --url would leave fewer pages, and the settings and score checks would still
// pass on what's left. Change PAGES and RUNS together with the --url lists in
// lighthouse.yml and numberOfRuns in lighthouserc.json.

const fs = require('fs');
const path = require('path');

const PAGES = ['/', '/privacy/', '/accessibility/', '/404.html'];
const RUNS = 3;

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
const counts = new Map(); // page -> number of reports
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
  // The page is the address without the local server's "http://localhost:port".
  // Anything else (another site, or a query string) is kept whole, so it shows
  // up below as a page that isn't expected.
  let page = String(lhr.requestedUrl);
  try {
    const url = new URL(lhr.requestedUrl);
    if (url.protocol === 'http:' && url.hostname === 'localhost' && !url.search && !url.hash) page = url.pathname;
  } catch (e) { /* keep as is */ }
  const where = `${file} (${page})`;
  counts.set(page, (counts.get(page) || 0) + 1);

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

// Coverage: every expected page, RUNS times each, and no other page
if (files.length > 0) {
  for (const page of PAGES) {
    const n = counts.get(page) || 0;
    if (n < RUNS) problems.push(`${page}: found ${n} report${n === 1 ? '' : 's'}, expected ${RUNS}; ${n === 0 ? 'this page was not tested (is its --url missing, or did a later collect command run without --additive?)' : 'some runs are missing'}`);
    else if (n > RUNS) problems.push(`${page}: found ${n} reports, expected ${RUNS}; this page was collected more than once`);
  }
  for (const [page, n] of counts) {
    if (!PAGES.includes(page)) problems.push(`${page}: found ${n} report${n === 1 ? '' : 's'} for a page that isn't expected; the pages are ${PAGES.join(', ')}`);
  }
}

if (problems.length) {
  console.error(`Lighthouse settings check FAILED (${problems.length} problem${problems.length === 1 ? '' : 's'}):`);
  for (const p of problems) console.error(`  - ${p}`);
  process.exit(1);
}
console.log(`Lighthouse settings check passed: ${files.length} ${formFactor} reports (${RUNS} each for ${PAGES.join(', ')} and no others), each with disableFullPageScreenshot true, formFactor ${formFactor}, and skipAudits only on /404.html (is-crawlable).`);
