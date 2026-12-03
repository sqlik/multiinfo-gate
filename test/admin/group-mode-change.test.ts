// Pole „Rozumiem, że nadpis nie potwierdza tożsamości nadawcy” jest zaznaczone wyłącznie przy edycji grupy zapisanej
// w trybie system (spec 6.1), a „Sprawdź” wymaga tych samych warunków co zapis.
import { beforeEach, describe, expect, it } from 'vitest';
import { startAdminHarness, seedAccount, type AdminHarness } from '../helpers/admin-app.ts';

const NOW = new Date('2026-10-30T10:00:00Z');
let h: AdminHarness;
let apiKeyId: number;

beforeEach(async () => {
  h = await startAdminHarness(NOW);
  const accountId = seedAccount(h);
  apiKeyId = h.apiKeys.insert({
    accountId, name: 'Firma serwisowa', keyHash: 'argon2:aaa', keyPrefix: 'a1b2c3d4', defaultServiceId: '24138', defaultOrig: null, maxParts: 5, ratePerMin: 60,
    webhookUrl: null, webhookSecret: null, serviceIds: ['24138'],
  });
});

const get = (url: string) => h.app.inject({ method: 'GET', url, headers: { cookie: h.cookie } });
const post = (url: string, fields: Record<string, string | string[]>) => {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(fields)) for (const item of Array.isArray(v) ? v : [v]) params.append(k, item);
  return h.app.inject({ method: 'POST', url, headers: { cookie: h.cookie, 'content-type': 'application/x-www-form-urlencoded' }, payload: params.toString() });
};
const formBody = (over: Record<string, string | string[]> = {}): Record<string, string | string[]> => ({
  name: 'Ekipa serwisowa', apiKeyId: String(apiKeyId), serviceId: '', orig: '', enabled: '1', mode: 'lists', senders: '601 000 001 Ania', recipients: '601000002\n601000003', members: '',
  prefix: 'serwis', textMode: 'body', textTemplate: '', maxParts: '1', overflow: 'truncate', throttleLimit: '10', throttleWindow: '10', eventLogLimit: '200',
  conditionMode: 'builder', tryb: 'prosty', sampleFrom: '', sampleText: '', ...over,
});
const create = (over: Record<string, string | string[]> = {}) => post('/integracje', { kind: 'sms_group', preset: 'sms-grupa', ...formBody(over) });
const groupRow = () => h.integrations.list().find((r) => r.kind === 'sms_group')!;
const SYS = { mode: 'system', origs: 'Firma X', prefix: 'kod7319', originAck: '1' };

describe('pole ostrzeżenia przy zmianie trybu w edycji', () => {
  it('grupa lists z potwierdzeniem: pole niezaznaczone w obu trybach formularza, zapis system bez pola odrzucony, z polem czyści senders i potwierdzenie, powrót czyści origs', async () => {
    await create({ confirmEnabled: '1' });
    const id = groupRow().id;
    for (const tryb of ['prosty', 'zaawansowany']) {
      const edit = (await get(`/integracje/${id}/edytuj?tryb=${tryb}`)).body;
      expect(edit).toContain('name="originAck" value="1">');
      expect(edit).not.toContain('name="originAck" value="1" checked');
    }
    const noAck = await post(`/integracje/${id}/edytuj`, formBody({ ...SYS, originAck: '', confirmEnabled: '1' }));
    expect(noAck.statusCode).toBe(400);
    expect(noAck.body).toContain('Zaznacz pole „Rozumiem, że nadpis nie potwierdza tożsamości nadawcy”.');
    expect(groupRow().config).toMatchObject({ mode: 'lists', confirm: { enabled: true } });
    expect((await post(`/integracje/${id}/edytuj`, formBody({ ...SYS, confirmEnabled: '1' }))).statusCode).toBe(302);
    expect(groupRow().config).toMatchObject({ mode: 'system', senders: [], members: [], origs: ['Firma X'], confirm: { enabled: false } });
    expect((await post(`/integracje/${id}/edytuj`, formBody({ mode: 'lists', origs: 'Firma X', originAck: '1' }))).statusCode).toBe(302);
    expect(groupRow().config).toMatchObject({ mode: 'lists', origs: [] });
  });
  it('grupa zamknięta: pole niezaznaczone w obu trybach formularza; zapis system czyści members', async () => {
    await create({ mode: 'closed', members: '601000005\n601000006', senders: '' });
    const id = groupRow().id;
    for (const tryb of ['prosty', 'zaawansowany']) {
      const edit = (await get(`/integracje/${id}/edytuj?tryb=${tryb}`)).body;
      expect(edit).toContain('name="originAck" value="1">');
      expect(edit).not.toContain('name="originAck" value="1" checked');
    }
    expect((await post(`/integracje/${id}/edytuj`, formBody({ ...SYS, members: '601000005\n601000006' }))).statusCode).toBe(302);
    expect(groupRow().config).toMatchObject({ mode: 'system', members: [], senders: [] });
  });
});

describe('„Sprawdź” wymaga tych samych warunków co zapis', () => {
  for (const tryb of ['prosty', 'zaawansowany']) {
    it(`tryb ${tryb}: prefiks Alrt i brak pola ostrzeżenia dają 400 bez podglądu i bez zapisu`, async () => {
      const short = await create({ ...SYS, prefix: 'Alrt', action: 'sprawdz', tryb });
      expect(short.statusCode).toBe(400);
      expect(short.body).toContain('W trybie „Nadawca z systemu” prefiks jest obowiązkowy i liczy co najmniej 5 znaków.');
      expect(short.body).not.toContain('Podgląd z próbki');
      const noAck = await create({ ...SYS, originAck: '', action: 'sprawdz', tryb });
      expect(noAck.statusCode).toBe(400);
      expect(noAck.body).not.toContain('Podgląd z próbki');
      expect(h.integrations.list()).toHaveLength(0);
    });
  }
});

describe('tryb grupy w dzienniku zdarzeń panelu', () => {
  const lastAudit = () => h.audit.list(1, 0)[0]!;
  it('utworzenie zapisuje tryb, a edycja zapisuje tryb wyłącznie przy jego zmianie', async () => {
    await create({ ...SYS });
    expect(lastAudit()).toMatchObject({ action: 'integracja.utworzenie', meta: { tryb: 'Nadawca z systemu' } });
    const id = groupRow().id;
    expect((await post(`/integracje/${id}/edytuj`, formBody({ ...SYS, prefix: 'kod7320' }))).statusCode).toBe(302);
    expect(lastAudit().action).toBe('integracja.edycja');
    expect(lastAudit().meta).not.toHaveProperty('tryb');
    expect((await post(`/integracje/${id}/edytuj`, formBody({ mode: 'closed', members: '601000005\n601000006', senders: '' }))).statusCode).toBe(302);
    expect(lastAudit()).toMatchObject({ action: 'integracja.edycja', meta: { poprzedni_tryb: 'Nadawca z systemu', tryb: 'Grupa zamknięta' } });
  });
});
