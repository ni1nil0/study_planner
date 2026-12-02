import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const source = new URL('../dist/', import.meta.url);
const template = readFileSync(new URL('index.html', source), 'utf8');
const entry = '<html lang="en">';
if (!template.includes(entry)) throw new Error('Missing the root tag for the Pages build.');

const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
const history = readme.match(/<!-- BEGIN UPDATE HISTORY -->([\s\S]+)<!-- END UPDATE HISTORY -->/)?.[1].trim();
if (!history) throw new Error('Run node scripts/update-readme.mjs before preparing GitHub Pages.');

// Reuse the local preview path so its browser data remains available across builds.
const preview = process.argv.includes('--preview');
const output = preview ? fileURLToPath(new URL('pages-preview/', source))
  : mkdtempSync(join(tmpdir(), 'study-planner-pages-'));
if (preview) mkdirSync(output, { recursive: true });
const tag = preview ? '<html lang="en" data-link-previews="pinterest" data-local-preview="true">'
  : '<html lang="en" data-link-previews="pinterest">';
const fingerprints = new Map();
function fingerprintAssets(html) {
  return html.replace(/\b(src|href)="([\w.-]+\.(?:css|js))"/g, (_, attribute, name) => {
    if (fingerprints.has(name)) return attribute + '="' + name + '?v=' + fingerprints.get(name) + '"';
    const asset = readFileSync(new URL(name, source));
    const fingerprint = createHash('sha256').update(asset).digest('hex').slice(0, 12);
    fingerprints.set(name, fingerprint);
    writeFileSync(join(output, name), asset);
    return attribute + '="' + name + '?v=' + fingerprint + '"';
  });
}

writeFileSync(join(output, 'index.html'), fingerprintAssets(template.replace(entry, tag)));
writeFileSync(join(output, 'privacy.html'), fingerprintAssets(readFileSync(new URL('privacy.html', source), 'utf8')));
writeFileSync(join(output, '.nojekyll'), '\n');
writeFileSync(join(output, 'README.md'), [
  '# Study Planner for GitHub Pages',
  'This edition runs in your browser. Save links and upload images to add thumbnails to moodboard cards. Guest records stay in this browser. Google sign-in saves records to your account when Supabase is configured.',
  'Public Behance project embeds load directly in the browser. Signed-in users can load previews for public Pinterest pins, including pin.it share links, when the Pinterest preview function is configured.',
  'The Python edition and local setup instructions are on the `main` branch.',
  history,
].join('\n\n') + '\n');

console.log(output);
