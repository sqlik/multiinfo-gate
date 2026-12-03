/**
 * SMS z prefiksem grupy należy do klucza grupy (1.15): webhook i integracje innych kluczy go nie otrzymują,
 * a grupy z problemem prefiksu nie rozsyłają i zostawiają wpis w dzienniku.
 */
import { randomBytes } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import { Receiver, type ReceiverDeps } from '../../src/inbound/receiver.ts';
import { defaultOutboundConfig, defaultSmsGroupConfig, type SmsGroupConfig } from '../../src/integrations/config.ts';
import { TemplateEngine } from '../../src/integrations/templates.ts';
import type { AdminNotifier } from '../../src/notifications/rules.ts';
import { IntegrationEventsRepo } from '../../src/store/integration-events.ts';
import { IntegrationGuardsRepo } from '../../src/store/integration-guards.ts';
import { IntegrationsRepo } from '../../src/store/integrations.ts';
import { MessageEventsRepo } from '../../src/store/message-events.ts';
import { NOW, SMS, buildReceiverDeps, keyInput } from './helpers.ts';

let db: ReturnType<typeof buildReceiverDeps>['db'];
let deps: ReceiverDeps;
let accountId: number;
let getSms: ReturnType<typeof buildReceiverDeps>['getSms'];
let confirmSms: ReturnType<typeof buildReceiverDeps>['confirmSms'];
let integrations: IntegrationsRepo;
let events: IntegrationEventsRepo;
let notified: Array<Parameters<AdminNotifier['notify']>>;
let monitoring: number;
let crm: number;
let alarmy: number;
let crmHook: number;

const groupOn = (apiKeyId: number, name: string, config: Partial<SmsGroupConfig>, over: { serviceId?: string; createdAt?: Date } = {}) => integrations.insert({
  name, kind: 'sms_group', apiKeyId, serviceId: over.serviceId ?? null, orig: null, preset: 'sms-grupa', enabled: 1,
  config: { ...defaultSmsGroupConfig(), recipients: [{ phone: '48601000011', name: '' }, { phone: '48601000012', name: '' }], ...config },
  secrets: {}, storePayloads: 0, createdAt: over.createdAt ?? NOW,
});

beforeEach(() => {
  ({ db, deps, accountId, getSms, confirmSms } = buildReceiverDeps());
  monitoring = deps.apiKeys.insert(keyInput(accountId, { name: 'Monitoring', keyPrefix: 'mon', webhookUrl: 'https://monitoring.example/hook' }));
  crm = deps.apiKeys.insert(keyInput(accountId, { name: 'CRM', keyPrefix: 'crm', webhookUrl: 'https://crm.example/hook' }));
  const mk = randomBytes(32);
  integrations = new IntegrationsRepo(db, mk);
  alarmy = groupOn(monitoring, 'Alarmy serwerowni', { mode: 'system', origs: ['Serwis-Net'], prefix: 'kod7319', text: { mode: 'sender_body' } });
  crmHook = integrations.insert({
    name: 'CRM zgłoszenia', kind: 'webhook_out', apiKeyId: crm, serviceId: null, orig: null, preset: 'webhook-wychodzacy', enabled: 1,
    config: { ...defaultOutboundConfig(), url: 'https://crm.example/zgloszenia', body: { mode: 'json', template: '{"text":{{ text | json }}}' } },
    secrets: {}, storePayloads: 0, createdAt: NOW,
  });
  events = new IntegrationEventsRepo(db, mk);
  notified = [];
  deps.integrations = integrations;
  deps.integrationEmit = {
    integrations, integrationEvents: events, guards: new IntegrationGuardsRepo(db), deliveries: deps.deliveries, jobs: deps.jobs, engine: new TemplateEngine(),
    notifier: { notify: (...args) => { notified.push(args); } },
    group: { accounts: deps.accounts, apiKeys: deps.apiKeys, messages: deps.messages, events: new MessageEventsRepo(db), jobs: deps.jobs, inbound: deps.inbound },
  };
});

