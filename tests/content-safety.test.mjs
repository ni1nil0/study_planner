import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const read = (name) => readFileSync(new URL('../dist/' + name, import.meta.url), 'utf8');
const context = vm.createContext({ URL });
vm.runInContext(read('safe-content.js'), context);
vm.runInContext(read('cloud-config.js'), context);
const { parseWebUrl, behanceProjectInfo, behanceProjectEmbedUrl, safeRasterImage, safeImageSource, projectUrl } = vm.runInContext(
  '({ parseWebUrl, behanceProjectInfo, behanceProjectEmbedUrl, safeRasterImage, safeImageSource, projectUrl: plannerCloudConfig.projectUrl })', context);

test('links are normalized and limited to web URLs without credentials', () => {
  const url = parseWebUrl('https://example.test/노트?q=O%27Brien%26연구');
  assert.equal(url.pathname, '/%EB%85%B8%ED%8A%B8');
  assert.equal(url.searchParams.get('q'), "O'Brien&연구");
  assert.equal(parseWebUrl('http://example.test').href, 'http://example.test/');
  for (const value of ['about:blank', 'data:text/plain,hello', 'https://someone@example.test',
    '/relative', 'https://example.test/\nnotes', null]) {
    assert.equal(parseWebUrl(value), null);
  }
});

test('embedded images accept supported base64 raster formats', () => {
  const photo = 'data:image/png;base64,iVBORw0KGgo=';
  assert.equal(safeRasterImage(photo), photo);
  assert.equal(safeImageSource('https://example.test/photo.png'), 'https://example.test/photo.png');
  assert.equal(safeRasterImage('https://example.test/photo.png'), '');
  for (const value of ['data:image/svg+xml,empty', 'data:text/plain;base64,SGVsbG8=',
    'data:image/png;base64,not base64', 'https://someone@example.test/photo.png']) {
    assert.equal(safeImageSource(value), '');
  }
});

test('Behance project links resolve to an official embed URL with fixed parameters', () => {
  const embed = 'https://www.behance.net/embed/project/258609275?ilo0=1';
  assert.equal(behanceProjectEmbedUrl('https://www.behance.net/gallery/258609275/GOOPANG-WORKSHOP-19?tracking_source=search#project'), embed);
  assert.equal(behanceProjectEmbedUrl('https://behance.net/gallery/258609275/'), embed);
  for (const link of ['https://behance.net/portfolio', 'https://behance.net/gallery/no-project-id',
    'https://www.behance.net:8443/gallery/258609275', 'https://behance.net.example.test/gallery/258609275',
    'https://www.behance.net/gallery/258609275/title/extra', 'https://www.behance.net/embed/project/258609275', null]) {
    assert.equal(behanceProjectEmbedUrl(link), '');
  }
});

test('Behance project titles fall back to the decoded URL slug', () => {
  const project = behanceProjectInfo('https://behance.net/gallery/258609275/GOOPANG-WORKSHOP-19?tracking_source=search#preview');
  assert.equal(project.title, 'GOOPANG WORKSHOP 19');
  assert.equal(project.url, 'https://www.behance.net/gallery/258609275/GOOPANG-WORKSHOP-19');
  assert.equal(behanceProjectInfo('https://behance.net/gallery/123/%EC%9E%91%EC%97%85-%EA%B8%B0%EB%A1%9D').title, '작업 기록');
  assert.equal(behanceProjectInfo('https://behance.net/gallery/123/%invalid').title, '');
});

test('the hosted HTML disables inline scripts and limits the sources it uses', () => {
  const index = read('index.html');
  const privacy = read('privacy.html');
  const appPolicy = index.match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)">/)?.[1];
  assert.ok(appPolicy);
  assert.match(appPolicy, /default-src 'none'/);
  assert.match(appPolicy, /base-uri 'none'/);
  assert.match(appPolicy, /object-src 'none'/);
  assert.doesNotMatch(appPolicy, /'unsafe-inline'|'unsafe-eval'/);
  assert.equal(appPolicy.split(';').map((rule) => rule.trim()).find((rule) => rule.startsWith('frame-src ')),
    'frame-src https://www.behance.net/embed/project/');
  assert.equal(appPolicy.split(';').map((rule) => rule.trim()).find((rule) => rule.startsWith('connect-src ')),
    `connect-src 'self' ${new URL(projectUrl).origin} https://www.behance.net/services/oembed`);
  for (const page of [index, privacy]) {
    for (const script of page.matchAll(/<script\b[^>]*>/gi)) assert.match(script[0], /\bsrc="/);
    assert.doesNotMatch(page, /\son[a-z]+\s*=/i);
  }
});
