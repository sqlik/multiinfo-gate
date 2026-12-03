import { randomBytes } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Receiver, type ReceiverDeps } from '../../src/inbound/receiver.ts';
import { NOW, SMS, buildReceiverDeps, keyInput } from './helpers.ts';
import { defaultOutboundConfig, defaultSmsGroupConfig, type SmsGroupConfig } from '../../src/integrations/config.ts';
import { MessageEventsRepo } from '../../src/store/message-events.ts';
import { TemplateEngine } from '../../src/integrations/templates.ts';
import { IntegrationEventsRepo } from '../../src/store/integration-events.ts';
import { IntegrationGuardsRepo } from '../../src/store/integration-guards.ts';
import { IntegrationsRepo } from '../../src/store/integrations.ts';

/**
 * Integracja, której konfiguracja nie przechodzi sprawdzenia (zapis poza panelem albo powrót z nowszej wersji),
 * nie może zatrzymać odbioru: wiadomość zostaje zapisana i potwierdzona, pozostałe integracje działają,
 * a popsuta grupa niczego nie wysyła, tylko zostawia wpis w dzienniku i powiadomienie o błędzie.
 */

let db: ReturnType<typeof buildReceiverDeps>['db'];
let deps: ReceiverDeps;
let receiver: Receiver;
let accountId: number;
let getSms: ReturnType<typeof buildReceiverDeps>['getSms'];
let confirmSms: ReturnType<typeof buildReceiverDeps>['confirmSms'];
let integrations: IntegrationsRepo;
let keyId: number;
let notify: ReturnType<typeof vi.fn>;
let events: IntegrationEventsRepo;
const target = () => ({ accountId, serviceId: '24138' });
const recipients = [{ phone: '48601000002', name: '' }, { phone: '48601000003', name: '' }];

beforeEach(() => {
  ({ db, deps, accountId, getSms, confirmSms } = buildReceiverDeps());
  receiver = new Receiver(deps);
  keyId = deps.apiKeys.insert(keyInput(accountId, { inboundSubscribed: 0, webhookUrl: null, webhookSecret: null }));
  const mk = randomBytes(32);
  integrations = new IntegrationsRepo(db, mk);
  deps.integrations = integrations;
  notify = vi.fn();
  events = new IntegrationEventsRepo(db, mk);
  deps.integrationEmit = {
    integrations, integrationEvents: events, notifier: { notify } as never, guards: new IntegrationGuardsRepo(db), deliveries: deps.deliveries, jobs: deps.jobs,
    engine: new TemplateEngine(),
    group: { accounts: deps.accounts, apiKeys: deps.apiKeys, messages: deps.messages, events: new MessageEventsRepo(db), jobs: deps.jobs, inbound: deps.inbound },
  };
});

const group = (name: string, over: Partial<SmsGroupConfig>) => integrations.insert({
  name, kind: 'sms_group', apiKeyId: keyId, serviceId: null, orig: null, preset: 'sms-grupa', enabled: 1,
  config: { ...defaultSmsGroupConfig(), ...over }, secrets: {}, storePayloads: 0, createdAt: NOW,
});
const hook = () => integrations.insert({
  name: 'Webhook', kind: 'webhook_out', apiKeyId: keyId, serviceId: null, orig: null, preset: 'custom', enabled: 1,
  config: { ...defaultOutboundConfig(), url: 'https://crm.example/hook', events: ['message.received'], body: { mode: 'json', template: '{"from": {{ from | json }}}' } }, secrets: {}, storePayloads: 0, createdAt: NOW,
});
const rawPatch = (id: number, path: string, json: string) => db.prepare(`UPDATE integrations SET config = json_set(config, '${path}', json(?)) WHERE id = ?`).run(json, id);
const sentBy = (integrationId: number) => deps.messages.list({ limit: 100, offset: 0 }).filter((m) => m.integrationId === integrationId).map((m) => m.dest).sort();
const allDests = () => deps.messages.list({ limit: 100, offset: 0 }).map((m) => m.dest);

/** Wspólny scenariusz: poprawna grupa system „A”, popsuta grupa „B” i webhook na tym samym kluczu. */
async function scenario(breakB: (id: number) => void, text = 'Alert: serwer padl') {
  const good = group('A poprawna', { mode: 'system', origs: ['Firma X'], recipients, prefix: 'Alert' });
  const broken = group('B surowa', { mode: 'system', origs: ['Firma X'], recipients: [{ phone: '48601000009', name: '' }], prefix: 'Alert' });
  breakB(broken);
  const webhook = hook();
  getSms.mockResolvedValue({ ...SMS, sender: 'Firma X', content: text });
  const out = await receiver.pollOnce(target());
  return { out, good, broken, webhook };
}

describe('konfiguracja grupy, która nie przechodzi sprawdzenia, nie zatrzymuje odbioru', () => {
  it('system z confirm.enabled: true: odbiór działa, poprawna grupa rozsyła, nic nie trafia na nadpis', async () => {
    const { out, good, broken, webhook } = await scenario((id) => rawPatch(id, '$.confirm.enabled', 'true'));
    expect(out).toMatchObject({ kind: 'message', duplicate: false });
    const id = (out as { id: string }).id;
    expect(deps.inbound.get(id)).toBeDefined();
    expect(confirmSms).toHaveBeenCalledWith('22');
    expect(sentBy(good)).toEqual(['48601000002', '48601000003']);
    expect(sentBy(broken)).toEqual([]);
    expect(allDests().every((d) => /^\d+$/.test(d))).toBe(true);
    expect(deps.deliveries.listForInbound(id).map((d) => d.integrationId)).toEqual([webhook]);
    // Kolumna „Nadawca” dziennika: nadpis w postaci z odbiornika, jak we wpisach poprawnej grupy.
    expect(events.list(broken, 10).map((e) => [e.result, e.reason, e.inboundId, e.sourceIp])).toEqual([['error', 'konfiguracja nie przechodzi sprawdzenia', id, 'FirmaX']]);
    expect(notify).toHaveBeenCalledWith('integration_error', `integration:${broken}`, 'B surowa: konfiguracja nie przechodzi sprawdzenia', NOW,
      `konfiguracja:${broken}:${Math.floor(NOW.getTime() / 3_600_000)}`);
  });

  it('system z pustym prefiksem (krótszym niż 5 znaków): popsuta grupa nie rozsyła, reszta odbioru działa', async () => {
    // Pusty prefiks przepuściłby każdą treść, więc grupa B rozesłałaby SMS do 48601000009, gdyby działała.
    const { out, good, broken } = await scenario((id) => rawPatch(id, '$.prefix', '""'));
    expect(out).toMatchObject({ kind: 'message', duplicate: false });
    expect(confirmSms).toHaveBeenCalledWith('22');
    expect(sentBy(good)).toEqual(['48601000002', '48601000003']);
    expect(sentBy(broken)).toEqual([]);
  });

  it('tryb nieznany tej wersji (powrót z nowszej wersji): odbiór działa, grupa nie działa', async () => {
    const { out, good, broken } = await scenario((id) => rawPatch(id, '$.mode', '"nowy"'));
    expect(out).toMatchObject({ kind: 'message', duplicate: false });
    expect(confirmSms).toHaveBeenCalledWith('22');
    expect(sentBy(good)).toEqual(['48601000002', '48601000003']);
    expect(sentBy(broken)).toEqual([]);
  });
});
