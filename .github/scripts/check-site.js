#!/usr/bin/env node
// Checks that the files the site depends on actually exist and that its data
// blocks are valid. No dependencies; run from the repo root with:
//   node .github/scripts/check-site.js
// Exits with code 1 and a message for each problem found.
//
// It also guards what the privacy page (privacy/index.html) promises: every
// page's footer links to it (and to the accessibility page,
// accessibility/index.html), each of those two pages' contact email appears on
// its own page and nowhere else, and no page loads anything from another
// origin except the Google Maps embed.
// And it keeps every page's Content-Security-Policy strict and exactly as
// expected (see h below), makes sure no script file names an outside address
// (see i), keeps every link in the same tab (see j), and makes sure every page
// still has the referrer policy tag (see k).
//
// The page checks cover every .html, .htm, and .xhtml file GitHub Pages would
// publish (everything outside .github/), and the script and style checks cover
// every .js and .css file there, so a new page or file can't skip them.

const fs = require('fs');
const path = require('path');

const root = process.cwd();
const problems = [];

// Attribute values can be written as name="value", name='value', or name=value.
// attrRegex('href|src', 'g') matches any of them; attrValue(m, i) returns the
// value from match m when the name list is capture group i (then i + 1..i + 3
// hold the three quoting forms).
const ATTR_VALUE = String.raw`\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>\x60]+))`;
function attrRegex(names, flags) {
  return new RegExp(String.raw`\s(${names})${ATTR_VALUE}`, flags);
}
function attrValue(m, i) {
  return m[i + 1] ?? m[i + 2] ?? m[i + 3];
}

function read(file) {
  try {
    return fs.readFileSync(path.join(root, file), 'utf8');
  } catch (err) {
    problems.push(`${file}: cannot read file (${err.code || err.message})`);
    return null;
  }
}

// Turn a site path like "/assets/x.png" or "styles.css" into a repo file path.
// "/" (and any folder) means that folder's index.html.
function resolveSitePath(sitePath, fromFile) {
  const clean = sitePath.split('#')[0].split('?')[0];
  if (clean === '') return null;
  const base = clean.startsWith('/') ? clean.slice(1) : path.join(path.dirname(fromFile), clean);
  const target = base === '' || clean.endsWith('/') ? path.join(base, 'index.html') : base;
  return path.normalize(target);
}

function checkExists(sitePath, fromFile, description) {
  const target = resolveSitePath(sitePath, fromFile);
  if (target === null) return;
  if (!fs.existsSync(path.join(root, target))) {
    problems.push(`${description}: "${sitePath}" does not exist (looked for ${target.split(path.sep).join('/')})`);
  }
}

