// @vitest-environment node
import { describe, test, expect, vi, afterEach } from 'vitest';
import { createHash } from 'node:crypto';
import worker, {
  kvKey, blobKey, shareKey, viewKey, referencedHashes, isValidPushRequest, MAX_BODY_BYTES, KV_TTL_SECONDS,
} from '../src/index.js';
import { generateSyncCode, isValidSyncCode, normalizeSyncCode, ALPHABET, CODE_LENGTH } from '../src/code.js';

function memoryKV() {
  const map = new Map();
  const meta = new Map();
  const log = [];
  return {
    map,
    meta,
    log,
    async get(key, opts) { log.push(['get', key, opts]); return map.has(key) ? map.get(key) : null; },
    async getWithMetadata(key, opts) { log.push(['getWithMetadata', key, opts]); return { value: map.has(key) ? map.get(key) : null, metadata: meta.get(key) ?? null }; },
    async put(key, value, opts) { log.push(['put', key, opts]); map.set(key, value); if (opts && opts.metadata) meta.set(key, opts.metadata); },
    async delete(key) { log.push(['delete', key]); map.delete(key); meta.delete(key); },
  };
}

const env = (extra = {}) => ({ SYNC_KV: memoryKV(), ALLOWED_ORIGIN: 'https://minecarte.douzeensemble.app/MineCarte', ...extra });
const call = (e, method, path, body) => worker.fetch(new Request(
  `https://w.example${path}`,
  body === undefined ? { method } : { method, body: typeof body === 'string' ? body : JSON.stringify(body) },
), e);
const sha = (buf) => createHash('sha256').update(buf).digest('hex');
const create = async (e) => (await (await call(e, 'POST', '/api/sync')).json()).code;

afterEach(() => vi.restoreAllMocks());

// Remplit les octets aléatoires avec une suite fixée (puis 0).
function randomBytes(seq) {
  let i = 0;
  vi.spyOn(crypto, 'getRandomValues').mockImplementation((arr) => { arr[0] = i < seq.length ? seq[i++] : 0; return arr; });
}

describe('codes', () => {
  test('constantes', () => {
    expect(ALPHABET).toBe('ABCDEFGHJKMNPQRSTWXYZ23456789');
    expect(CODE_LENGTH).toBe(8);
  });

  test('génération : échantillonnage par rejet au-delà de 231', () => {
    randomBytes([0, 232, 255, 28, 29, 231, 57, 58, 1, 100]);
    // 0→A, 232 et 255 rejetés, 28→9, 29→A, 231→9, 57→9, 58→A, 1→B
    expect(generateSyncCode()).toBe('A9A99AB' + ALPHABET[100 % 29]);
  });

  test('génération : toujours valide', () => {
    for (let i = 0; i < 200; i++) expect(isValidSyncCode(generateSyncCode())).toBe(true);
  });

  test('normalisation et validation', () => {
    expect(normalizeSyncCode(' abcd-efgh ')).toBe('ABCDEFGH');
    expect(normalizeSyncCode('a\tb\nc')).toBe('ABC');
    expect(isValidSyncCode('ABCDEFGH')).toBe(true);
    expect(isValidSyncCode('ABCDEFG0')).toBe(false);
    expect(isValidSyncCode('ABCDEFG')).toBe(false);
    expect(isValidSyncCode('ABCDEFGHJ')).toBe(false);
    expect(isValidSyncCode('xABCDEFGH')).toBe(false);
    expect(isValidSyncCode('ABCDEFGHx')).toBe(false);
  });
});

