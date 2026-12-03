/**
 * Zasada kropek na wyrenderowanych stronach grupy (formularz prosty i zaawansowany, szczegóły grupy system,
 * podgląd „Sprawdź”): tekst pomocniczy z dwóch albo więcej zdań kończy się kropką, jednozdaniowy bez kropki.
 * Skaner literałów w podpowiedzi.test.ts nie widzi stałych tekstowych ani bloków .warn i .notice.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { startAdminHarness, seedAccount, type AdminHarness } from '../helpers/admin-app.ts';

const NOW = new Date('2026-10-30T10:00:00Z');
let h: AdminHarness;
let apiKeyId: number;

beforeEach(async () => {
  h = await startAdminHarness(NOW);
  const accountId = seedAccount(h);
  apiKeyId = h.apiKeys.insert({
    accountId, name: 'Dyżur IT', keyHash: 'argon2:aaa', keyPrefix: 'a1b2c3d4', defaultServiceId: '24138', defaultOrig: null, maxParts: 5, ratePerMin: 60,
    webhookUrl: null, webhookSecret: null, serviceIds: ['24138'],
  });
});

const get = (url: string) => h.app.inject({ method: 'GET', url, headers: { cookie: h.cookie } });
const post = (url: string, fields: Record<string, string>) =>
  h.app.inject({ method: 'POST', url, headers: { cookie: h.cookie, 'content-type': 'application/x-www-form-urlencoded' }, payload: new URLSearchParams(fields).toString() });
const systemForm = (over: Record<string, string> = {}) => ({
  kind: 'sms_group', preset: 'sms-grupa', name: 'Alarmy serwerowni', apiKeyId: String(apiKeyId), serviceId: '', orig: '', enabled: '1', mode: 'system',
  senders: '', origs: 'Dyspozytor', recipients: '601000002\n601000003', members: '', prefix: 'kod7319', originAck: 'on', textMode: 'body', textTemplate: '',
  maxParts: '1', overflow: 'truncate', throttleLimit: '10', throttleWindow: '10', eventLogLimit: '200', conditionMode: 'builder', tryb: 'prosty',
  sampleFrom: '', sampleText: '', ...over,
});

const SENTENCE_BREAK = /(?<=[a-ząćęłńóśźż0-9”»)\]}`’])(?<!\bnp)(?<!\btzn)\.\s+[A-ZĄĆĘŁŃÓŚŹŻ„«]/;
const decode = (s: string) => s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
/** Teksty elementów `.hint`, `.warn`, `.notice` i `.dim` bez zagnieżdżonych znaczników. */
function helperTexts(html: string): string[] {
  const out: string[] = [];
  for (const m of html.matchAll(/<(div|span)\b[^>]*class="[^"]*\b(hint|warn|notice|dim)\b[^"]*"[^>]*>([\s\S]*?)<\/\1>/g)) {
    out.push(decode(m[3]!.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim()));
  }
  return out.filter((t) => t !== '');
}
/**
 * Konwencja wszystkich formularzy integracji: opis trybu zaawansowanego jest wyliczeniem z kropką, w parze
 * z dwuzdaniowym opisem trybu prostego (tak samo Power Automate, Mail2SMS i integracje proste). Poza zakresem r4-2.
 */
const CONVENTION = new Set(['Warunek, szablon Liquid, ochrona przed burzą, dziennik i próbka.']);
function violations(html: string): string[] {
  return helperTexts(html).filter((t) => !CONVENTION.has(t)).filter((t) => (SENTENCE_BREAK.test(t) ? !t.endsWith('.') : t.endsWith('.')));
}

describe('kropki w tekstach pomocniczych stron grupy', () => {
  it('formularz w trybie prostym i zaawansowanym', async () => {
    const simple = (await get('/integracje/nowa?rodzaj=sms_group&ustawienie=sms-grupa')).body;
    const advanced = (await get('/integracje/nowa?rodzaj=sms_group&ustawienie=sms-grupa&tryb=zaawansowany')).body;
    expect(helperTexts(simple).length).toBeGreaterThan(10);
    expect([...violations(simple), ...violations(advanced)]).toEqual([]);
  });
  it('szczegóły grupy w trybie system i podgląd „Sprawdź”', async () => {
    expect((await post('/integracje', systemForm())).statusCode).toBe(302);
    const id = h.integrations.list().find((r) => r.kind === 'sms_group')!.id;
    const detail = (await get(`/integracje/${id}`)).body;
    const preview = (await post('/integracje', systemForm({ name: 'Podgląd', action: 'sprawdz', tryb: 'zaawansowany', sampleFrom: 'Dyspozytor', sampleText: 'kod7319 awaria' }))).body;
    expect([...violations(detail), ...violations(preview)]).toEqual([]);
  });
});
