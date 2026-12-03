import { beforeEach, describe, expect, it } from 'vitest';
import { defaultSmsGroupConfig, type SmsGroupConfig } from '../../src/integrations/config.ts';
import { startAdminHarness, seedAccount, type AdminHarness } from '../helpers/admin-app.ts';

/**
 * Panel w 1.15: prefiks grupy unikalny w bramce, grupa z problemem prefiksu w stanie „błąd konfiguracji” z przyczyną,
 * edycja przywraca działanie, „Włącz” odrzucone, „Kopiuj” daje kopię bez prefiksu.
 */
const NOW = new Date('2026-12-03T10:00:00Z');
let h: AdminHarness;
let apiKeyId: number;
let otherKeyId: number;

beforeEach(async () => {
  h = await startAdminHarness(NOW);
  const accountId = seedAccount(h);
  const otherAccount = seedAccount(h, { name: 'Serwis Południe', login: 'poludnie_api' });
  const key = { keyHash: 'argon2:aaa', defaultServiceId: '24138', defaultOrig: null, maxParts: 5, ratePerMin: 60, webhookUrl: null, webhookSecret: null, serviceIds: ['24138'] };
  apiKeyId = h.apiKeys.insert({ ...key, accountId, name: 'Firma serwisowa', keyPrefix: 'a1b2c3d4' });
  otherKeyId = h.apiKeys.insert({ ...key, accountId: otherAccount, name: 'Monitoring', keyPrefix: 'e5f6a7b8', keyHash: 'argon2:bbb' });
});

const get = (url: string) => h.app.inject({ method: 'GET', url, headers: { cookie: h.cookie } });
const post = (url: string, fields: Record<string, string | string[]> = {}) => {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(fields)) for (const item of Array.isArray(v) ? v : [v]) params.append(k, item);
  return h.app.inject({ method: 'POST', url, headers: { cookie: h.cookie, 'content-type': 'application/x-www-form-urlencoded' }, payload: params.toString() });
};
const formBody = (over: Record<string, string | string[]> = {}): Record<string, string | string[]> => ({
  name: 'Ekipa serwisowa', apiKeyId: String(apiKeyId), serviceId: '', orig: '', enabled: '1', mode: 'lists', senders: '601 000 001 Ania', recipients: '601000002\n601000003', members: '',
  prefix: 'serwis', textMode: 'body', textTemplate: '', maxParts: '1', overflow: 'truncate', throttleLimit: '10', throttleWindow: '10', eventLogLimit: '200',
  conditionMode: 'builder', tryb: 'prosty', sampleFrom: '', sampleText: '', action: 'zapisz', ...over,
});
const create = (over: Record<string, string | string[]> = {}) => post('/integracje', { kind: 'sms_group', preset: 'sms-grupa', ...formBody(over) });

/** Grupa zapisana z pominięciem formularza, jak grupa sprzed 1.15 albo kopia. */
function group(name: string, config: Partial<SmsGroupConfig>, opts: { keyId?: number; enabled?: 0 | 1 } = {}): number {
  return h.integrations.insert({
    name, kind: 'sms_group', apiKeyId: opts.keyId ?? apiKeyId, serviceId: null, orig: null, preset: 'sms-grupa', enabled: opts.enabled ?? 1,
    config: {
      ...defaultSmsGroupConfig(), mode: 'lists', senders: [{ phone: '48601000001', name: 'Ania' }],
      recipients: [{ phone: '48601000002', name: '' }, { phone: '48601000003', name: '' }], ...config,
    },
    secrets: {}, storePayloads: 0, createdAt: NOW,
  });
}
const markDuplicate = (id: number): void => { h.db.prepare('UPDATE integrations SET prefix_duplicate = 1 WHERE id = ?').run(id); };