describe('fonctions exportées', () => {
  test('clés KV', () => {
    expect(kvKey('ABCDEFGH')).toBe('sync:ABCDEFGH');
    expect(blobKey('ABCDEFGH', 'ff')).toBe('blob:ABCDEFGH:ff');
    expect(shareKey('ABCDEFGH')).toBe('share:ABCDEFGH');
    expect(viewKey('ABCDEFGH')).toBe('view:ABCDEFGH');
  });

  test('constantes', () => {
    expect(MAX_BODY_BYTES).toBe(512 * 1024);
    expect(KV_TTL_SECONDS).toBe(180 * 24 * 3600);
  });

  test('isValidPushRequest', () => {
    expect(isValidPushRequest({ baseVersion: 0, data: {} })).toBe(true);
    expect(isValidPushRequest({ baseVersion: 3, data: { pois: [] } })).toBe(true);
    expect(isValidPushRequest(null)).toBe(false);
    expect(isValidPushRequest('x')).toBe(false);
    expect(isValidPushRequest({ baseVersion: 1.5, data: {} })).toBe(false);
    expect(isValidPushRequest({ baseVersion: '1', data: {} })).toBe(false);
    expect(isValidPushRequest({ baseVersion: 1 })).toBe(false);
    expect(isValidPushRequest({ baseVersion: 1, data: null })).toBe(false);
    expect(isValidPushRequest({ baseVersion: 1, data: 'x' })).toBe(false);
    expect(isValidPushRequest({ baseVersion: 1, data: [] })).toBe(false);
  });

  test('referencedHashes', () => {
    const h = 'a'.repeat(64);
    expect([...referencedHashes({ backgrounds: [{ hash: h }, { hash: h }, { hash: 'nope' }, { hash: 5 }, null, {}, { hash: `${h}0` }, { hash: `x${h}` }] })]).toEqual([h]);
    expect([...referencedHashes(null)]).toEqual([]);
    expect([...referencedHashes({ backgrounds: 'x' })]).toEqual([]);
    expect([...referencedHashes({ backgrounds: [[{ hash: h }]] })]).toEqual([]);
    expect([...referencedHashes({})]).toEqual([]);
  });
});

describe('CORS', () => {
  test('pré-requête OPTIONS', async () => {
    const res = await call(env(), 'OPTIONS', '/n-importe-ou');
    expect(res.status).toBe(204);
    expect(await res.text()).toBe('');
    expect(Object.fromEntries(res.headers)).toMatchObject({
      'access-control-allow-origin': 'https://minecarte.douzeensemble.app',
      'access-control-allow-methods': 'GET, PUT, POST, DELETE, OPTIONS',
      'access-control-allow-headers': 'Content-Type',
    });
  });

  test('origine autorisée : absente, étoile ou invalide → *', async () => {
    const origin = async (extra) => (await call(env(extra), 'GET', '/api/sync/AAAAAAAA')).headers.get('Access-Control-Allow-Origin');
    expect(await origin({ ALLOWED_ORIGIN: undefined })).toBe('*');
    expect(await origin({ ALLOWED_ORIGIN: '' })).toBe('*');
    expect(await origin({ ALLOWED_ORIGIN: '*' })).toBe('*');
    expect(await origin({ ALLOWED_ORIGIN: 'pas une url' })).toBe('*');
    expect(await origin({ ALLOWED_ORIGIN: 'https://ex.com/chemin/' })).toBe('https://ex.com');
  });

  test('réponses JSON avec en-têtes CORS', async () => {
    const res = await call(env(), 'GET', '/api/sync/AAAAAAAA');
    expect(res.headers.get('Content-Type')).toBe('application/json');
    expect(res.headers.get('Access-Control-Allow-Methods')).toBe('GET, PUT, POST, DELETE, OPTIONS');
    expect(await res.json()).toEqual({ error: 'Code inconnu ou expiré.' });
  });
});

