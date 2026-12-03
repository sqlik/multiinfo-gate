/**
 * Grupa „Nadawca z systemu” z dwukropkiem w prefiksie zapisana przed 1.15. Po aktualizacji grupa nie rozsyła i nie
 * przejmuje SMS-a, dlatego pozostałe klucze nadal otrzymują SMS z dotychczasowym prefiksem. Po zapisie prefiksu bez
 * dwukropka (w odbiorniku przez `update`, w panelu przez formularz) SMS należy do klucza grupy i jest rozsyłany.
 * Test opisuje okres między aktualizacją a poprawką prefiksu, który opisuje też dokumentacja (problemy.md#grupa-prefiks).
 */
import { randomBytes } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import { Receiver, type ReceiverDeps } from '../../src/inbound/receiver.ts';
import { defaultSmsGroupConfig, type SmsGroupConfig } from '../../src/integrations/config.ts';
import { TemplateEngine } from '../../src/integrations/templates.ts';
import { IntegrationEventsRepo } from '../../src/store/integration-events.ts';
import { IntegrationGuardsRepo } from '../../src/store/integration-guards.ts';
import { IntegrationsRepo } from '../../src/store/integrations.ts';
import { MessageEventsRepo } from '../../src/store/message-events.ts';
import { startAdminHarness, seedAccount, type AdminHarness } from '../helpers/admin-app.ts';
import { NOW, SMS, buildReceiverDeps, keyInput } from '../inbound/helpers.ts';

const SYSTEM = (prefix: string): SmsGroupConfig => ({
  ...defaultSmsGroupConfig(), mode: 'system', origs: ['Serwis-Net'], prefix,
  recipients: [{ phone: '48601000011', name: '' }, { phone: '48601000012', name: '' }],
});

describe('odbiornik: grupa z dwukropkiem przed poprawką i po niej', () => {
  let db: ReturnType<typeof buildReceiverDeps>['db'];
  let deps: ReceiverDeps;
  let accountId: number;
  let getSms: ReturnType<typeof buildReceiverDeps>['getSms'];
  let integrations: IntegrationsRepo;
  let events: IntegrationEventsRepo;
  let monitoring: number;
  let crm: number;
  let alarmy: number;

  beforeEach(() => {
    ({ db, deps, accountId, getSms } = buildReceiverDeps());
    monitoring = deps.apiKeys.insert(keyInput(accountId, { name: 'Monitoring', keyPrefix: 'mon', webhookUrl: 'https://monitoring.example/hook' }));
    crm = deps.apiKeys.insert(keyInput(accountId, { name: 'CRM', keyPrefix: 'crm', webhookUrl: 'https://crm.example/hook' }));
    const mk = randomBytes(32);
    integrations = new IntegrationsRepo(db, mk);
    alarmy = integrations.insert({
      name: 'Alarmy serwerowni', kind: 'sms_group', apiKeyId: monitoring, serviceId: null, orig: null, preset: 'sms-grupa', enabled: 1,
      config: SYSTEM('w7Rk2p:'), secrets: {}, storePayloads: 0, createdAt: NOW,
    });
    events = new IntegrationEventsRepo(db, mk);
    deps.integrations = integrations;
    deps.integrationEmit = {
      integrations, integrationEvents: events, guards: new IntegrationGuardsRepo(db), deliveries: deps.deliveries, jobs: deps.jobs, engine: new TemplateEngine(),
      group: { accounts: deps.accounts, apiKeys: deps.apiKeys, messages: deps.messages, events: new MessageEventsRepo(db), jobs: deps.jobs, inbound: deps.inbound },
    };
  });

  const receive = async (miId: string, content: string) => {
    getSms.mockResolvedValueOnce({ ...SMS, miId, sender: 'Serwis-Net', content });
    const out = await new Receiver(deps).pollOnce({ accountId, serviceId: '24138' }) as { kind: string; id: string };
    expect(out.kind).toBe('message');
    return deps.inbound.get(out.id)!;
  };
  const keysDelivered = (inboundId: string) => (db.prepare('SELECT api_key_id AS k FROM webhook_deliveries WHERE inbound_id = ? ORDER BY id')
    .all(inboundId) as Array<{ k: number }>).map((d) => d.k);
  const sent = () => deps.messages.list({ limit: 50, offset: 0 }).length;

  it('przed poprawką: brak rozesłania, wpis „prefiks zawiera dwukropek”, SMS bez właściciela trafia także do CRM', async () => {
    const row = await receive('70', 'w7Rk2p: awaria UPS');
    expect(row.ownerKeyId).toBeNull();
    expect(keysDelivered(row.id)).toEqual([monitoring, crm]);
    expect(sent()).toBe(0);
    expect(events.list(alarmy, 5).map((e) => [e.result, e.reason])).toEqual([['error', 'prefiks zawiera dwukropek']]);
  });

  it('po zapisie prefiksu bez dwukropka: SMS w dotychczasowej postaci należy do Monitoringu i jest rozesłany, CRM go nie otrzymuje', async () => {
    const row = integrations.get(alarmy)!;
    integrations.update(alarmy, {
      name: row.name, serviceId: null, orig: null, preset: row.preset, enabled: 1, storePayloads: 0, config: SYSTEM('w7Rk2p'),
    }, NOW);
    const after = await receive('71', 'w7Rk2p: awaria UPS');
    expect(after.ownerKeyId).toBe(monitoring);
    expect(keysDelivered(after.id)).toEqual([monitoring]);
    expect(sent()).toBe(2);
  });
});

describe('panel: grupa „Nadawca z systemu” z dwukropkiem otwiera się w formularzu i wraca do działania po zapisie', () => {
  const AT = new Date('2026-12-03T10:00:00Z');
  let h: AdminHarness;
  let apiKeyId: number;

  beforeEach(async () => {
    h = await startAdminHarness(AT);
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

  it('formularz zawiera dotychczasowy prefiks, nadpisy i zaznaczone potwierdzenie ryzyka; zapis bez dwukropka usuwa błąd', async () => {
    const id = h.integrations.insert({
      name: 'Alarmy serwerowni', kind: 'sms_group', apiKeyId, serviceId: null, orig: null, preset: 'sms-grupa', enabled: 1,
      config: SYSTEM('w7Rk2p:'), secrets: {}, storePayloads: 0, createdAt: AT,
    });
    expect((await get(`/integracje/${id}`)).body).toContain('prefiks zawiera dwukropek');
    const form = (await get(`/integracje/${id}/edytuj`)).body;
    expect(form).toContain('name="prefix" value="w7Rk2p:"');
    expect(form).toContain('Serwis-Net</textarea>');
    expect(form).toMatch(/name="originAck" value="1"[^>]*checked/);
    const res = await post(`/integracje/${id}/edytuj`, {
      name: 'Alarmy serwerowni', apiKeyId: String(apiKeyId), serviceId: '', orig: '', enabled: '1', mode: 'system', origs: 'Serwis-Net', originAck: '1',
      senders: '', recipients: '601000011\n601000012', members: '', prefix: 'w7Rk2p', textMode: 'body', textTemplate: '', maxParts: '1',
      overflow: 'truncate', throttleLimit: '10', throttleWindow: '10', eventLogLimit: '200', conditionMode: 'builder', tryb: 'prosty',
      sampleFrom: '', sampleText: '', action: 'zapisz',
    });
    expect(res.statusCode).toBe(302);
    const detail = (await get(`/integracje/${id}`)).body;
    expect(detail).not.toContain('błąd konfiguracji');
    expect((h.integrations.get(id)!.config as SmsGroupConfig).prefix).toBe('w7Rk2p');
  });
});