describe('unikalny prefiks przy zapisie formularza', () => {
  it('nowa grupa z prefiksem SERWIS przy wyłączonej grupie serwis innego konta: 400 z nazwą grupy, bez zapisu', async () => {
    group('Ekipa Południe', { prefix: 'serwis' }, { keyId: otherKeyId, enabled: 0 });
    const res = await create({ prefix: 'SERWIS' });
    expect(res.statusCode).toBe(400);
    expect(res.body).toContain('Prefiks „SERWIS” jest już używany przez grupę Ekipa Południe. Prefiks musi być unikalny w bramce.');
    expect(h.integrations.list().filter((r) => r.kind === 'sms_group')).toHaveLength(1);
  });

  it('polskie znaki: prefiks lodz koliduje z prefiksem Łódź', async () => {
    group('Oddział Łódź', { prefix: 'Łódź' }, { keyId: otherKeyId });
    const res = await create({ prefix: 'lodz' });
    expect(res.statusCode).toBe(400);
    expect(res.body).toContain('jest już używany przez grupę Oddział Łódź.');
  });

  it('prefiks w postaci NFD zapisuje się w postaci NFC: koliduje z „Łódź” innej grupy, a bez kolizji pasuje do SMS-a z telefonu', async () => {
    const nfd = 'Łódź'.normalize('NFD');
    expect(nfd).not.toBe('Łódź');
    const other = group('Oddział Łódź', { prefix: 'Łódź' }, { keyId: otherKeyId });
    expect((await create({ prefix: nfd })).statusCode).toBe(400);
    h.integrations.remove(other);
    expect((await create({ prefix: nfd })).statusCode).toBe(302);
    const saved = h.integrations.list().find((r) => r.name === 'Ekipa serwisowa')!;
    expect((saved.config as SmsGroupConfig).prefix).toBe('Łódź');
    const typed = await create({ name: 'Ekipa druga', prefix: nfd, action: 'sprawdz', sampleFrom: '601000001', sampleText: 'Łódź awaria' });
    expect(typed.body).toContain('Prefiks pasuje</span>');
  });

  it.each([
    ['U+3164 wypełniacz Hangul', '\u3164'],
    ['U+FE0F selektor wariantu', '\uFE0F'],
    ['U+034F łącznik grafemów', '\u034F'],
    ['U+FFA0 wypełniacz półszerokości', '\uFFA0'],
  ])('prefiks ze znakiem domyślnie ignorowanym (%s) odrzucony, także bez kolizji', async (_label, c) => {
    const res = await create({ prefix: `serwis${c}` });
    expect(res.statusCode).toBe(400);
    expect(res.body).toContain('Prefiks nie może zawierać znaków niewidocznych ani sterujących.');
    expect(h.integrations.list().filter((r) => r.kind === 'sms_group')).toHaveLength(0);
  });

  it('„Sprawdź” z zajętym prefiksem pokazuje próbkę bez błędu unikalności', async () => {
    group('Ekipa Południe', { prefix: 'serwis' }, { keyId: otherKeyId });
    const res = await create({ action: 'sprawdz', sampleFrom: '601000001', sampleText: 'serwis awaria pompy' });
    expect(res.statusCode).toBe(200);
    expect(res.body).not.toContain('jest już używany przez grupę');
  });

  it('edycja grupy z jej własnym prefiksem przechodzi', async () => {
    const id = group('Ekipa serwisowa', { prefix: 'serwis' });
    const res = await post(`/integracje/${id}/edytuj`, formBody({ prefix: 'Serwis' }));
    expect(res.statusCode).toBe(302);
    expect((h.integrations.get(id)!.config as SmsGroupConfig).prefix).toBe('Serwis');
  });

  it('grupa, która zachowała prefiks, zapisuje się mimo duplikatu', async () => {
    const holder = group('Ekipa serwisowa', { prefix: 'serwis' });
    markDuplicate(group('Ekipa zapasowa', { prefix: 'SERWIS' }));
    const res = await post(`/integracje/${holder}/edytuj`, formBody({ recipients: '601000002' }));
    expect(res.statusCode).toBe(302);
  });

  it('duplikat: zapis z tym samym prefiksem odrzucony, zapis z nowym unikalnym prefiksem zdejmuje znacznik i grupa działa', async () => {
    group('Ekipa serwisowa', { prefix: 'serwis' });
    const dup = group('Ekipa zapasowa', { prefix: 'SERWIS' });
    markDuplicate(dup);
    const same = await post(`/integracje/${dup}/edytuj`, formBody({ name: 'Ekipa zapasowa', prefix: 'SERWIS' }));
    expect(same.statusCode).toBe(400);
    expect(same.body).toContain('Prefiks „SERWIS” jest już używany przez grupę Ekipa serwisowa. Prefiks musi być unikalny w bramce.');
    const fixed = await post(`/integracje/${dup}/edytuj`, formBody({ name: 'Ekipa zapasowa', prefix: 'zapas' }));
    expect(fixed.statusCode).toBe(302);
    expect(h.integrations.get(dup)!.prefixDuplicate).toBe(0);
    const detail = (await get(`/integracje/${dup}`)).body;
    expect(detail).not.toContain('błąd konfiguracji');
  });
});

