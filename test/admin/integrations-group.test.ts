import { beforeEach, describe, expect, it } from 'vitest';
import { defaultSmsGroupConfig } from '../../src/integrations/config.ts';
import { SYSTEM_CONFIRM_NOTE } from '../../src/integrations/group/confirm.ts';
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

describe('formularz SMS do grupy', () => {
  it('kafelek „Do grupy” prowadzi od razu do formularza w trybie prostym; zaawansowany pokazuje Liquid i warunek', async () => {
    const kind = (await get('/integracje/nowa')).body;
    expect(kind).toContain('href="/integracje/nowa?rodzaj=sms_group"');
    expect(kind).toContain('SMS do grupy');
    const redirect = await get('/integracje/nowa?rodzaj=sms_group');
    expect(redirect.statusCode).toBe(302);
    expect(redirect.headers.location).toBe('/integracje/nowa?rodzaj=sms_group&ustawienie=sms-grupa');
    const res = await get(redirect.headers.location as string);
    expect(res.statusCode).toBe(200);
    const form = res.body;
    for (const t of ['Numery uprawnione do pisania', 'Numery odbiorców', 'Numery członków', 'Prefiks', 'Sama treść', 'Nadawca i treść', 'Odsyłaj nadawcy potwierdzenie', 'data-show="mode=lists"', 'data-show="mode=closed"', 'Osobne listy', 'Grupa zamknięta', '20 numerów oznacza 20 wiadomości', 'Utwórz grupę', 'name="kind" value="sms_group"', 'Limit części', 'name="overflow" value="reject"']) expect(form).toContain(t);
    expect(form).not.toContain('Szablon Liquid');
    expect(form).not.toContain('Limit burzy');
    const adv = (await get('/integracje/nowa?rodzaj=sms_group&ustawienie=sms-grupa&tryb=zaawansowany')).body;
    for (const t of ['Szablon Liquid', 'Limit burzy', 'Limit części', 'Kiedy wysyłać', 'Próbka']) expect(adv).toContain(t);
  });
  it('zapis tworzy integrację sms_group ze znormalizowanymi listami, audytem i odświeżeniem odbiornika', async () => {
    const res = await create();
    expect(res.statusCode).toBe(302);
    const row = groupRow();
    expect(res.headers.location).toBe(`/integracje/${row.id}`);
    expect(row).toMatchObject({ name: 'Ekipa serwisowa', preset: 'sms-grupa', enabled: 1, apiKeyId });
    expect(row.config).toMatchObject({ mode: 'lists', senders: [{ phone: '48601000001', name: 'Ania' }], recipients: [{ phone: '48601000002', name: '' }, { phone: '48601000003', name: '' }], members: [], prefix: 'serwis', text: { mode: 'body' }, confirm: { enabled: false } });
    expect(h.refreshed.at(-1)).toEqual({ retryAccount: h.apiKeys.get(apiKeyId)!.accountId });
    expect(h.audit.list(5, 0)[0]).toMatchObject({ action: 'integracja.utworzenie', target: `integracja:${row.id}` });
    const detail = (await get(`/integracje/${row.id}`)).body;
    expect(detail).toContain('Grupa Ekipa serwisowa utworzona.');
  });
  it('błąd walidacji wraca formularzem z komunikatem i kodem 400, bez zapisu', async () => {
    const res = await create({ recipients: '' });
    expect(res.statusCode).toBe(400);
    expect(res.body).toContain('Podaj co najmniej jeden numer odbiorcy.');
    expect(res.body).toContain('>601 000 001 Ania</textarea>');
    expect(h.integrations.list()).toHaveLength(0);
    const bad = await create({ senders: '12 Jan' });
    expect(bad.statusCode).toBe(400);
    expect(bad.body).toContain('„12 Jan”');
    const dup = await create();
    expect(dup.statusCode).toBe(302);
    // Inny prefiks: ten sam dałby błąd unikalności prefiksu (1.15), a test sprawdza unikalność nazwy.
    const again = await create({ prefix: 'biuro' });
    expect(again.statusCode).toBe(400);
    expect(again.body).toContain('Integracja o tej nazwie już istnieje');
  });
  it('„Sprawdź” pokazuje podgląd bez zapisu: nadawca, prefiks, odbiorcy, SMS, potwierdzenie', async () => {
    const res = await create({ action: 'sprawdz', confirmEnabled: 'on', sampleText: 'Serwis: jutro odprawa' });
    expect(res.statusCode).toBe(200);
    for (const t of ['Nadawca na liście', 'Prefiks pasuje', 'jutro odprawa', '48601000002, 48601000003', 'Wysłano do 2 odbiorców', 'bez zapisu i bez wysyłki']) expect(res.body).toContain(t);
    expect(h.integrations.list()).toHaveLength(0);
    const foreign = await create({ action: 'sprawdz', sampleFrom: '+48 601 000 009', sampleText: 'halo' });
    expect(foreign.body).toContain('Nadawca spoza listy: wiadomość zostałaby pominięta');
    expect(foreign.body).toContain('Prefiks nie pasuje: wiadomość zostałaby pominięta');
    const blank = await create({ action: 'sprawdz' });
    expect(blank.body).toContain('Awaria pompy w hali B, proszę o kontakt');
  });
  it('szczegół pokazuje tryb, prefiks, listy i potwierdzenie; edycja odtwarza linie; próbka z dziennika wchodzi w pola', async () => {
    await create({ confirmEnabled: 'on' });
    const row = groupRow();
    const detail = (await get(`/integracje/${row.id}`)).body;
    for (const t of ['do grupy', 'osobne listy: 1 nadawca, 2 odbiorców', 'Ania (48601000001)', '48601000002, 48601000003', 'serwis', 'Potwierdzenie do nadawcy', 'sama treść', '<th style="width: 130px;">Nadawca</th>']) expect(detail).toContain(t);
    const edit = (await get(`/integracje/${row.id}/edytuj`)).body;
    expect(edit).toContain('48601000001 Ania');
    expect(edit).toContain('48601000002\n48601000003');
    expect(edit).toContain('Zapisz grupę');
    expect(edit).toContain('name="confirmEnabled" value="1" checked');
    const eventId = h.integrationEvents.record({ integrationId: row.id, at: NOW, result: 'skipped', reason: 'bez prefiksu', logLimit: 200, payload: JSON.stringify({ id: 'in_9', serviceId: '24138', from: '48601000001', to: '7968', kind: 'text', text: 'jutro odprawa', receivedAt: NOW.toISOString(), relatedMessageId: null }) });
    const withSample = (await get(`/integracje/${row.id}/edytuj?probka=${eventId}`)).body;
    expect(withSample).toContain('value="48601000001"');
    expect(withSample).toContain('>jutro odprawa</textarea>');
    expect(withSample).toContain('Szablon Liquid');
    const saved = await post(`/integracje/${row.id}/edytuj`, formBody({ mode: 'closed', members: '601000001 Ania\n601000002 Basia', name: 'Zespół', tryb: 'zaawansowany' }));
    expect(saved.statusCode).toBe(302);
    const after = h.integrations.get(row.id)!;
    expect(after.name).toBe('Zespół');
    expect(after.config).toMatchObject({ mode: 'closed', members: [{ phone: '48601000001', name: 'Ania' }, { phone: '48601000002', name: 'Basia' }], senders: [], recipients: [] });
    expect(h.audit.list(5, 0)[0]).toMatchObject({ action: 'integracja.edycja', meta: expect.objectContaining({ pola: expect.arrayContaining(['name', 'mode', 'members']) }) });
    const closedDetail = (await get(`/integracje/${row.id}`)).body;
    expect(closedDetail).toContain('grupa zamknięta: 2 członków');
    expect(closedDetail).toContain('Grupa Zespół zapisana.');
  });
  it('osobne listy: nazwy odbiorców w zapisie, szczegółach i edycji', async () => {
    await create({ recipients: '601 000 002 Marek Kowalski\n601000003' });
    const row = groupRow();
    expect(row.config).toMatchObject({ recipients: [{ phone: '48601000002', name: 'Marek Kowalski' }, { phone: '48601000003', name: '' }] });
    const detail = (await get(`/integracje/${row.id}`)).body;
    expect(detail).toContain('Marek Kowalski (48601000002), 48601000003');
    const edit = (await get(`/integracje/${row.id}/edytuj`)).body;
    expect(edit).toContain('48601000002 Marek Kowalski\n48601000003');
  });
  it('grupa z odbiorcami zapisanymi jako same numery: szczegóły, edycja i ponowny zapis z nazwami', async () => {
    await create();
    const row = groupRow();
    const legacy = { ...row.config, recipients: ['48601000002', '48601000003'] };
    h.db.prepare('UPDATE integrations SET config = ? WHERE id = ?').run(JSON.stringify(legacy), row.id);
    const detail = (await get(`/integracje/${row.id}`)).body;
    expect(detail).toContain('48601000002, 48601000003');
    const edit = (await get(`/integracje/${row.id}/edytuj`)).body;
    expect(edit).toContain('48601000002\n48601000003');
    const saved = await post(`/integracje/${row.id}/edytuj`, formBody({ recipients: '48601000002 Marek Kowalski\n48601000003' }));
    expect(saved.statusCode).toBe(302);
    const raw = JSON.parse((h.db.prepare('SELECT config FROM integrations WHERE id = ?').get(row.id) as { config: string }).config);
    expect(raw.recipients).toEqual([{ phone: '48601000002', name: 'Marek Kowalski' }, { phone: '48601000003', name: '' }]);
  });
  it('nazwy odbiorców są escapowane w szczegółach i w polu edycji', async () => {
    await create({ recipients: '601000002 Marek<script>alert(1)</script>' });
    const row = groupRow();
    expect(row.config).toMatchObject({ recipients: [{ phone: '48601000002', name: 'Marek<script>alert(1)</script>' }] });
    for (const url of [`/integracje/${row.id}`, `/integracje/${row.id}/edytuj`]) {
      const body = (await get(url)).body;
      expect(body).not.toContain('<script>alert(1)');
      expect(body).toContain('Marek&lt;script&gt;alert(1)&lt;/script&gt;');
    }
  });
  it('szczegół grupy nie podaje identyfikatora dla API ani konektora: grupy działają tylko przy SMS-ie od uprawnionego numeru', async () => {
    await create();
    const row = groupRow();
    const detail = (await get(`/integracje/${row.id}`)).body;
    expect(detail).not.toContain('grp_');
    expect(detail).not.toContain('Power Automate');
    expect(detail).not.toContain('Identyfikator w API');
  });

  it('edycja grupy z Liquidem otwiera się zaawansowana z wyjaśnieniem; odrzucanie nadmiaru zostaje w prostym', async () => {
    const id = h.integrations.insert({
      name: 'Kierownicy', kind: 'sms_group', apiKeyId, serviceId: null, orig: null, preset: 'sms-grupa', enabled: 1,
      config: { ...defaultSmsGroupConfig(), senders: [{ phone: '48601000001', name: '' }], recipients: [{ phone: '48601000002', name: '' }], overflow: 'reject', text: { mode: 'liquid', template: '{{ body }}' } }, secrets: {}, storePayloads: 0, createdAt: NOW,
    });
    const edit = (await get(`/integracje/${id}/edytuj`)).body;
    expect(edit).toContain('otwiera się w trybie zaawansowanym');
    expect(edit).toContain('Szablon Liquid');
    const plain = h.integrations.insert({
      name: 'Prosta', kind: 'sms_group', apiKeyId, serviceId: null, orig: null, preset: 'sms-grupa', enabled: 1,
      config: { ...defaultSmsGroupConfig(), senders: [{ phone: '48601000001', name: '' }], recipients: [{ phone: '48601000002', name: '' }], overflow: 'reject', maxParts: 3 }, secrets: {}, storePayloads: 0, createdAt: NOW,
    });
    const simple = (await get(`/integracje/${plain}/edytuj`)).body;
    expect(simple).not.toContain('otwiera się w trybie zaawansowanym');
    expect(simple).toContain('name="maxParts" type="number" min="1" max="9" value="3"');
    expect(simple).toContain('name="overflow" value="reject" checked');
    const detail = (await get(`/integracje/${id}`)).body;
    expect(detail).toContain('brak, grupa nie działa do chwili ustawienia prefiksu');
    expect(detail).toContain('nadmiar: odrzucenie');
  });
  it('lista: zakładka „Do grupy” i filtr rodzaj=grupa', async () => {
    await create();
    h.integrations.insert({ name: 'HA', kind: 'webhook_out', apiKeyId, serviceId: null, orig: null, preset: 'custom', enabled: 1, config: { condition: { mode: 'builder', rules: [] }, throttle: { limit: 10, windowMinutes: 10 }, eventLogLimit: 200, events: ['message.received'], url: 'https://ha.example/x', method: 'POST', headers: [], body: { mode: 'json', template: '{}' }, sign: false }, secrets: {}, storePayloads: 0, createdAt: NOW });
    const all = (await get('/integracje')).body;
    expect(all).toContain('>Do grupy</a>');
    expect(all).toContain('Ekipa serwisowa');
    expect(all).toContain('HA');
    const filtered = (await get('/integracje?rodzaj=grupa')).body;
    expect(filtered).toContain('Ekipa serwisowa');
    expect(filtered).not.toContain('>HA<');
    expect(filtered).toContain('<span class="tag">do grupy</span>');
  });
});