const receive = async (over: Partial<typeof SMS>) => {
  getSms.mockResolvedValueOnce({ ...SMS, ...over });
  const out = await new Receiver(deps).pollOnce({ accountId, serviceId: '24138' }) as { kind: string; id: string };
  expect(out.kind).toBe('message');
  return deps.inbound.get(out.id)!;
};
/** Dostawy: klucz i integracja (null = webhook klucza). */
const deliveries = (inboundId: string) => (db.prepare('SELECT api_key_id AS keyId, integration_id AS integrationId FROM webhook_deliveries WHERE inbound_id = ? ORDER BY id')
  .all(inboundId) as Array<{ keyId: number; integrationId: number | null }>).map((d) => [d.keyId, d.integrationId]);
const sentCount = () => deps.messages.list({ limit: 50, offset: 0 }).length;
const log = (id: number) => events.list(id, 10).map((e) => [e.result, e.reason]);

describe('SMS z prefiksem grupy należy do klucza grupy', () => {
  it('1. SMS z prefiksem: webhook i grupa klucza grupy, nic dla drugiego klucza', async () => {
    const row = await receive({ sender: 'Serwis-Net', content: 'kod7319: awaria UPS' });
    expect(row).toMatchObject({ ownerKeyId: monitoring, groupId: alarmy });
    expect(deliveries(row.id)).toEqual([[monitoring, null]]);
    expect(sentCount()).toBe(2);
    expect(log(crmHook)).toEqual([]);
  });

  it('1a. prefiks inną wielkością liter i ze spacją zamiast dwukropka też należy do grupy', async () => {
    const row = await receive({ sender: 'Serwis-Net', content: 'KOD7319 awaria UPS' });
    expect(row.ownerKeyId).toBe(monitoring);
    expect(deliveries(row.id)).toEqual([[monitoring, null]]);
  });

  it('2. SMS bez prefiksu trafia do obu kluczy jak dotąd', async () => {
    const row = await receive({ sender: '48601000001', content: 'Dziękuję, jasne' });
    expect(row).toMatchObject({ ownerKeyId: null, groupId: null });
    expect(deliveries(row.id)).toEqual([[monitoring, null], [crm, null], [crm, crmHook]]);
  });

  it('3. prefiks od nieuprawnionego nadpisu trafia do obu kluczy, a grupa zapisuje nadawcę spoza listy', async () => {
    const row = await receive({ sender: 'Obcy', content: 'kod7319: awaria UPS' });
    expect(row.ownerKeyId).toBeNull();
    expect(deliveries(row.id)).toEqual([[monitoring, null], [crm, null], [crm, crmHook]]);
    expect(log(alarmy)).toEqual([['skipped', 'nadawca spoza listy: Obcy']]);
  });

  it('4. SMS zaległy i SMS ponad limit burzy nadal należą do klucza grupy', async () => {
    const stale = await receive({ miId: '30', sender: 'Serwis-Net', content: 'kod7319: stara awaria', receivedAt: '20260829050000' });
    expect(stale.ownerKeyId).toBe(monitoring);
    expect(deliveries(stale.id)).toEqual([[monitoring, null]]);
    expect(log(alarmy)[0]![0]).toBe('skipped');

    const row = integrations.get(alarmy)!;
    integrations.update(alarmy, {
      name: row.name, serviceId: null, orig: null, preset: row.preset, enabled: 1, storePayloads: 0,
      config: { ...(row.config as SmsGroupConfig), throttle: { limit: 1, windowMinutes: 10 } },
    }, NOW);
    await receive({ miId: '31', sender: 'Serwis-Net', content: 'kod7319: awaria 1' });
    const burst = await receive({ miId: '32', sender: 'Serwis-Net', content: 'kod7319: awaria 2' });
    expect(burst.ownerKeyId).toBe(monitoring);
    expect(deliveries(burst.id)).toEqual([[monitoring, null]]);
    expect(log(alarmy)[0]![0]).toBe('throttled');
    expect(log(crmHook)).toEqual([]);
  });

  it('5. konto bez przechowywania treści: właściciel ustalony z treści przed jej usunięciem', async () => {
    db.prepare('UPDATE accounts SET store_content = 0 WHERE id = ?').run(accountId);
    const row = await receive({ sender: 'Serwis-Net', content: 'kod7319: awaria UPS' });
    expect(row).toMatchObject({ ownerKeyId: monitoring, body: null });
    expect(deliveries(row.id)).toEqual([[monitoring, null]]);
  });

  it('1b. grupa innego klucza z konfiguracją, która nie przechodzi sprawdzenia, zapisuje wpis tylko o SMS-ie bez właściciela', async () => {
    const broken = groupOn(crm, 'Grupa surowa', { mode: 'system', origs: ['Serwis-Net'], prefix: 'zapas' });
    db.prepare(`UPDATE integrations SET config = json_set(config, '$.confirm.enabled', json('true')) WHERE id = ?`).run(broken);
    expect(integrations.getBroken(broken)).toBeDefined();
    await receive({ miId: '50', sender: 'Serwis-Net', content: 'kod7319: awaria UPS' });
    expect(log(broken)).toEqual([]);
    await receive({ miId: '51', sender: '48601000001', content: 'Dziękuję' });
    expect(log(broken)).toEqual([['error', 'konfiguracja nie przechodzi sprawdzenia']]);
  });

  it('6. grupa z wybraną inną usługą nie zabiera SMS-a z usługi, której nie nasłuchuje', async () => {
    integrations.remove(alarmy);
    groupOn(monitoring, 'Alarmy innej usługi', { mode: 'system', origs: ['Serwis-Net'], prefix: 'kod7319' }, { serviceId: '24139' });
    const row = await receive({ sender: 'Serwis-Net', content: 'kod7319: awaria UPS' });
    expect(row.ownerKeyId).toBeNull();
    expect(deliveries(row.id)).toEqual([[monitoring, null], [crm, null], [crm, crmHook]]);
  });
});