describe('grupa z problemem prefiksu w panelu', () => {
  it('grupa bez prefiksu: lista pokazuje „błąd konfiguracji” z przyczyną', async () => {
    group('Magazyn centralny', { prefix: '' });
    const list = (await get('/integracje')).body;
    const row = list.slice(list.indexOf('Magazyn centralny'), list.indexOf('</tr>', list.indexOf('Magazyn centralny')));
    expect(row).toContain('błąd konfiguracji');
    expect(row).toContain('grupa bez prefiksu');
  });

  it('lista odróżnia grupę wyłączoną od włączonej, która przestała działać: dopisek „grupa wyłączona” pod przyczyną', async () => {
    group('Magazyn włączony', { prefix: '' });
    group('Magazyn wyłączony', { prefix: '' }, { enabled: 0 });
    const list = (await get('/integracje')).body;
    const rowOf = (name: string) => list.slice(list.indexOf(name), list.indexOf('</tr>', list.indexOf(name)));
    expect(rowOf('Magazyn wyłączony')).toContain('grupa bez prefiksu, grupa wyłączona');
    expect(rowOf('Magazyn włączony')).toContain('grupa bez prefiksu');
    expect(rowOf('Magazyn włączony')).not.toContain('grupa wyłączona');
  });

  it('grupa bez prefiksu: strona grupy podaje przyczynę i odsyła do punktu grupa-prefiks, edycja jest dostępna', async () => {
    const id = group('Magazyn centralny', { prefix: '' });
    const detail = (await get(`/integracje/${id}`)).body;
    expect(detail).toContain('błąd konfiguracji');
    expect(detail).toContain('grupa bez prefiksu');
    expect(detail).toContain('problemy/#grupa-prefiks');
    expect(detail).toContain(`href="/integracje/${id}/edytuj"`);
    // Od 1.15 grupa bez prefiksu nie przyjmuje żadnego SMS-a, dlatego wiersz „Prefiks” nie obiecuje „każdego SMS-a”.
    expect(detail).not.toContain('każdy SMS od uprawnionego numeru');
    expect(detail).toContain('brak, grupa nie działa do chwili ustawienia prefiksu');
  });

  it('duplikat grupy innego konta: przyczyna podaje nazwę grupy, która zachowała prefiks', async () => {
    group('Ekipa Południe', { prefix: 'serwis' }, { keyId: otherKeyId });
    const dup = group('Ekipa serwisowa', { prefix: 'Serwis' });
    markDuplicate(dup);
    const detail = (await get(`/integracje/${dup}`)).body;
    expect(detail).toContain('prefiks używany przez grupę Ekipa Południe');
  });

  it('formularz edycji grupy bez prefiksu otwiera się z listami nadawców i odbiorców', async () => {
    const id = group('Magazyn centralny', { prefix: '' });
    const res = await get(`/integracje/${id}/edytuj`);
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('>48601000001 Ania</textarea>');
    expect(res.body).toContain('48601000002\n48601000003</textarea>');
    expect(res.body).toContain('name="prefix" value=""');
  });

  it('„Włącz” wyłączonej grupy bez prefiksu: odmowa z przyczyną, grupa nadal wyłączona', async () => {
    const id = group('Magazyn centralny', { prefix: '' }, { enabled: 0 });
    const res = await post(`/integracje/${id}/wlacz`);
    expect(res.statusCode).toBe(302);
    expect(h.integrations.get(id)!.enabled).toBe(0);
    const detail = (await get(`/integracje/${id}`)).body;
    expect(detail).toContain('Grupy Magazyn centralny nie można włączyć: grupa bez prefiksu. Ustaw prefiks w formularzu grupy.');
    expect(h.audit.list(5, 0).map((a) => a.action)).not.toContain('integracja.wlaczenie');
  });

  it('„Włącz” duplikatu: odmowa z nazwą grupy, która zachowała prefiks', async () => {
    group('Ekipa serwisowa', { prefix: 'serwis' });
    const dup = group('Ekipa zapasowa', { prefix: 'SERWIS' }, { enabled: 0 });
    markDuplicate(dup);
    await post(`/integracje/${dup}/wlacz`);
    expect(h.integrations.get(dup)!.enabled).toBe(0);
    expect((await get(`/integracje/${dup}`)).body).toContain('Grupy Ekipa zapasowa nie można włączyć: prefiks używany przez grupę Ekipa serwisowa. Ustaw prefiks w formularzu grupy.');
  });

  it('„Kopiuj”: przekierowanie do edycji kopii z pustym prefiksem i komunikatem o prefiksie', async () => {
    const id = group('Ekipa serwisowa', { prefix: 'serwis' });
    const res = await post(`/integracje/${id}/kopiuj`);
    expect(res.statusCode).toBe(302);
    const copy = h.integrations.list().find((r) => r.name === 'Ekipa serwisowa (kopia)')!;
    expect(res.headers.location).toBe(`/integracje/${copy.id}/edytuj`);
    const form = (await get(res.headers.location as string)).body;
    expect(form).toContain('name="prefix" value=""');
    expect(form).toContain('Kopia utworzona jako wyłączona i bez prefiksu. Prefiks musi być unikalny w bramce, dlatego przed włączeniem należy ustawić nowy.');
  });

  it('„Kopiuj” grupy „Nadawca z systemu”: kopia bez prefiksu jest grupą z problemem prefiksu, którą można poprawić w formularzu', async () => {
    const id = group('Alarmy serwerowni', { mode: 'system', senders: [], origs: ['SerwisNet'], prefix: 'w7Rk2p' });
    const res = await post(`/integracje/${id}/kopiuj`);
    expect(res.statusCode).toBe(302);
    const copy = h.integrations.list().find((r) => r.name === 'Alarmy serwerowni (kopia)')!;
    expect(copy).toBeDefined();
    expect(h.integrations.getBroken(copy.id)).toBeUndefined();
    const form = await get(res.headers.location as string);
    expect(form.statusCode).toBe(200);
    expect(form.body).toContain('name="prefix" value=""');
    expect(form.body).toContain('SerwisNet</textarea>');
    expect((await get(`/integracje/${copy.id}`)).body).toContain('grupa bez prefiksu');
  });
});