describe('routage', () => {
  test('chemins et méthodes inconnus', async () => {
    const e = env();
    const code = await create(e);
    const cases = [
      ['GET', '/', 404, 'Not found'],
      ['GET', '/api', 404, 'Not found'],
      ['GET', '/api/autre', 404, 'Not found'],
      ['GET', '/autre/sync', 404, 'Not found'],
      ['GET', '/api/sync', 405, 'Method not allowed'],
      ['DELETE', `/api/sync/${code}`, 405, 'Method not allowed'],
      ['GET', `/api/sync/${code}/x`, 404, 'Not found'],
      // Anciennes routes des images de fonds (fonctionnalité retirée).
      ['GET', `/api/sync/${code}/blob/${'a'.repeat(64)}`, 404, 'Not found'],
      ['PUT', `/api/sync/${code}/blob/${'a'.repeat(64)}`, 404, 'Not found'],
      ['GET', '/api/sync/0000', 400, 'Code invalide.'],
      ['GET', `/api/sync/${code}/share`, 405, 'Method not allowed'],
      ['PUT', `/api/sync/${code}/share`, 405, 'Method not allowed'],
      ['POST', `/api/sync/${code}/share/x`, 404, 'Not found'],
      ['POST', '/api/sync/0000/share', 400, 'Code invalide.'],
      ['GET', '/api/view', 404, 'Not found'],
      ['GET', '/api/view/AAAAAAAA/x', 404, 'Not found'],
      ['GET', '/autre/view/AAAAAAAA', 404, 'Not found'],
      ['GET', '/api/view/0000', 400, 'Lien invalide.'],
      ['POST', '/api/view/AAAAAAAA', 405, 'Method not allowed'],
    ];
    for (const [method, path, status, error] of cases) {
      const res = await call(e, method, path);
      expect([method, path, res.status]).toEqual([method, path, status]);
      expect(await res.json()).toEqual({ error });
    }
  });

  test('erreur interne : 500 avec le détail, en-têtes CORS conservés', async () => {
    const e = env();
    e.SYNC_KV.get = async () => { throw new Error('KV absent'); };
    let res = await call(e, 'GET', '/api/sync/AAAAAAAA');
    expect(res.status).toBe(500);
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('https://minecarte.douzeensemble.app');
    expect(await res.json()).toEqual({ error: 'Erreur interne du serveur.', detail: 'KV absent' });
    e.SYNC_KV.get = async () => { throw 'texte'; };
    res = await call(e, 'GET', '/api/sync/AAAAAAAA');
    expect(await res.json()).toEqual({ error: 'Erreur interne du serveur.', detail: 'texte' });
  });
});