describe('grupy z problemem prefiksu', () => {
  it('7. grupa bez prefiksu nie rozsyła, zapisuje błąd i powiadamia najwyżej raz na godzinę', async () => {
    const dyzur = groupOn(crm, 'Dyżur IT', { senders: [{ phone: '48601000001', name: 'Ania' }], prefix: '' });
    const first = await receive({ miId: '40', sender: '48601000001', content: 'awaria pompy w hali B' });
    expect(sentCount()).toBe(0);
    expect(first.ownerKeyId).toBeNull();
    expect(log(dyzur)).toEqual([['error', 'grupa bez prefiksu']]);
    await receive({ miId: '41', sender: '48601000001', content: 'awaria pompy, ciąg dalszy' });
    expect(log(dyzur)).toEqual([['error', 'grupa bez prefiksu'], ['error', 'grupa bez prefiksu']]);
    const hour = Math.floor(NOW.getTime() / 3_600_000);
    expect(notified).toEqual([
      ['integration_error', `integration:${dyzur}`, 'Dyżur IT: grupa bez prefiksu', NOW, `prefiks:${dyzur}:${hour}`],
      ['integration_error', `integration:${dyzur}`, 'Dyżur IT: grupa bez prefiksu', NOW, `prefiks:${dyzur}:${hour}`],
    ]);
    // Wpis powstaje tylko wtedy, gdy grupa zadziałałaby przed 1.15: SMS od numeru spoza listy go nie zostawia.
    await receive({ miId: '42', sender: '48601000009', content: 'awaria' });
    expect(log(dyzur)).toHaveLength(2);
  });

  it('8. duplikat na innym kluczu: SMS należy do grupy, która zachowała prefiks, a duplikat zapisuje przyczynę', async () => {
    const duplikat = groupOn(crm, 'Alarmy zapasowe', { mode: 'system', origs: ['Serwis-Net'], prefix: 'KOD7319' }, { createdAt: new Date(NOW.getTime() + 1000) });
    expect(integrations.markPrefixDuplicates(NOW)).toEqual([{ id: duplikat, holderId: alarmy }]);
    const row = await receive({ sender: 'Serwis-Net', content: 'kod7319: awaria UPS' });
    expect(row.ownerKeyId).toBe(monitoring);
    expect(deliveries(row.id)).toEqual([[monitoring, null]]);
    expect(sentCount()).toBe(2);
    expect(log(duplikat)).toEqual([['error', 'prefiks używany przez grupę Alarmy serwerowni']]);
    expect(notified.map((n) => n[2])).toEqual(['Alarmy zapasowe: prefiks używany przez grupę Alarmy serwerowni']);
  });

  it('8a. po usunięciu grupy, która zachowała prefiks, duplikat podaje w dzienniku i powiadomieniu prefiks zwolniony', async () => {
    const duplikat = groupOn(crm, 'Alarmy zapasowe', { mode: 'system', origs: ['Serwis-Net'], prefix: 'KOD7319' }, { createdAt: new Date(NOW.getTime() + 1000) });
    expect(integrations.markPrefixDuplicates(NOW)).toEqual([{ id: duplikat, holderId: alarmy }]);
    integrations.remove(alarmy);
    expect(integrations.prefixTaken('KOD7319', duplikat, NOW)).toBeNull();
    const row = await receive({ sender: 'Serwis-Net', content: 'kod7319: awaria UPS' });
    expect(row.ownerKeyId).toBeNull();
    expect(log(duplikat)).toEqual([['error', 'prefiks zwolniony przez inną grupę']]);
    expect(notified.map((n) => n[2])).toEqual(['Alarmy zapasowe: prefiks zwolniony przez inną grupę']);
  });

  it('10. dwie grupy jednego klucza z tym samym prefiksem bez znacznika (zmiana bazy z pominięciem panelu): rozsyła wyłącznie starsza', async () => {
    expect(integrations.markPrefixDuplicates(NOW)).toEqual([]);
    const kopia = groupOn(monitoring, 'Alarmy kopia', { mode: 'system', origs: ['Serwis-Net'], prefix: 'KOD7319', recipients: [{ phone: '48601000013', name: '' }] },
      { createdAt: new Date(NOW.getTime() + 1000) });
    const row = await receive({ sender: 'Serwis-Net', content: 'kod7319: awaria UPS' });
    expect(row).toMatchObject({ ownerKeyId: monitoring, groupId: alarmy });
    expect(sentCount()).toBe(2);
    expect(log(kopia)).toEqual([['error', 'prefiks używany przez grupę Alarmy serwerowni']]);
    expect(notified.map((n) => n[2])).toEqual(['Alarmy kopia: prefiks używany przez grupę Alarmy serwerowni']);
  });

  it('11. dwie grupy dwóch kluczy bez znacznika: właściciela wybiera to samo pierwszeństwo, które zastosuje start', async () => {
    const starsza = groupOn(crm, 'Alarmy CRM', { mode: 'system', origs: ['Serwis-Net'], prefix: 'KOD7319' }, { createdAt: new Date(NOW.getTime() - 86_400_000) });
    expect(starsza).toBeGreaterThan(alarmy);
    const row = await receive({ sender: 'Serwis-Net', content: 'kod7319: awaria UPS' });
    expect(row).toMatchObject({ ownerKeyId: crm, groupId: starsza });
    expect(log(alarmy)).toEqual([['error', 'prefiks używany przez grupę Alarmy CRM']]);
    expect(integrations.markPrefixDuplicates(NOW)).toEqual([{ id: alarmy, holderId: starsza }]);
  });

  it('9. grupa na odwołanym kluczu nie zatrzymuje po starcie działającej grupy z tym samym prefiksem', async () => {
    const oldKey = deps.apiKeys.insert(keyInput(accountId, { name: 'Monitoring 2025', keyPrefix: 'mon0', webhookUrl: null, inboundSubscribed: 0 }));
    const stara = groupOn(oldKey, 'Alarmy serwerowni 2025', { mode: 'system', origs: ['Serwis-Net'], prefix: 'kod7319' }, { createdAt: new Date('2025-06-01T08:00:00Z') });
    deps.apiKeys.revoke(oldKey);
    expect(integrations.markPrefixDuplicates(NOW)).toEqual([{ id: stara, holderId: alarmy }]);
    const row = await receive({ sender: 'Serwis-Net', content: 'kod7319: awaria UPS' });
    expect(row.ownerKeyId).toBe(monitoring);
    expect(deliveries(row.id)).toEqual([[monitoring, null]]);
    expect(sentCount()).toBe(2);
  });
});

