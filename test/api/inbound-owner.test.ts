import { randomBytes } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import { buildApiServer } from '../../src/api/server.ts';
import { generateApiKey } from '../../src/api/keys.ts';
import { RateLimiter } from '../../src/api/rate-limit.ts';
import { openDatabase } from '../../src/store/db.ts';
import { AccountsRepo } from '../../src/store/accounts.ts';
import { ApiKeysRepo } from '../../src/store/api-keys.ts';
import { InboundMessagesRepo, type InboundInput } from '../../src/store/inbound-messages.ts';
import { JobsRepo } from '../../src/store/jobs.ts';
import { MessageEventsRepo } from '../../src/store/message-events.ts';
import { MessagesRepo } from '../../src/store/messages.ts';
import { PackagesRepo } from '../../src/store/packages.ts';
import { integrationDeps } from '../helpers/api-deps.ts';

/**
 * SMS z prefiksem grupy należy do klucza grupy (1.15). Klucz A i klucz B obsługują tę samą usługę 24138.
 * Dla klucza B SMS klucza A wygląda jak SMS nieistniejący, a SMS bez właściciela widzą oba klucze.
 */
const masterKey = randomBytes(32);
const NOW = new Date('2026-12-03T10:00:00Z');
const SENDER = '48601000020';
let app: ReturnType<typeof buildApiServer>;
let inbound: InboundMessagesRepo;
let accountId: number;
let keyA: string;
let keyB: string;
let keyAId: number;

beforeEach(async () => {
  const db = openDatabase(':memory:');
  const accounts = new AccountsRepo(db, masterKey);
  const apiKeys = new ApiKeysRepo(db, masterKey);
  inbound = new InboundMessagesRepo(db);
  accountId = accounts.insert({
    name: 'Serwis Północ', baseUrl: 'https://api2.multiinfo.plus.pl/Api61/',
    login: 'serwis_api', password: 'tajne', certPem: 'CERT', keyPem: 'KEY', caPem: null,
    certCn: 'serwis_api', certIssuerCn: 'Plus MultiInfo CA', certFingerprintSha1: 'AA:BB',
    certNotBefore: '2026-01-01', certNotAfter: '2027-03-14',
    defaultCountryCode: '48', defaultOrig: null, storeContent: 1, serviceIds: ['24138'],
  });
  const a = generateApiKey();
  const b = generateApiKey();
  keyA = a.key;
  keyB = b.key;
  const base = { accountId, defaultOrig: null, maxParts: 5, ratePerMin: 600, webhookUrl: null, webhookSecret: null, defaultServiceId: '24138', serviceIds: ['24138'] };
  keyAId = apiKeys.insert({ ...base, name: 'Dyspozytornia', keyHash: a.hash, keyPrefix: a.prefix });
  apiKeys.insert({ ...base, name: 'Biuro handlowe', keyHash: b.hash, keyPrefix: b.prefix });
  app = buildApiServer({
    accounts, apiKeys, messages: new MessagesRepo(db), events: new MessageEventsRepo(db), jobs: new JobsRepo(db),
    packages: new PackagesRepo(db), clients: {} as never, inbound, rateLimiter: new RateLimiter(), now: () => NOW,
    ...integrationDeps(db, masterKey),
  });
  await app.ready();
});

/** `minute` porządkuje SMS-y: większa minuta = nowszy SMS. */
const seed = (id: string, minute: number, over: Partial<InboundInput> = {}) => {
  const at = new Date(Date.UTC(2026, 11, 3, 8, minute)).toISOString();
  inbound.insertIfNew({
    id, accountId, serviceId: '24138', miId: id, sender: SENDER, dest: '24138', kind: 'text',
    body: 'serwis awaria klimatyzacji w hali B', bodyHash: 'h', protocolId: 0, codingScheme: 0, connectorId: null, relatedMessageId: null,
    receivedAt: at, createdAt: at, ...over,
  });
};
const get = (url: string, key: string) => app.inject({ method: 'GET', url, headers: { authorization: `Bearer ${key}` } });
const ids = (res: { json: () => { data: Array<{ id: string }> } }) => res.json().data.map((r) => r.id);
const reply = (inReplyTo: string, key: string) => app.inject({
  method: 'POST', url: '/v1/messages', headers: { authorization: `Bearer ${key}` },
  payload: { to: [SENDER], text: 'Zgłoszenie przyjęte, serwisant oddzwoni.', inReplyTo },
});