describe('duplikat po zwolnieniu prefiksu przez grupę, która go zachowała', () => {
  let holder: number;
  let dup: number;
  beforeEach(() => {
    holder = group('Ekipa serwisowa', { prefix: 'serwis' });
    dup = group('Ekipa zapasowa', { prefix: 'SERWIS' }, { enabled: 0 });
    markDuplicate(dup);
  });
  const rowOf = (list: string, name: string) => list.slice(list.indexOf(name), list.indexOf('</tr>', list.indexOf(name)));

  it('po usunięciu posiadacza strona i lista podają przyczynę „prefiks zwolniony przez inną grupę” i zalecają sam zapis', async () => {
    await post(`/integracje/${holder}/usun`);
    const detail = (await get(`/integracje/${dup}`)).body;
    expect(detail).toContain('Bramka nie uruchamia tej grupy do chwili jej ponownego zapisu. Przyczyną jest „prefiks zwolniony przez inną grupę”. '
      + 'Ten prefiks zachowała wcześniej inna grupa, która została usunięta albo zmieniła prefiks. '
      + 'Po zapisie w formularzu grupę można włączyć, a dotychczasowy prefiks może pozostać bez zmian.');
    expect(detail).not.toContain('prefiks używany przez inną grupę');
    const row = rowOf((await get('/integracje')).body, 'Ekipa zapasowa');
    expect(row).toContain('błąd konfiguracji');
    expect(row).toContain('prefiks zwolniony przez inną grupę');
  });

  it('po zmianie prefiksu posiadacza odmowa „Włącz” zaleca zapis grupy bez zmiany prefiksu', async () => {
    expect((await post(`/integracje/${holder}/edytuj`, formBody({ name: 'Ekipa serwisowa', prefix: 'ekipa' }))).statusCode).toBe(302);
    await post(`/integracje/${dup}/wlacz`);
    expect(h.integrations.get(dup)!.enabled).toBe(0);
    expect((await get(`/integracje/${dup}`)).body).toContain(
      'Grupy Ekipa zapasowa nie można włączyć: prefiks zwolniony przez inną grupę. Zapisz grupę w formularzu. Dotychczasowy prefiks może pozostać bez zmian.');
  });

  it('ponowny zapis z dotychczasowym prefiksem zdejmuje znacznik bez zmiany prefiksu', async () => {
    await post(`/integracje/${holder}/usun`);
    const res = await post(`/integracje/${dup}/edytuj`, formBody({ name: 'Ekipa zapasowa', prefix: 'SERWIS' }));
    expect(res.statusCode).toBe(302);
    expect(h.integrations.get(dup)!.prefixDuplicate).toBe(0);
    expect((h.integrations.get(dup)!.config as SmsGroupConfig).prefix).toBe('SERWIS');
  });
});