describe('kandydaci na właściciela SMS-a', () => {
  it('grupa wyłączona nie przejmuje SMS-a z jej prefiksem, więc otrzymują go oba klucze', async () => {
    integrations.setEnabled(alarmy, false, NOW);
    const row = await receive({ sender: 'Serwis-Net', content: 'kod7319: awaria UPS' });
    expect(row.ownerKeyId).toBeNull();
    expect(deliveries(row.id)).toEqual([[monitoring, null], [crm, null], [crm, crmHook]]);
  });

  it('grupa przy kluczu odwołanym nie przejmuje SMS-a, więc otrzymuje go CRM', async () => {
    deps.apiKeys.revoke(monitoring);
    const row = await receive({ sender: 'Serwis-Net', content: 'kod7319: awaria UPS' });
    expect(row.ownerKeyId).toBeNull();
    expect(deliveries(row.id)).toEqual([[crm, null], [crm, crmHook]]);
  });

  it('grupa przy kluczu wygasłym nie przejmuje SMS-a, więc otrzymuje go CRM', async () => {
    db.prepare('UPDATE api_keys SET expires_at = ? WHERE id = ?').run(new Date(NOW.getTime() - 60_000).toISOString(), monitoring);
    const row = await receive({ sender: 'Serwis-Net', content: 'kod7319: awaria UPS' });
    expect(row.ownerKeyId).toBeNull();
    expect(deliveries(row.id)).toEqual([[crm, null], [crm, crmHook]]);
  });

  it('odpowiedź na SMS powiadomienia bramki z prefiksem grupy nie ma właściciela ani grupy', async () => {
    groupOn(crm, 'Dyżur IT', { senders: [{ phone: '48601000001', name: 'Ania' }], prefix: 'dyzur' });
    deps.messages.insert({
      id: 'msg_sys', apiKeyId: monitoring, accountId, serviceId: '24138', dest: '48601000001', body: null, bodyHash: 'h', encoding: 'gsm',
      parts: 1, slots: 1, orig: null, costCenter: null, validTo: null, idempotencyKey: null,
      requestedBy: 'Powiadomienie bramki', system: 1, createdAt: new Date(NOW.getTime() - 60_000).toISOString(),
    });
    const row = await receive({ sender: '48601000001', content: 'dyzur awaria pompy w hali B' });
    expect(row).toMatchObject({ system: 1, ownerKeyId: null, groupId: null });
    expect(deliveries(row.id)).toEqual([]);
  });
});