describe('SMS z właścicielem w API odbioru', () => {
  beforeEach(() => {
    seed('in_wspolny', 1);
    seed('in_grupy', 2, { ownerKeyId: keyAId });
  });

  it('GET /v1/inbound: klucz B nie widzi SMS-a klucza A, klucz A widzi oba', async () => {
    expect(ids(await get('/v1/inbound', keyB))).toEqual(['in_wspolny']);
    expect(ids(await get('/v1/inbound', keyA))).toEqual(['in_grupy', 'in_wspolny']);
  });

  it('GET /v1/inbound z filtrem nadawcy: klucz B nie widzi SMS-a klucza A', async () => {
    expect(ids(await get(`/v1/inbound?from=${SENDER}`, keyB))).toEqual(['in_wspolny']);
  });

  it('GET /v1/inbound/:id: SMS klucza A dla klucza B wygląda jak SMS nieistniejący', async () => {
    const foreign = await get('/v1/inbound/in_grupy', keyB);
    const missing = await get('/v1/inbound/in_brak', keyB);
    expect(foreign.statusCode).toBe(404);
    expect(foreign.json()).toEqual(missing.json());
    expect(foreign.json().error.code).toBe('inbound_not_found');
    expect((await get('/v1/inbound/in_grupy', keyA)).json().id).toBe('in_grupy');
    expect((await get('/v1/inbound/in_wspolny', keyB)).json().id).toBe('in_wspolny');
  });

  it('POST /v1/messages z inReplyTo: odpowiedź klucza B na SMS klucza A jak na SMS nieistniejący', async () => {
    const foreign = await reply('in_grupy', keyB);
    const missing = await reply('in_brak', keyB);
    expect(foreign.statusCode).toBe(400);
    expect(foreign.json()).toEqual(missing.json());
    expect(foreign.json().error.code).toBe('in_reply_to_unknown');
    expect((await reply('in_grupy', keyA)).statusCode).toBe(202);
    expect((await reply('in_wspolny', keyB)).statusCode).toBe(202);
  });
});

describe('stronicowanie GET /v1/inbound z SMS-ami innego klucza', () => {
  beforeEach(() => {
    // Od najnowszego: w8, a7, w6, a5, w4, a3, w2, w1 - pięć bez właściciela przeplecionych z trzema klucza A.
    for (const minute of [1, 2, 4, 6, 8]) seed(`in_w${minute}`, minute);
    for (const minute of [3, 5, 7]) seed(`in_a${minute}`, minute, { ownerKeyId: keyAId });
  });

  it('klucz B z limit=2: strony 2, 2 i 1 bez SMS-ów klucza A, hasMore liczone po filtrze', async () => {
    const pages = await Promise.all([0, 2, 4].map((offset) => get(`/v1/inbound?limit=2&offset=${offset}`, keyB)));
    expect(pages.map(ids)).toEqual([['in_w8', 'in_w6'], ['in_w4', 'in_w2'], ['in_w1']]);
    expect(pages.map((p) => p.json().hasMore)).toEqual([true, true, false]);
  });

  it('klucz A z limit=3: wszystkie osiem SMS-ów na trzech stronach', async () => {
    const pages = await Promise.all([0, 3, 6].map((offset) => get(`/v1/inbound?limit=3&offset=${offset}`, keyA)));
    expect(pages.map(ids)).toEqual([['in_w8', 'in_a7', 'in_w6'], ['in_a5', 'in_w4', 'in_a3'], ['in_w2', 'in_w1']]);
    expect(pages.map((p) => p.json().hasMore)).toEqual([true, true, false]);
  });
});