describe('ostrzeżenie na stronie grupy z problemem prefiksu', () => {
  it('grupa włączona: przyczyna w cudzysłowie, a grupa zacznie działać po zapisie poprawnego prefiksu', async () => {
    const id = group('Magazyn centralny', { prefix: '' });
    expect((await get(`/integracje/${id}`)).body).toContain('Bramka nie uruchamia tej grupy do chwili poprawienia prefiksu. Przyczyną jest „grupa bez prefiksu”. '
      + 'Od wersji 1.15 prefiks jest obowiązkowy i musi być unikalny w bramce. Grupa zacznie działać po zapisie poprawnego prefiksu w formularzu grupy.');
  });

  it('grupa wyłączona: ostrzeżenie nie obiecuje działania po samym zapisie, a zapis zostawia grupę wyłączoną', async () => {
    const id = group('Magazyn', { prefix: '' }, { enabled: 0 });
    const detail = (await get(`/integracje/${id}`)).body;
    expect(detail).toContain('Od wersji 1.15 prefiks jest obowiązkowy i musi być unikalny w bramce. Po zapisie poprawnego prefiksu w formularzu grupę można włączyć.');
    expect(detail).not.toContain('Grupa zacznie działać');
    expect((await get(`/integracje/${id}/edytuj`)).body).not.toMatch(/name="enabled"[^>]*checked/);
    const { enabled: _, ...fields } = formBody({ name: 'Magazyn', prefix: 'magazyn' });
    expect((await post(`/integracje/${id}/edytuj`, fields)).statusCode).toBe(302);
    expect(h.integrations.get(id)!.enabled).toBe(0);
  });
});

describe('teksty o prefiksie', () => {
  it('podpowiedź sekcji „Prefiks” mówi o spacji albo dwukropku, unikalności i kluczu grupy, bez zdania o pustym polu', async () => {
    const form = (await get('/integracje/nowa?rodzaj=sms_group&ustawienie=sms-grupa')).body;
    expect(form).toContain('Prefiks jest pierwszym słowem SMS-a i wskazuje tę grupę. Po prefiksie następuje spacja albo dwukropek, a bramka porównuje prefiks bez względu na wielkość liter. Prefiks musi być unikalny w bramce. Gdy grupa jest włączona, SMS z tym prefiksem od uprawnionego nadawcy trafia wyłącznie do klucza API tej grupy.');
    // Przegląd R3 r3-1, R4 U1: wyłączność bez warunku nadawcy i włączonej grupy byłaby nieprawdą (claimInbound).
    expect(form).not.toContain('. SMS z tym prefiksem trafia wyłącznie do klucza API tej grupy.');
    expect(form).toContain('W tym trybie prefiks liczy co najmniej 5 znaków.');
    expect(form).not.toContain('Puste pole oznacza każdy SMS od uprawnionego numeru');
    expect(form).not.toContain('puste pole prefiksu');
  });

  it('opis „Jak działa SMS do grupy” mówi o unikalności i kluczu grupy, bez zdania o pustym prefiksie', async () => {
    const form = (await get('/integracje/nowa?rodzaj=sms_group&ustawienie=sms-grupa')).body;
    expect(form).toContain('Prefiks jest obowiązkowy i musi być unikalny w bramce');
    expect(form).toContain('Gdy grupa jest włączona, SMS z jej prefiksem od uprawnionego nadawcy trafia wyłącznie do klucza API tej grupy.');
    expect(form).toContain('Wszystkie klucze usługi otrzymują natomiast SMS z prefiksem od nadawcy spoza listy albo wysłany przy wyłączonej grupie.');
    expect(form).not.toContain('SMS z prefiksem grupy trafia wyłącznie do klucza API tej grupy');
    expect(form).not.toContain('puste pole prefiksu');
  });

  it('opis „Jak działa SMS do grupy”: druga grupa jako druga integracja i porównanie bez względu na wielkość liter', async () => {
    const form = (await get('/integracje/nowa?rodzaj=sms_group&ustawienie=sms-grupa')).body;
    expect(form).toContain('Drugą grupę, na przykład biuro obok ekipy serwisowej, tworzy się jako drugą integrację na tym samym kluczu i tej samej usłudze, z innym prefiksem.');
    expect(form).toContain('Bramka porównuje prefiks bez względu na wielkość liter.');
    expect(form).not.toContain('to druga integracja');
    expect(form).not.toContain('nie ma znaczenia');
  });
});
