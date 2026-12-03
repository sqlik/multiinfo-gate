import { beforeEach, describe, expect, it } from 'vitest';
import { defaultSmsGroupConfig } from '../../src/integrations/config.ts';
import { startAdminHarness, seedAccount, type AdminHarness } from '../helpers/admin-app.ts';

const NOW = new Date('2026-12-03T10:00:00Z');
let h: AdminHarness;
let apiKeyId: number;
let good: number;
let bad: number;

beforeEach(async () => {
  h = await startAdminHarness(NOW);
  const accountId = seedAccount(h);
  apiKeyId = h.apiKeys.insert({
    accountId, name: 'Dyżur IT', keyHash: 'argon2:aaa', keyPrefix: 'a1b2c3d4', defaultServiceId: '24138', defaultOrig: null, maxParts: 5, ratePerMin: 60,
    webhookUrl: null, webhookSecret: null, serviceIds: ['24138'],
  });
  const group = (name: string) => h.integrations.insert({
    name, kind: 'sms_group', apiKeyId, serviceId: null, orig: null, preset: 'sms-grupa', enabled: 1,
    config: { ...defaultSmsGroupConfig(), mode: 'system', origs: ['Dyspozytor'], recipients: [{ phone: '48601000002', name: '' }], prefix: 'Alert' },
    secrets: {}, storePayloads: 0, createdAt: NOW,
  });
  good = group('Alarmy serwerowni');
  bad = group('Alarmy zasilania');
  h.db.prepare(`UPDATE integrations SET config = json_set(config, '$.mode', '"nowy"') WHERE id = ?`).run(bad);
});

const get = (url: string) => h.app.inject({ method: 'GET', url, headers: { cookie: h.cookie } });
const post = (url: string) => h.app.inject({ method: 'POST', url, headers: { cookie: h.cookie, 'content-type': 'application/x-www-form-urlencoded' }, payload: '' });

describe('integracja z konfiguracją, która nie przechodzi sprawdzenia', () => {
  it('lista integracji działa i pokazuje taką integrację z plakietką „błąd konfiguracji”', async () => {
    const res = await get('/integracje');
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain(`href="/integracje/${good}"`);
    expect(res.body).toContain(`href="/integracje/${bad}"`);
    expect(res.body).toContain('Alarmy zasilania');
    expect(res.body).toContain('błąd konfiguracji');
    expect(res.body).not.toContain(`href="/integracje/${bad}/edytuj"`);
    expect((await get('/integracje?rodzaj=grupa')).body).toContain('Alarmy zasilania');
    expect((await get('/integracje?rodzaj=in')).body).not.toContain('Alarmy zasilania');
  });

  it('szczegóły wyjaśniają stan i pozwalają wyłączyć albo usunąć integrację, bez edycji', async () => {
    const res = await get(`/integracje/${bad}`);
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('Konfiguracja tej integracji nie przechodzi sprawdzenia, dlatego bramka jej nie uruchamia.');
    expect(res.body).toContain('href="https://sqlik.github.io/multiinfo-gate/problemy/#blad-konfiguracji-integracji"');
    expect(res.body).toContain(`action="/integracje/${bad}/wylacz"`);
    expect(res.body).toContain(`action="/integracje/${bad}/usun"`);
    expect(res.body).not.toContain(`/integracje/${bad}/edytuj`);
    expect((await get(`/integracje/${bad}/edytuj`)).statusCode).toBe(404);
    expect((await post(`/integracje/${bad}/wlacz`)).statusCode).toBe(404);
    expect((await post(`/integracje/${bad}/kopiuj`)).statusCode).toBe(404);
  });

  it('szczegóły pokazują dziennik z wpisami o konfiguracji, która nie przechodzi sprawdzenia, bez próbki i ponowienia', async () => {
    expect((await get(`/integracje/${bad}`)).body).toContain('Dziennik jest pusty.');
    h.integrationEvents.record({ integrationId: bad, at: NOW, result: 'error', reason: 'konfiguracja nie przechodzi sprawdzenia', inboundId: 'in_7f3a', payload: '{"from":"Dyspozytor"}', logLimit: 200 });
    const res = await get(`/integracje/${bad}`);
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('<div class="lab">Dziennik</div>');
    expect(res.body).toContain('konfiguracja nie przechodzi sprawdzenia');
    expect(res.body).toContain('in_7f3a');
    expect(res.body).not.toContain('Dziennik jest pusty.');
    expect(res.body).not.toContain('Użyj jako próbki');
    expect(res.body).not.toContain('/ponow');
    // Lista integracji pokazuje ostatnie zdarzenie także dla takiej integracji, zgodnie z dziennikiem.
    const list = (await get('/integracje')).body;
    const row = list.slice(list.indexOf('Alarmy zasilania'), list.indexOf('</tr>', list.indexOf('Alarmy zasilania')));
    expect(row).toContain('2026-12-03 11:00:00');
    expect(row).toContain('błąd</span>');
  });

  it('wyłączenie działa, a szczegóły nie pokazują już przycisku wyłączenia', async () => {
    const res = await post(`/integracje/${bad}/wylacz`);
    expect(res.statusCode).toBe(302);
    expect(res.headers.location).toBe(`/integracje/${bad}`);
    expect(h.integrations.getBroken(bad)?.enabled).toBe(0);
    expect(h.audit.list(5, 0)[0]).toMatchObject({ action: 'integracja.wylaczenie', target: `integracja:${bad}` });
    expect((await get(`/integracje/${bad}`)).body).not.toContain(`action="/integracje/${bad}/wylacz"`);
  });

  it('usunięcie działa i zostawia poprawną integrację', async () => {
    const res = await post(`/integracje/${bad}/usun`);
    expect(res.statusCode).toBe(302);
    expect(h.integrations.getBroken(bad)).toBeUndefined();
    expect(h.integrations.list().map((r) => r.id)).toEqual([good]);
    expect(h.audit.list(5, 0)[0]).toMatchObject({ action: 'integracja.usuniecie', target: `integracja:${bad}` });
  });
});
