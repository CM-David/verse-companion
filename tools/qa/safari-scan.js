// Static scan of the web app for features that are missing or newer than Safari 15.4-16,
// or that need a secure context (the app is served over plain http on the home network).
const fs = require('fs'), path = require('path');
const root = process.argv[2];
const JS = [
  [/\(\?<[=!]/, 'regex lookbehind (Safari 16.4+)'],
  [/\bObject\.groupBy|\bMap\.groupBy/, 'groupBy (17.4+)'],
  [/Promise\.withResolvers/, 'Promise.withResolvers (17.4+)'],
  [/requestIdleCallback/, 'requestIdleCallback (not in Safari)'],
  [/\.(toSorted|toReversed|toSpliced)\(/, 'toSorted/toReversed/toSpliced (16.0+)'],
  [/\.with\(\s*-?\d/, 'Array.with (16.0+)'],
  [/Array\.fromAsync/, 'Array.fromAsync (16.4+)'],
  [/\.findLast(Index)?\(/, 'findLast (15.4+, ok but note)'],
  [/AbortSignal\.(timeout|any)/, 'AbortSignal.timeout/any (16.0/17.4)'],
  [/navigator\.clipboard/, 'clipboard (secure context only)'],
  [/navigator\.wakeLock|wakeLock/, 'wakeLock (secure context only, 16.4+)'],
  [/crypto\.randomUUID/, 'crypto.randomUUID (secure context only)'],
  [/crypto\.subtle/, 'crypto.subtle (secure context only)'],
  [/serviceWorker/, 'serviceWorker (secure context only)'],
  [/Notification\b/, 'Notification (secure context, home-screen only)'],
  [/navigator\.share\b/, 'navigator.share (secure context only)'],
  [/navigator\.vibrate/, 'vibrate (not in Safari)'],
  [/\bstatic\s*\{/, 'class static block (16.4+)'],
  [/import\s*\(.*\)\s*with|with\s*\{\s*type:/, 'import attributes (17.2+)'],
  [/scheduler\.(postTask|yield)/, 'scheduler (not in Safari)'],
  [/\.showPicker\(/, 'showPicker (16.0+)'],
  [/structuredClone/, 'structuredClone (15.4+, ok but note)'],
  [/\bat\(-?\d+\)/, '.at() (15.4+, ok but note)'],
  [/Intl\.(DurationFormat|ListFormat\b.*conjunction)/, 'Intl.DurationFormat (16.4+/none)'],
  [/screen\.orientation\.lock/, 'orientation lock (not in Safari)'],
  [/(^|[^.\w])Iterator\.|\.values\(\)\.(map|filter|take)\(/, 'iterator helpers (18.4+)'],
  [/new Set\([^)]*\)\.(union|intersection|difference)\(|\.isSubsetOf\(/, 'Set methods (17+)'],
  [/\busing\s+\w+\s*=/, 'explicit resource management (none)'],
  [/CompressionStream|DecompressionStream/, 'CompressionStream (16.4+)'],
  [/document\.startViewTransition/, 'view transitions (18+)'],
  [/\.popover\b|showPopover/, 'popover (17+)'],
  [/ResizeObserver/, 'ResizeObserver (13.1+, ok but note)'],
];
const CSS = [
  [/^\s*&|[{;]\s*&[\s:.\[>+~]/m, 'CSS nesting (16.5+)'],
  [/color-mix\(/, 'color-mix (16.2+)'],
  [/@container|container-type/, 'container queries (16.0+)'],
  [/(^|[^-])backdrop-filter/, 'backdrop-filter needs -webkit- before 18'],
  [/(^|[^-])user-select\s*:/, 'user-select needs -webkit- prefix'],
  [/@starting-style|light-dark\(|anchor\(|field-sizing|@scope|text-wrap\s*:\s*pretty/, 'very new CSS'],
  [/rgb\(from|hsl\(from|oklch\(from/, 'relative colour syntax (16.4+)'],
  [/@property/, '@property (16.4+)'],
  [/:has\(/, ':has() (15.4+, ok but note)'],
  [/\b\d+(\.\d+)?(dvh|svh|lvh|dvw)\b/, 'dynamic viewport units (15.4+, ok if there is a fallback)'],
  [/subgrid/, 'subgrid (16.0+)'],
  [/text-wrap\s*:\s*balance/, 'text-wrap balance (17.5+, harmless)'],
  [/scrollbar-(width|color|gutter)/, 'scrollbar-* (18.2+, harmless)'],
  [/overscroll-behavior/, 'overscroll-behavior (16.0+, harmless)'],
  [/\binset\s*:/, 'inset (14.1+, ok but note)'],
  [/accent-color/, 'accent-color (15.4+, harmless)'],
  [/:focus-visible/, ':focus-visible (15.4+, ok but note)'],
  [/@layer/, '@layer (15.4+)'],
  [/\bround\(|\bmod\(|\brem\(/, 'round()/mod() (15.4+)'],
  [/font-variant-numeric/, 'font-variant-numeric (ok)'],
  [/@media[^{]*\(\s*(width|height)\s*[<>]/, 'media range syntax (16.4+)'],
  [/aspect-ratio/, 'aspect-ratio (15+, ok but note)'],
  [/content-visibility/, 'content-visibility (18+, harmless)'],
  [/mask(-image)?\s*:/, 'mask needs -webkit- before 15.4'],
  [/touch-action/, 'touch-action (ok)'],
];
const quiet = new Set(['font-variant-numeric (ok)', 'touch-action (ok)']);
const out = {};
function walk(d) { for (const f of fs.readdirSync(d)) { const p = path.join(d, f); const s = fs.statSync(p); if (s.isDirectory()) walk(p); else scan(p); } }
function scan(p) {
  const ext = path.extname(p);
  const rules = ext === '.js' ? JS : ext === '.css' ? CSS : ext === '.html' ? JS.concat(CSS) : null;
  if (!rules) return;
  const lines = fs.readFileSync(p, 'utf8').split('\n');
  lines.forEach((line, i) => {
    for (const [re, what] of rules) if (!quiet.has(what) && re.test(line)) (out[what] = out[what] || []).push(path.relative(root, p) + ':' + (i + 1) + '  ' + line.trim().slice(0, 110));
  });
}
walk(root);
for (const [what, hits] of Object.entries(out)) { console.log('## ' + what + '  (' + hits.length + ')'); for (const hit of hits.slice(0, 6)) console.log('   ' + hit); if (hits.length > 6) console.log('   …'); }