describe('codes de synchronisation', () => {
  test('création : version 0, sans données, expiration 180 jours', async () => {
    const e = env();
    const res = await call(e, 'POST', '/api/sync');
    expect(res.status).toBe(201);
    const { code } = await res.json();
    expect(isValidSyncCode(code)).toBe(true);
    expect(JSON.parse(e.SYNC_KV.map.get(`sync:${code}`))).toEqual({ version: 0, data: null });
    expect(e.SYNC_KV.log.find((op) => op[0] === 'put')).toEqual(['put', `sync:${code}`, { expirationTtl: KV_TTL_SECONDS }]);
  });

  test('création : collision → nouvel essai, abandon après 5', async () => {
    const e = env();
    e.SYNC_KV.map.set('sync:AAAAAAAA', '{}');
    randomBytes([...Array(8).fill(0), ...Array(8).fill(1)]);
    const res = await call(e, 'POST', '/api/sync');
    expect(await res.json()).toEqual({ code: 'BBBBBBBB' });

    const full = env();
    full.SYNC_KV.map.set('sync:AAAAAAAA', '{}');
    randomBytes([]);
    const failed = await call(full, 'POST', '/api/sync');
    expect(failed.status).toBe(500);
    expect(await failed.json()).toEqual({ error: 'Impossible de générer un code, réessaie.' });
    expect(full.SYNC_KV.log.filter((op) => op[0] === 'get')).toHaveLength(5);
    expect(full.SYNC_KV.log.filter((op) => op[0] === 'put')).toHaveLength(0);
  });

  test('lecture', async () => {
    const e = env();
    const code = await create(e);
    const res = await call(e, 'GET', `/api/sync/${code.toLowerCase()}`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ version: 0, data: null });
    expect((await call(e, 'GET', '/api/sync/AAAAAAAA')).status).toBe(404);
  });

  test('écriture optimiste : version attendue, incrément, conflit', async () => {
    const e = env();
    const code = await create(e);
    let res = await call(e, 'PUT', `/api/sync/${code}`, { baseVersion: 0, data: { pois: [1] } });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ version: 1, data: { pois: [1] } });
    expect(e.SYNC_KV.log.filter((op) => op[0] === 'put').at(-1)).toEqual(['put', `sync:${code}`, { expirationTtl: KV_TTL_SECONDS }]);
    res = await call(e, 'PUT', `/api/sync/${code}`, { baseVersion: 0, data: { pois: [2] } });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ version: 1, data: { pois: [1] } });
    res = await call(e, 'PUT', `/api/sync/${code}`, { baseVersion: 2, data: { pois: [2] } });
    expect(res.status).toBe(409);
    res = await call(e, 'PUT', `/api/sync/${code}`, { baseVersion: 1, data: { pois: [3] } });
    expect(await res.json()).toEqual({ version: 2, data: { pois: [3] } });
  });

  test('écriture : erreurs de format, de taille et de code', async () => {
    const e = env();
    const code = await create(e);
    const put = (body) => call(e, 'PUT', `/api/sync/${code}`, body);
    let res = await put('pas du json');
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'JSON invalide.' });
    res = await put({ baseVersion: 0, data: [] });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'Format invalide (baseVersion et data requis).' });
    res = await call(e, 'PUT', '/api/sync/AAAAAAAA', { baseVersion: 0, data: {} });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'Code inconnu ou expiré.' });
    // Taille : le corps réel compte, limite incluse.
    const payload = (size) => {
      const base = JSON.stringify({ baseVersion: 0, data: { s: '' } });
      return JSON.stringify({ baseVersion: 0, data: { s: 'x'.repeat(size - base.length) } });
    };
    expect(payload(MAX_BODY_BYTES)).toHaveLength(MAX_BODY_BYTES);
    expect((await put(payload(MAX_BODY_BYTES))).status).toBe(200);
    res = await put(payload(MAX_BODY_BYTES + 1));
    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({ error: 'Trop volumineux.' });
  });
});

test('anciennes images de fonds : supprimées quand plus aucune version ne les référence', async () => {
  const e = env();
  const code = await create(e);
  const hash = sha(new Uint8Array([1]));
  const other = sha(new Uint8Array([5]));
  e.SYNC_KV.map.set(`blob:${code}:${hash}`, new Uint8Array([1]));
  e.SYNC_KV.map.set(`blob:${code}:${other}`, new Uint8Array([5]));
  const data = (hashes) => ({ backgrounds: hashes.map((h, i) => ({ id: `b${i}`, hash: h })) });
  await call(e, 'PUT', `/api/sync/${code}`, { baseVersion: 0, data: data([hash, other]) });
  expect(e.SYNC_KV.log.filter((op) => op[0] === 'delete')).toEqual([]);
  await call(e, 'PUT', `/api/sync/${code}`, { baseVersion: 1, data: data([hash]) });
  expect(e.SYNC_KV.log.filter((op) => op[0] === 'delete')).toEqual([['delete', `blob:${code}:${other}`]]);
  expect(e.SYNC_KV.map.has(`blob:${code}:${hash}`)).toBe(true);
  // Données d'un client actuel : plus de fonds, plus d'images.
  await call(e, 'PUT', `/api/sync/${code}`, { baseVersion: 2, data: { pois: [] } });
  expect(e.SYNC_KV.map.has(`blob:${code}:${hash}`)).toBe(false);
});