// a. Every path in PRECACHE (sw.js) must exist
const sw = read('sw.js');
if (sw !== null) {
  const match = sw.match(/const\s+PRECACHE\s*=\s*\[([\s\S]*?)\]\s*;/);
  if (!match) {
    problems.push('sw.js: could not find the PRECACHE array');
  } else {
    const paths = [...match[1].matchAll(/(['"])(.*?)\1/g)].map((m) => m[2]);
    if (paths.length === 0) problems.push('sw.js: PRECACHE array is empty');
    for (const p of paths) checkExists(p, 'sw.js', 'sw.js PRECACHE');
  }
}

// b. manifest.webmanifest must be valid JSON and its icons must exist
const manifestText = read('manifest.webmanifest');
if (manifestText !== null) {
  try {
    const manifest = JSON.parse(manifestText);
    for (const icon of manifest.icons || []) {
      checkExists(icon.src, 'manifest.webmanifest', 'manifest.webmanifest icon');
    }
  } catch (err) {
    problems.push(`manifest.webmanifest: not valid JSON (${err.message})`);
  }
}

// c. The JSON-LD block in index.html must be valid JSON
const indexHtml = read('index.html');
if (indexHtml !== null) {
  const blocks = [...indexHtml.matchAll(/<script[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g)];
  if (blocks.length === 0) problems.push('index.html: no JSON-LD block found');
  blocks.forEach((b, i) => {
    try {
      JSON.parse(b[1]);
    } catch (err) {
      problems.push(`index.html: JSON-LD block ${i + 1} is not valid JSON (${err.message})`);
    }
  });
}

// All files in the repo (skipping .git, node_modules, and .lighthouseci, where
// a local Lighthouse CI run saves its reports). "served" is the part GitHub
// Pages publishes: everything outside .github/. Pages are the served .html,
// .htm, and .xhtml files; a page that isn't one of the four known ones fails
// the Content-Security-Policy check (h) until it is added there on purpose.
const SKIP_DIRS = new Set(['.git', 'node_modules', '.lighthouseci']);
function walk(dir) {
  const out = [];
  for (const entry of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const rel = dir === '.' ? entry.name : `${dir}/${entry.name}`;
    if (entry.isDirectory()) out.push(...walk(rel));
    else out.push(rel);
  }
  return out;
}
const allFiles = walk('.');
const served = allFiles.filter((f) => !f.startsWith('.github/'));
const pages = served.filter((f) => /\.(html?|xhtml)$/i.test(f));
const PRIVACY_PAGE = 'privacy/index.html';
const MAPS_EMBED = 'https://www.google.com/maps/embed';

// d. Local files referenced by href or src in the pages must exist
for (const file of pages) {
  const html = file === 'index.html' ? indexHtml : read(file);
  if (html === null) continue;
  for (const m of html.matchAll(attrRegex('href|src', 'g'))) {
    const ref = attrValue(m, 1).trim();
    if (ref === '' || ref.startsWith('#')) continue;
    if (/^[a-z][a-z0-9+.-]*:/i.test(ref) || ref.startsWith('//')) continue; // https:, tel:, mailto:, etc.
    checkExists(ref, file, `${file} reference`);
  }
}

// e. Every page's footer links to the privacy page and the accessibility page.
// On each of those two pages, its own footer entry is plain text instead of a
// link: <span aria-current="page">Privacy</span> (or Accessibility).
const ACCESSIBILITY_PAGE = 'accessibility/index.html';
const FOOTER_PAGES = [
  { file: PRIVACY_PAGE, href: '/privacy/', label: 'Privacy' },
  { file: ACCESSIBILITY_PAGE, href: '/accessibility/', label: 'Accessibility' },
];
for (const fp of FOOTER_PAGES) {
  if (!pages.includes(fp.file)) problems.push(`${fp.file}: the ${fp.label.toLowerCase()} page is missing`);
}
for (const file of pages) {
  const html = file === 'index.html' ? indexHtml : read(file);
  if (html === null) continue;
  // Drop HTML comments first, so a link that only exists inside <!-- ... -->
  // (or a commented-out </footer>) can't satisfy or cut short the checks below
  const footer = html.replace(/<!--[\s\S]*?-->/g, '').match(/<footer[\s>][\s\S]*?<\/footer>/);
  if (!footer) {
    problems.push(`${file}: no <footer> found, so there are no links to the privacy and accessibility pages`);
    continue;
  }
  for (const fp of FOOTER_PAGES) {
    const linksHere = footer[0].includes(`href="${fp.href}"`);
    if (file === fp.file) {
      if (!footer[0].includes(`<span aria-current="page">${fp.label}</span>`)) problems.push(`${file}: the footer should show "${fp.label}" as plain text: <span aria-current="page">${fp.label}</span>`);
      if (linksHere) problems.push(`${file}: the footer should not link to the page itself (href="${fp.href}")`);
    } else if (!linksHere) {
      problems.push(`${file}: the footer must link to the ${fp.label.toLowerCase()} page (href="${fp.href}")`);
    }
  }
}

// f. Each contact email appears on its own page only: the privacy address on
// the privacy page, the accessibility address on the accessibility page. Each
// address is the page's name, an @, and CONTACT_DOMAIN (compared in lower
// case). Each of those pages must have exactly one mailto: link, to exactly
// that page's address and nothing more (right name, so the two can't be
// swapped; right domain, so a typo or another domain can't slip in; one
// recipient and no "?..." part, which could add more). The same address must
// be shown in the page's text, since people copy it as often as they click
// it, and no other email address may be shown there. No other file in the
// repo may contain a mailto: link or either address. The full addresses are
// built from the name and the domain, never written out here, so this script
// is held to the same rule as every other file.
const CONTACT_DOMAIN = 'motetechnologygroup.com';
const CONTACT_PAGES = [
  { file: PRIVACY_PAGE, name: 'privacy' },
  { file: ACCESSIBILITY_PAGE, name: 'accessibility' },
];
const contacts = CONTACT_PAGES.map((cp) => ({ ...cp, email: `${cp.name}@${CONTACT_DOMAIN}` }));
// For messages: name one of the two contact addresses without printing it
const describeEmail = (email) => {
  const known = contacts.find((c) => c.email === email);
  return known ? `the ${known.name} address` : email;
};
// HTML can write any character as a numbered reference (&#64; or &#x40; is @,
// &#109; is m). Read those as the characters they stand for, so an address or
// a mailto: link can't hide from the scans below.
const decodeRefs = (text) => text
  .replace(/&#(x[0-9a-f]+|[0-9]+);?/gi, (whole, n) => {
    const code = /^x/i.test(n) ? parseInt(n.slice(1), 16) : parseInt(n, 10);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  })
  .replace(/&commat;/gi, '@');
for (const cp of contacts) {
  const raw = read(cp.file);
  if (raw === null) continue;
  const html = decodeRefs(raw);
  // Every mailto: in the file, comments included, with everything after the
  // colon, so extra recipients and a "?cc=..." part are seen too
  const links = [...html.matchAll(/mailto:([^"'\s<>]*)/gi)].map((m) => m[1].toLowerCase());
  if (links.length !== 1) {
    problems.push(`${cp.file}: expected exactly one contact email link (mailto:), found ${links.length}`);
  }
  // The page's text: comments and tags (with their attributes) removed
  const pageText = html.replace(/<!--[\s\S]*?-->/g, '').replace(/<[^>]*>/g, ' ').toLowerCase();
  const shown = [...new Set(pageText.match(/[a-z0-9._%+-]+@[a-z0-9.-]*[a-z0-9]/g) || [])];
  for (const link of links) {
    if (link.includes('?')) {
      problems.push(`${cp.file}: the contact email link must be the address alone, with no "?..." part after it (a ?cc= or ?to= there adds recipients)`);
    }
    const email = link.split('?')[0];
    if (/[,;]|%2c|%3b/.test(email)) {
      problems.push(`${cp.file}: the contact email link must have exactly one recipient, the ${cp.name} address`);
      continue;
    }
    const at = email.lastIndexOf('@');
    const name = at === -1 ? email : email.slice(0, at);
    const domain = at === -1 ? '' : email.slice(at + 1);
    if (name !== cp.name) {
      problems.push(`${cp.file}: the contact email must be the ${cp.name} address (${cp.name}@...); found ${name}@...`);
    }
    if (domain !== CONTACT_DOMAIN) {
      problems.push(`${cp.file}: the contact email must be on the ${CONTACT_DOMAIN} domain; found ${domain || 'no domain'}`);
    }
    if (!shown.includes(email)) {
      problems.push(`${cp.file}: the email address shown in the page's text must match the mailto: link exactly; the text shows ${shown.map(describeEmail).join(', ') || 'no email address'}`);
    }
  }
  const others = shown.filter((e) => e !== cp.email);
  if (others.length > 0) {
    problems.push(`${cp.file}: the page's text shows another email address (${others.map(describeEmail).join(', ')}); only the ${cp.name} address may appear on this page`);
  }
}
// Every file in the repo is scanned (.github/ included), whatever its name or
// extension, except images, fonts, and other files that aren't text
const NOT_TEXT = /\.(png|jpe?g|webp|gif|avif|ico|woff2?|ttf|otf|pdf|zip|gz)$/i;
for (const file of allFiles) {
  if (NOT_TEXT.test(file)) continue;
  const text = read(file);
  if (text === null) continue;
  const lower = decodeRefs(text).toLowerCase();
  // This script mentions mailto: itself, but it gets no pass on the addresses
  if (lower.includes('mailto:') && file !== '.github/scripts/check-site.js' && !contacts.some((c) => c.file === file)) {
    problems.push(`${file}: contains a mailto: link; contact emails may appear only on ${PRIVACY_PAGE} (privacy) and ${ACCESSIBILITY_PAGE} (accessibility)`);
  }
  for (const c of contacts) {
    if (c.file !== file && lower.includes(c.email)) problems.push(`${file}: contains the ${c.name} contact email; it may appear only on ${c.file}`);
  }
}

// g. Nothing loads from another origin except the Google Maps embed
function isExternal(url) {
  return /^(?:https?:)?\/\//i.test(url.trim());
}
function checkNotExternal(url, file, what) {
  if (isExternal(url)) {
    problems.push(`${file}: ${what} loads from another origin (${url.trim().slice(0, 80)}); only the Google Maps embed (${MAPS_EMBED}) is allowed`);
  }
}
// h. Every page's Content-Security-Policy stays strict. Sources may only be
// 'self', 'none', or the Google Maps embed (in frame-src): no wildcards, no
// whole schemes (https:, data:, blob:), no keywords containing "unsafe"
// ('unsafe-inline', 'wasm-unsafe-eval', ...), no other hosts, and no directive
// set twice. A few directives must be present with exactly these values on
// every page (CSP_REQUIRED), plus each page's own set (CSP_PAGE_REQUIRED), so
// the stricter policies can't quietly loosen later:
// - every page: frame-src is exactly the Maps embed (homepage) or 'none'
//   (connect-src stays 'self': with 'none', Lighthouse can't download
//   robots.txt, because Chrome applies the page's connect-src to that request)
// - homepage and 404 page: they load app.js, which registers the service
//   worker through the Trusted Types policy named marvins-sw
// - privacy and accessibility pages: they run no script at all
//
// On top of those rules, each page's WHOLE policy must match CSP_EXPECTED
// below: the same directives with the same sources, in any order. A missing,
// extra, misspelled, or changed directive or source fails, so does a page that
// has no entry here, and so does a second policy tag. The tag must be a real
// one (not inside an HTML comment) inside <head>, with nothing before it there
// except other <meta> tags: browsers ignore a policy tag outside <head>, and a
// policy doesn't cover what was loaded before it.
// To change a page's policy on purpose, change the page and its entry here
// together (and README "Stricter policies per page"). Each entry is a copy of
// the page's content="..." value.
const CSP_EXPECTED = {
  'index.html': "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; connect-src 'self'; frame-src https://www.google.com/maps/embed; worker-src 'self'; manifest-src 'self'; object-src 'none'; base-uri 'self'; form-action 'none'; require-trusted-types-for 'script'; trusted-types marvins-sw; upgrade-insecure-requests",
  '404.html': "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; connect-src 'self'; frame-src 'none'; worker-src 'self'; manifest-src 'self'; object-src 'none'; base-uri 'self'; form-action 'none'; require-trusted-types-for 'script'; trusted-types marvins-sw; upgrade-insecure-requests",
  [PRIVACY_PAGE]: "default-src 'self'; script-src 'none'; style-src 'self'; img-src 'self'; font-src 'self'; connect-src 'self'; frame-src 'none'; worker-src 'none'; manifest-src 'self'; object-src 'none'; base-uri 'self'; form-action 'none'; upgrade-insecure-requests",
  [ACCESSIBILITY_PAGE]: "default-src 'self'; script-src 'none'; style-src 'self'; img-src 'self'; font-src 'self'; connect-src 'self'; frame-src 'none'; worker-src 'none'; manifest-src 'self'; object-src 'none'; base-uri 'self'; form-action 'none'; upgrade-insecure-requests",
};
// Splits a policy into its directives: name -> list of sources. Browsers use
// only the first copy of a repeated directive, so this does too.
function parsePolicy(policy) {
  const directives = new Map();
  for (const part of policy.split(';')) {
    const tokens = part.trim().split(/\s+/).filter(Boolean);
    if (tokens.length === 0) continue;
    const name = tokens[0].toLowerCase();
    if (!directives.has(name)) directives.set(name, tokens.slice(1));
  }
  return directives;
}
const sameSources = (a, b) => [...new Set(a)].sort().join(' ') === [...new Set(b)].sort().join(' ');
const CSP_REQUIRED = { 'object-src': "'none'", 'base-uri': "'self'", 'form-action': "'none'" };
const CSP_TRUSTED_TYPES = { 'require-trusted-types-for': "'script'", 'trusted-types': 'marvins-sw' };
const CSP_NO_SCRIPT = { 'script-src': "'none'", 'worker-src': "'none'" };
const CSP_PAGE_REQUIRED = {
  'index.html': { 'frame-src': MAPS_EMBED, ...CSP_TRUSTED_TYPES },
  '404.html': { 'frame-src': "'none'", ...CSP_TRUSTED_TYPES },
  [PRIVACY_PAGE]: { 'frame-src': "'none'", ...CSP_NO_SCRIPT },
  'accessibility/index.html': { 'frame-src': "'none'", ...CSP_NO_SCRIPT },
};
const CSP_OTHER_PAGE_REQUIRED = { 'frame-src': "'none'" }; // any page not listed above
const CSP_NOT_SOURCES = new Set(['sandbox', 'require-trusted-types-for', 'trusted-types', 'webrtc']);
function parseAttributes(tagBody) {
  const attrs = {};
  for (const m of tagBody.matchAll(/\s([^\s"'=<>/\x60]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>\x60]+)))?/g)) {
    const name = m[1].toLowerCase();
    if (!(name in attrs)) attrs[name] = m[2] ?? m[3] ?? m[4] ?? '';
  }
  return attrs;
}
const META_TAG = /<meta\b((?:[^>"']|"[^"]*"|'[^']*')*)>/gi;
// A page without its HTML comments (an unclosed one hides everything after it)
const withoutComments = (html) => html.replace(/<!--[\s\S]*?(?:-->|$)/g, '');
// Where a <meta> tag sits in a page whose comments are already removed, given
// the tag's position: 'ok' when it is inside <head> with nothing before it
// there except other <meta> tags, 'outside' when it isn't inside <head>, and
// 'late' when something else in <head> comes first (stray text before it would
// end <head> early and leave the tag in <body>)
function metaPlacement(live, index) {
  const headOpen = live.match(/<head\b[^>]*>/i);
  const headClose = live.search(/<\/head\s*>/i);
  const headStart = headOpen ? headOpen.index + headOpen[0].length : -1;
  if (headStart === -1 || headClose === -1 || index < headStart || index > headClose) return 'outside';
  return live.slice(headStart, index).replace(META_TAG, '').trim() === '' ? 'ok' : 'late';
}
function checkCsp(html, file) {
  // Comments are removed first, so a policy tag inside <!-- ... --> doesn't
  // count
  const live = withoutComments(html);
  const tags = [];
  for (const m of live.matchAll(META_TAG)) {
    const attrs = parseAttributes(m[1]);
    if ((attrs['http-equiv'] || '').trim().toLowerCase() === 'content-security-policy') tags.push({ index: m.index, content: attrs.content || '' });
  }
  if (tags.length === 0) {
    problems.push(`${file}: no Content-Security-Policy meta tag (one inside an HTML comment doesn't count)`);
    return;
  }
  if (tags.length > 1) {
    problems.push(`${file}: found ${tags.length} Content-Security-Policy meta tags; a page must have exactly one`);
  }
  // Where the tag is: inside <head>, after nothing but other <meta> tags
  for (const tag of tags) {
    const placement = metaPlacement(live, tag.index);
    if (placement === 'outside') {
      problems.push(`${file}: the Content-Security-Policy meta tag must be inside <head>; browsers ignore one anywhere else`);
    } else if (placement === 'late') {
      problems.push(`${file}: the Content-Security-Policy meta tag must come before everything in <head> except other <meta> tags, so it covers every file the page loads`);
    }
  }
  const policies = tags.map((t) => t.content);
  const required = { ...CSP_REQUIRED, ...(CSP_PAGE_REQUIRED[file] || CSP_OTHER_PAGE_REQUIRED) };
  const satisfied = new Set();
  const wrongValue = {};
  for (const policy of policies) {
    const seen = new Set();
    for (const part of policy.split(';')) {
      const tokens = part.trim().split(/\s+/).filter(Boolean);
      if (tokens.length === 0) continue;
      const name = tokens[0].toLowerCase();
      const sources = tokens.slice(1);
      if (seen.has(name)) {
        problems.push(`${file}: the Content-Security-Policy sets ${name} twice; browsers ignore the second one, so remove it`);
        continue;
      }
      seen.add(name);
      if (name in required) {
        const value = sources.join(' ');
        if (value.toLowerCase() === required[name].toLowerCase()) satisfied.add(name);
        else wrongValue[name] = value || '(empty)';
      }
      if (CSP_NOT_SOURCES.has(name)) continue;
      for (const s of sources) {
        const where = `in ${name}`;
        if (s.includes('*')) {
          problems.push(`${file}: the Content-Security-Policy allows a wildcard (${s} ${where}); only 'self', 'none', and the Google Maps embed are allowed`);
        } else if (/^[a-z][a-z0-9+.-]*:$/i.test(s)) {
          problems.push(`${file}: the Content-Security-Policy allows a whole scheme (${s} ${where}), which lets in any address that uses it; only 'self', 'none', and the Google Maps embed are allowed`);
        } else if (/^'.*unsafe.*'$/i.test(s)) {
          problems.push(`${file}: the Content-Security-Policy uses ${s} (${where}), which switches off its protection against inline or injected code; put code in app.js and styling in styles.css instead`);
        } else if (s.includes('//')) {
          if (!s.startsWith(MAPS_EMBED)) problems.push(`${file}: the Content-Security-Policy allows another origin (${s}); only ${MAPS_EMBED} is allowed`);
          else if (name !== 'frame-src') problems.push(`${file}: the Content-Security-Policy allows the Google Maps embed ${where}; it belongs in frame-src only`);
        } else if (!/^'(self|none)'$/i.test(s)) {
          problems.push(`${file}: the Content-Security-Policy allows ${s} (${where}); only 'self', 'none', and the Google Maps embed are allowed`);
        }
      }
    }
  }
  const reported = new Set(); // directives already named in a message below
  for (const [name, value] of Object.entries(required)) {
    if (satisfied.has(name)) continue;
    reported.add(name);
    if (name in wrongValue) problems.push(`${file}: the Content-Security-Policy has ${name} ${wrongValue[name]}; it must be exactly ${name} ${value}`);
    else problems.push(`${file}: the Content-Security-Policy is missing ${name} ${value}`);
  }
  // The whole policy against the page's entry in CSP_EXPECTED
  if (!(file in CSP_EXPECTED)) {
    problems.push(`${file}: check-site.js has no expected Content-Security-Policy for this page; add the page to CSP_EXPECTED on purpose (and to the HTML validation, link check, and Lighthouse page lists)`);
    return;
  }
  const expected = parsePolicy(CSP_EXPECTED[file]);
  const actual = parsePolicy(policies[0]);
  const show = (name, sources) => [name, ...sources].join(' ');
  for (const [name, sources] of expected) {
    if (reported.has(name)) continue;
    if (!actual.has(name)) {
      problems.push(`${file}: the Content-Security-Policy is missing ${show(name, sources)}; the whole policy must match this page's entry in CSP_EXPECTED (check-site.js)`);
    } else if (!sameSources(actual.get(name), sources)) {
      problems.push(`${file}: the Content-Security-Policy has ${show(name, actual.get(name))}; this page's entry in CSP_EXPECTED (check-site.js) has ${show(name, sources)}`);
    }
  }
  for (const [name, sources] of actual) {
    if (!expected.has(name)) {
      problems.push(`${file}: the Content-Security-Policy has a directive that isn't expected on this page (${show(name, sources)}); check its spelling, or add it to CSP_EXPECTED (check-site.js) on purpose`);
    }
  }
}

// k. Every page keeps its referrer policy tag, written exactly as
//   <meta name="referrer" content="strict-origin-when-cross-origin">
// With that policy, another site a visitor goes to from here (or the Google
// map) is told only this site's address, never which page they were on, and
// nothing at all when the other address is plain http. The privacy page's "including
// that you came from this site" depends on it: a looser value such as
// unsafe-url or no-referrer-when-downgrade would also send the page's path.
// So each page must have exactly one such tag, counted over the whole page
// outside HTML comments (a second one could change the policy), with exactly
// that content value, placed like the Content-Security-Policy tag: inside
// <head>, with nothing before it there except other <meta> tags, so it is
// already in force for every request the page makes.
const REFERRER_POLICY = 'strict-origin-when-cross-origin';
function checkReferrer(html, file) {
  const live = withoutComments(html);
  const tags = [];
  for (const m of live.matchAll(META_TAG)) {
    const attrs = parseAttributes(m[1]);
    if ((attrs.name || '').trim().toLowerCase() === 'referrer') tags.push({ index: m.index, content: attrs.content });
  }
  const wanted = `<meta name="referrer" content="${REFERRER_POLICY}">`;
  if (tags.length === 0) {
    problems.push(`${file}: no referrer policy meta tag; every page needs ${wanted} (one inside an HTML comment doesn't count)`);
    return;
  }
  if (tags.length > 1) {
    problems.push(`${file}: found ${tags.length} referrer policy meta tags; a page must have exactly one, ${wanted}`);
  }
  for (const tag of tags) {
    if (tag.content !== REFERRER_POLICY) {
      problems.push(`${file}: the referrer policy meta tag has ${tag.content === undefined ? 'no content value' : `content="${tag.content}"`}; it must be exactly content="${REFERRER_POLICY}" (the privacy page's promise about what other sites are told depends on it)`);
    }
    const placement = metaPlacement(live, tag.index);
    if (placement === 'outside') {
      problems.push(`${file}: the referrer policy meta tag must be inside <head>, like the Content-Security-Policy tag`);
    } else if (placement === 'late') {
      problems.push(`${file}: the referrer policy meta tag must come before everything in <head> except other <meta> tags, so it is in force for every request the page makes`);
    }
  }
}

const LOADING_REL =/(^|\s)(stylesheet|icon|apple-touch-icon|mask-icon|manifest|preload|prefetch|modulepreload|preconnect|dns-prefetch|prerender)(\s|$)/i;
for (const file of pages) {
  const html = file === 'index.html' ? indexHtml : read(file);
  if (html === null) continue;
  // Elements that load a file: src, srcset, poster, data (<object>)
  for (const m of html.matchAll(attrRegex('src|srcset|poster|data', 'gi'))) {
    const value = attrValue(m, 1);
    const urls = m[1].toLowerCase() === 'srcset' ? value.split(',').map((c) => c.trim().split(/\s+/)[0]) : [value];
    for (const u of urls) checkNotExternal(u, file, `<... ${m[1]}=...>`);
  }
  // <link> tags that load something (canonical, alternate, etc. only describe the page)
  for (const m of html.matchAll(/<link\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi)) {
    const relMatch = m[0].match(attrRegex('rel', 'i'));
    const hrefMatch = m[0].match(attrRegex('href', 'i'));
    const rel = relMatch ? attrValue(relMatch, 1) : '';
    const href = hrefMatch ? attrValue(hrefMatch, 1) : undefined;
    if (href !== undefined && LOADING_REL.test(rel)) checkNotExternal(href, file, `<link rel="${rel}">`);
  }
  // The map's address is loaded by app.js; it must be the Google Maps embed
  for (const m of html.matchAll(attrRegex('data-map-src', 'gi'))) {
    if (!attrValue(m, 1).trim().startsWith(MAPS_EMBED)) problems.push(`${file}: data-map-src must start with ${MAPS_EMBED}`);
  }
  checkCsp(html, file);
  checkReferrer(html, file);
}
// Every style sheet GitHub Pages would publish (styles.css today)
for (const file of served.filter((f) => /\.css$/i.test(f))) {
  const css = read(file);
  if (css === null) continue;
  for (const m of css.matchAll(/url\(\s*['"]?\s*((?:https?:)?\/\/[^)'"\s]+)/gi)) {
    problems.push(`${file}: url() loads from another origin (${m[1]})`);
  }
  for (const m of css.matchAll(/@import\s+(?:url\()?\s*['"]?\s*((?:https?:)?\/\/[^)'"\s;]+)/gi)) {
    problems.push(`${file}: @import loads from another origin (${m[1]})`);
  }
}

// i. No script file GitHub Pages would publish (app.js and sw.js today, and
// any .js or .mjs file added later) names an outside address except the
// Google Maps embed. Every line is scanned, comments included, so nothing can
// hide in a string that looks like a comment. In a comment, write an address
// without https://.
for (const file of served.filter((f) => /\.m?js$/i.test(f))) {
  const text = read(file);
  if (text === null) continue;
  text.split('\n').forEach((line, i) => {
    const found = [...line.matchAll(/https?:\/\/[^\s'"\x60)]*/gi), ...line.matchAll(/['"\x60](\/\/[^\s'"\x60)]*)/g)];
    for (const m of found) {
      const url = m[1] ?? m[0];
      if (!url.startsWith(MAPS_EMBED)) {
        problems.push(`${file}: line ${i + 1} names another origin (${url.slice(0, 80)}); only the Google Maps embed (${MAPS_EMBED}) is allowed, even in comments`);
      }
    }
  });
}

// j. Links open in the same tab, on purpose: a new tab or window is easy to
// miss (especially with a screen reader or on a phone) and breaks the Back
// button (see AGENTS.md). So no page may use target="_blank" in any quoting
// or case, on any tag (<a>, <area>, <base>, ...), comments included. Any
// other target except _self, _parent, and _top names a window, which also
// opens a new tab, so those fail too.
const SAME_TAB_TARGETS = new Set(['', '_self', '_parent', '_top']);
for (const file of pages) {
  const html = file === 'index.html' ? indexHtml : read(file);
  if (html === null) continue;
  for (const m of html.matchAll(attrRegex('target', 'gi'))) {
    const target = attrValue(m, 1).trim().toLowerCase();
    if (!SAME_TAB_TARGETS.has(target)) {
      problems.push(`${file}: found target="${attrValue(m, 1).trim()}", which opens a new tab or window; the site keeps every link in the same tab on purpose (see AGENTS.md), so remove the target attribute`);
    }
  }
}

if (problems.length > 0) {
  console.error(`Site file check FAILED (${problems.length} problem${problems.length === 1 ? '' : 's'}):`);
  for (const p of problems) console.error(`  - ${p}`);
  process.exit(1);
}
console.log('Site file check passed: PRECACHE files, manifest, JSON-LD, local references, privacy and accessibility footer links, contact emails, outside requests, each page\'s whole Content-Security-Policy, outside addresses in script files, same-tab links, and each page\'s referrer policy tag are all fine.');
