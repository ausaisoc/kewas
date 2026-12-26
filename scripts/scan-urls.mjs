import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'dist');
const forbidden = [
  'huggingface.co',
  'hf.co',
  'api.github.com',
  'jsdelivr.net',
  'unpkg.com',
  'cdn.jsdelivr',
  'googleapis.com',
  'google-analytics',
  'sentry.io',
  'segment.io',
  'mixpanel',
];

function walk(dir, acc = []) {
  if (!statSync(dir, { throwIfNoEntry: false })) return acc;
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) walk(full, acc);
    else if (/\.(js|css|html|map|ts)$/.test(entry)) acc.push(full);
  }
  return acc;
}

function shouldScan(file) {
  const rel = path.relative(root, file);
  if (rel.startsWith(`scripts${path.sep}`)) return false;
  if (rel.startsWith(`extension${path.sep}`)) return false;
  if (rel.includes('.test.')) return false;
  if (rel.endsWith('empty-hub.ts')) return false;
  if (rel.endsWith('.md')) return false;
  if (/\.ts$/.test(rel) && !rel.startsWith(`src${path.sep}`)) return false;
  return true;
}

const files = [];
walk(dist, files);
walk(path.join(root, 'src'), files);
const unique = [...new Set(files.filter(shouldScan))];

if (unique.length === 0) {
  console.error('Nothing to scan.');
  process.exit(1);
}

const hits = [];
for (const file of unique) {
  const text = readFileSync(file, 'utf8');
  for (const needle of forbidden) {
    if (text.includes(needle)) hits.push(`${path.relative(root, file)}: ${needle}`);
  }
}

if (hits.length) {
  console.error('Third-party runtime URLs found:\n' + hits.join('\n'));
  process.exit(1);
}
console.log(`Scanned ${unique.length} files; no phone-home URLs.`);