describe('lien de lecture seule', () => {
  const share = (e, code, method = 'POST') => call(e, method, `/api/sync/${code}/share`);
  const puts = (e) => e.SYNC_KV.log.filter((op) => op[0] === 'put');

  test('création, puis le même lien tant qu’il n’est pas révoqué', async () => {
    const e = env();
    const code = await create(e);
    await call(e, 'PUT', `/api/sync/${code}`, { baseVersion: 0, data: { pois: [1] } });
    const before = puts(e).length;
    let res = await share(e, code.toLowerCase());
    expect(res.status).toBe(201);
    const { view } = await res.json();
    expect(isValidSyncCode(view)).toBe(true);
    expect(view).not.toBe(code);
    expect(e.SYNC_KV.map.get(`view:${view}`)).toBe(code);
    expect(e.SYNC_KV.map.get(`share:${code}`)).toBe(view);
    // Sans expiration, et sans toucher l'enregistrement de synchronisation.
    expect(puts(e).slice(before)).toEqual([['put', `view:${view}`, undefined], ['put', `share:${code}`, undefined]]);
    res = await share(e, code);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ view });
    expect(puts(e).length).toBe(before + 2);

    res = await call(e, 'GET', `/api/view/${view.toLowerCase()}`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ version: 1, data: { pois: [1] } });
  });

  test('code inconnu : pas de lien', async () => {
    const e = env();
    const res = await share(e, 'AAAAAAAA');
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'Code inconnu ou expiré.' });
    expect(puts(e)).toEqual([]);
  });

  test('lecture : lien inconnu, révoqué ou code expiré', async () => {
    const e = env();
    const code = await create(e);
    const { view } = await (await share(e, code)).json();
    const read = () => call(e, 'GET', `/api/view/${view}`);
    expect((await read()).status).toBe(200);
    const logged = e.SYNC_KV.log.length;
    let res = await call(e, 'GET', '/api/view/AAAAAAAA');
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'Lien inconnu ou révoqué.' });
    // Lien inconnu : une seule lecture KV, pas de lecture d'un code « null ».
    expect(e.SYNC_KV.log.slice(logged)).toEqual([['get', 'view:AAAAAAAA', undefined]]);
    e.SYNC_KV.map.delete(`sync:${code}`);
    res = await read();
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'Lien inconnu ou révoqué.' });
  });

  test('révocation : l’ancien lien ne fonctionne plus, un nouveau peut être créé', async () => {
    const e = env();
    const code = await create(e);
    const { view } = await (await share(e, code)).json();
    let res = await share(e, code, 'DELETE');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ view: null });
    expect(e.SYNC_KV.map.has(`view:${view}`)).toBe(false);
    expect(e.SYNC_KV.map.has(`share:${code}`)).toBe(false);
    expect((await call(e, 'GET', `/api/view/${view}`)).status).toBe(404);
    const deletes = e.SYNC_KV.log.filter((op) => op[0] === 'delete').length;
    res = await share(e, code, 'DELETE');
    expect(await res.json()).toEqual({ view: null });
    expect(e.SYNC_KV.log.filter((op) => op[0] === 'delete').length).toBe(deletes);
    res = await share(e, code);
    expect(res.status).toBe(201);
    expect((await res.json()).view).not.toBe(view);
  });

  test('création : collision → nouvel essai, abandon après 5', async () => {
    const e = env();
    const code = await create(e);
    e.SYNC_KV.map.set('view:AAAAAAAA', 'ZZZZZZZZ');
    randomBytes([...Array(8).fill(0), ...Array(8).fill(1)]);
    expect(await (await share(e, code)).json()).toEqual({ view: 'BBBBBBBB' });

    const full = env();
    const other = await create(full);
    full.SYNC_KV.map.set('view:AAAAAAAA', 'ZZZZZZZZ');
    randomBytes([]);
    const before = puts(full).length;
    const res = await share(full, other);
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'Impossible de générer un lien, réessaie.' });
    expect(puts(full).length).toBe(before);
    expect(full.SYNC_KV.map.has(`share:${other}`)).toBe(false);
  });
});
