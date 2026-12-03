import { beforeEach, describe, expect, it } from 'vitest';
import { defaultSmsGroupConfig } from '../../src/integrations/config.ts';
import { startAdminHarness, seedAccount, type AdminHarness } from '../helpers/admin-app.ts';

/**
 * 1.15.1: stan „błąd” integracji liczy błędy z ostatniej doby, które wystąpiły po ostatniej zmianie integracji
 * w panelu. Poprawa w formularzu od razu zdejmuje stan, a licznik „24 h: wysłane / błędy” nadal obejmuje całą dobę.
 * Zgłoszenie z produkcji: grupa „Twillio test” po poprawie prefiksu z dwukropkiem pokazywała „błąd” przez dobę
 * z powodu wpisu zapisanego przy starcie bramki po aktualizacji.
 */
const NOW = new Date('2026-12-04T10:00:00Z');
const ago = (minutes: number): Date => new Date(NOW.getTime() - minutes * 60_000);
// Komórka stanu w wierszu listy i stan w podtytule strony; plakietka ostatniego zdarzenia ma własną kolumnę.
const ERROR_STATE = '<td><span class="st"><span class="dot dot-fail"></span>błąd</span>';
const ENABLED_STATE = '<td><span class="st"><span class="dot dot-ok"></span>włączona</span>';
const PAGE_ERROR = '· <span class="st"><span class="dot dot-fail"></span>błąd</span>';
const PAGE_ENABLED = '· <span class="st"><span class="dot dot-ok"></span>włączona</span>';
let h: AdminHarness;
let apiKeyId: number;

beforeEach(async () => {
  h = await startAdminHarness(NOW);
  const accountId = seedAccount(h);
  apiKeyId = h.apiKeys.insert({
    accountId, name: 'Monitoring', keyPrefix: 'a1b2c3d4', keyHash: 'argon2:aaa', defaultServiceId: '24138', defaultOrig: null,
    maxParts: 5, ratePerMin: 60, webhookUrl: null, webhookSecret: null, serviceIds: ['24138'],
  });
});

const get = (url: string) => h.app.inject({ method: 'GET', url, headers: { cookie: h.cookie } });
const post = (url: string, fields: Record<string, string>) => h.app.inject({
  method: 'POST', url, headers: { cookie: h.cookie, 'content-type': 'application/x-www-form-urlencoded' }, payload: new URLSearchParams(fields).toString(),
});
const group = (name: string, prefix: string, createdAt: Date): number => h.integrations.insert({
  name, kind: 'sms_group', apiKeyId, serviceId: null, orig: null, preset: 'sms-grupa', enabled: 1,
  config: { ...defaultSmsGroupConfig(), prefix, senders: [{ phone: '48601000001', name: '' }], recipients: [{ phone: '48601000002', name: '' }] },
  secrets: {}, storePayloads: 0, createdAt,
});
const error = (integrationId: number, at: Date, reason: string): void => {
  h.integrationEvents.record({ integrationId, at, result: 'error', reason, logLimit: 200 });
};
/** Wiersz listy integracji z daną nazwą. */
const rowOf = (body: string, name: string): string => body.split('<tr>').find((r) => r.includes(`>${name}</a>`)) ?? '';
const DAY = new Date(NOW.getTime() - 24 * 3600_000);

describe('stan „błąd” po zmianie integracji', () => {
  it('grupa po poprawie prefiksu w formularzu ma stan „włączona”, a licznik doby nadal pokazuje błąd sprzed poprawy', async () => {
    const id = group('Alarmy serwerowni', 'alarm:', ago(120));
    error(id, ago(60), 'prefiks zawiera dwukropek');
    expect(rowOf((await get('/integracje')).body, 'Alarmy serwerowni')).toContain('błąd konfiguracji');

    const saved = await post(`/integracje/${id}/edytuj`, {
      name: 'Alarmy serwerowni', apiKeyId: String(apiKeyId), serviceId: '', orig: '', enabled: '1', mode: 'lists', senders: '601 000 001',
      recipients: '601 000 002', members: '', prefix: 'alarm', textMode: 'body', textTemplate: '', maxParts: '1', overflow: 'truncate',
      throttleLimit: '10', throttleWindow: '10', eventLogLimit: '200', conditionMode: 'builder', tryb: 'prosty', sampleFrom: '', sampleText: '',
      action: 'zapisz',
    });
    expect(saved.statusCode).toBe(302);

    const row = rowOf((await get('/integracje')).body, 'Alarmy serwerowni');
    expect(row).toContain(ENABLED_STATE);
    expect(row).not.toContain(ERROR_STATE);
    expect(row).toContain('0 / <span class="fail">1</span>');
    const page = (await get(`/integracje/${id}`)).body;
    expect(page).toContain(PAGE_ENABLED);
    expect(page).toContain('24 h: 0 wysłane · 1 błąd');
    // Plakietka w menu, kafelek przeglądu i /healthz liczą integracje tą samą regułą.
    expect(h.integrations.countTroubled(DAY)).toBe(0);
  });

  it('błąd po ostatniej zmianie integracji nadal daje stan „błąd” i liczy się w plakietce', async () => {
    const id = group('Ekipa serwisowa', 'serwis', ago(120));
    error(id, ago(30), 'klucz albo konto niedostępne');
    expect(rowOf((await get('/integracje')).body, 'Ekipa serwisowa')).toContain(ERROR_STATE);
    expect((await get(`/integracje/${id}`)).body).toContain(PAGE_ERROR);
    expect(h.integrations.countTroubled(DAY)).toBe(1);
  });

  it('błąd sprzed doby nie daje stanu „błąd” także bez zmiany integracji', async () => {
    const id = group('Biuro handlowe', 'handel', ago(3 * 24 * 60));
    error(id, ago(25 * 60), 'klucz albo konto niedostępne');
    expect(rowOf((await get('/integracje')).body, 'Biuro handlowe')).toContain(ENABLED_STATE);
    expect(h.integrations.countTroubled(DAY)).toBe(0);
  });
});