describe('wpis o problemie prefiksu a zapis SMS-a', () => {
  const brokenGroup = (storePayloads: 0 | 1) => integrations.insert({
    name: 'Dyżur IT', kind: 'sms_group', apiKeyId: crm, serviceId: null, orig: null, preset: 'sms-grupa', enabled: 1,
    config: { ...defaultSmsGroupConfig(), senders: [{ phone: '48601000001', name: 'Ania' }], recipients: [{ phone: '48601000002', name: '' }], prefix: '' },
    secrets: {}, storePayloads, createdAt: NOW,
  });

  it('wyjątek zapisu wpisu nie cofa zapisu SMS-a ani dostaw, a SMS zostaje potwierdzony w Multiinfo', async () => {
    const dyzur = brokenGroup(0);
    const record = events.record.bind(events);
    events.record = (e) => {
      if (e.integrationId === dyzur) throw new Error('dysk pełny');
      return record(e);
    };
    const row = await receive({ miId: '22', sender: '48601000001', content: 'awaria pompy w hali B' });
    expect(row).toBeDefined();
    expect(deliveries(row.id)).toEqual([[monitoring, null], [crm, null], [crm, crmHook]]);
    expect(confirmSms).toHaveBeenCalledWith('22');
  });

  it.each([[0, false], [1, true]] as const)('przechowywanie ładunków %s: treść SMS-a w ładunku wpisu: %s', async (storePayloads, stored) => {
    const dyzur = brokenGroup(storePayloads);
    await receive({ sender: '48601000001', content: 'awaria pompy w hali B' });
    expect(log(dyzur)).toEqual([['error', 'grupa bez prefiksu']]);
    const payload = events.latestPayload(dyzur);
    if (stored) expect(payload).toContain('awaria pompy w hali B');
    else expect(payload).toBeNull();
  });
});