describe('tryb „Nadawca z systemu”', () => {
  const system = (over: Record<string, string | string[]> = {}) => create({ name: 'Alarmy serwerowni', mode: 'system', origs: 'Firma X', prefix: 'Alert', originAck: 'on', senders: '', ...over });
  it('formularz prosty: trzecie pole trybu, ostrzeżenie, pola trybu i podpowiedzi z właściwą widocznością', async () => {
    const form = (await get('/integracje/nowa?rodzaj=sms_group&ustawienie=sms-grupa')).body;
    for (const t of [
      'name="mode" value="system"', 'Nadawca z systemu', 'Nadpis nie potwierdza tożsamości nadawcy. Sieć komórkowa sprawdza kartę SIM telefonu',
      'name="origs"', 'Nadpisy uprawnione do pisania', 'placeholder="Dyspozytor"', 'Nie wpisuj nadpisów testowych ani ogólnych', 'name="originAck"',
      'Rozumiem, że nadpis nie potwierdza tożsamości nadawcy', 'data-show="mode=system"', 'data-show="mode!=closed"', 'data-show="mode!=system"',
      'Nadawca z systemu: aplikacja wysyła SMS z nadpisem, na przykład przez Twilio, a bramka rozsyła go do listy odbiorców.',
      'W tym trybie prefiks liczy co najmniej 5 znaków.', SYSTEM_CONFIRM_NOTE, 'Nadawcą jest nazwa przy numerze na liście, a bez nazwy numer albo nadpis',
      'W trybie „Nadawca z systemu” pisze aplikacja',
    ]) expect(form).toContain(t);
    const who = form.slice(form.indexOf('<summary>Kto i do kogo</summary>'), form.indexOf('<summary>Prefiks</summary>'));
    expect(who.indexOf('Nadpis nie potwierdza tożsamości nadawcy')).toBeGreaterThan(who.indexOf('name="mode" value="system"'));
    expect(who.indexOf('Nadpis nie potwierdza tożsamości nadawcy')).toBeLessThan(who.indexOf('name="senders"'));
    const adv = (await get('/integracje/nowa?rodzaj=sms_group&ustawienie=sms-grupa&tryb=zaawansowany')).body;
    for (const t of ['Przy dużej liście warto obniżyć limit burzy.', 'Numer albo nadpis nadawcy', 'placeholder="pierwszy numer albo nadpis z listy"']) expect(adv).toContain(t);
  });
  it('data-show stoi na zwykłym bloku, nie na polu .field, bo display: flex pola nadpisuje atrybut hidden', async () => {
    for (const url of ['/integracje/nowa?rodzaj=sms_group&ustawienie=sms-grupa', '/integracje/nowa?rodzaj=sms_group&ustawienie=sms-grupa&tryb=zaawansowany']) {
      const form = (await get(url)).body;
      expect(form).not.toMatch(/<[^>]*class="field"[^>]*data-show|<[^>]*data-show[^>]*class="field"/);
    }
  });
  it('zapis grupy w trybie system: nadpisy i odbiorcy, listy drugiego trybu puste, potwierdzenie wyłączone', async () => {
    const res = await system({ confirmEnabled: 'on' });
    expect(res.statusCode).toBe(302);
    expect(groupRow().config).toMatchObject({ mode: 'system', origs: ['Firma X'], senders: [], members: [], prefix: 'Alert', confirm: { enabled: false } });
  });
  it('bez pola potwierdzenia ostrzeżenia: 400 z komunikatem, bez zapisu', async () => {
    const res = await system({ originAck: '' });
    expect(res.statusCode).toBe(400);
    expect(res.body).toContain('Zaznacz pole „Rozumiem, że nadpis nie potwierdza tożsamości nadawcy”.');
    expect(res.body).toContain('>Firma X</textarea>');
    expect(h.integrations.list()).toHaveLength(0);
  });
  it('szczegóły grupy w trybie system: tryb z odmianą, nadpisy, odbiorcy, ostrzeżenie i brak potwierdzenia', async () => {
    await system();
    const detail = (await get(`/integracje/${groupRow().id}`)).body;
    for (const t of ['nadawca z systemu: 1 nadpis, 2 odbiorców', 'Nadpisy', 'Firma X', '48601000002, 48601000003', SYSTEM_CONFIRM_NOTE, 'Dostęp do grupy chroni prefiks']) expect(detail).toContain(t);
    await post(`/integracje/${groupRow().id}/edytuj`, formBody({ mode: 'system', origs: 'Firma X\nDyspozytor\nSerwerownia', prefix: 'Alert', originAck: 'on' }));
    expect((await get(`/integracje/${groupRow().id}`)).body).toContain('nadawca z systemu: 3 nadpisy, 2 odbiorców');
  });
  it('szczegóły grupy w trybie lists nie pokazują ostrzeżenia o nadpisie ani zdania o braku potwierdzenia', async () => {
    await create();
    const detail = (await get(`/integracje/${groupRow().id}`)).body;
    expect(detail).not.toContain('Dostęp do grupy chroni prefiks');
    expect(detail).not.toContain(SYSTEM_CONFIRM_NOTE);
  });
  it('edycja grupy w trybie system: pole ostrzeżenia zaznaczone, nadpisy w polu', async () => {
    await system();
    const edit = (await get(`/integracje/${groupRow().id}/edytuj`)).body;
    expect(edit).toContain('name="originAck" value="1" checked');
    expect(edit).toContain('>Firma X</textarea>');
    expect(edit).toContain('name="mode" value="system" checked');
  });
  it('„Sprawdź” w trybie system: nadpis z próbki na liście, prefiks pasuje, potwierdzenie niedostępne', async () => {
    const res = await system({ action: 'sprawdz', tryb: 'zaawansowany', sampleFrom: 'FirmaX', sampleText: 'Alert: awaria' });
    expect(res.statusCode).toBe(200);
    for (const t of ['Nadawca na liście', 'Prefiks pasuje', SYSTEM_CONFIRM_NOTE]) expect(res.body).toContain(t);
    expect(h.integrations.list()).toHaveLength(0);
  });
});
