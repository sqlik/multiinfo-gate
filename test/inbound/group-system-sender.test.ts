/**
 * Droga odbiornik → grupa dla nadpisu z kropką, myślnikiem, nawiasem i inną wielkością liter: odbiornik zapisuje
 * nadawcę przez normalizeSender, a grupa porównuje go przez origKey. Numer telefonu grupa w tym trybie pomija.
 */
import { randomBytes } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import { Receiver, type ReceiverDeps } from '../../src/inbound/receiver.ts';
import { defaultSmsGroupConfig } from '../../src/integrations/config.ts';
import { TemplateEngine } from '../../src/integrations/templates.ts';
import { IntegrationEventsRepo } from '../../src/store/integration-events.ts';
import { IntegrationGuardsRepo } from '../../src/store/integration-guards.ts';
import { IntegrationsRepo } from '../../src/store/integrations.ts';
import { MessageEventsRepo } from '../../src/store/message-events.ts';
import { NOW, SMS, buildReceiverDeps, keyInput } from './helpers.ts';

let db: ReturnType<typeof buildReceiverDeps>['db'];
let deps: ReceiverDeps;
let accountId: number;
let getSms: ReturnType<typeof buildReceiverDeps>['getSms'];
let groupId: number;
let events: IntegrationEventsRepo;

beforeEach(() => {
  ({ db, deps, accountId, getSms } = buildReceiverDeps());
  const keyId = deps.apiKeys.insert(keyInput(accountId, { inboundSubscribed: 0, webhookUrl: null, webhookSecret: null }));
  const mk = randomBytes(32);
  const integrations = new IntegrationsRepo(db, mk);
  groupId = integrations.insert({
    name: 'Alarmy serwerowni', kind: 'sms_group', apiKeyId: keyId, serviceId: null, orig: null, preset: 'sms-grupa', enabled: 1,
    config: {
      ...defaultSmsGroupConfig(), mode: 'system', origs: ['Serwis-Net'], prefix: 'kod7319',
      recipients: [{ phone: '48601000011', name: '' }, { phone: '48601000012', name: '' }], text: { mode: 'sender_body' },
    },
    secrets: {}, storePayloads: 0, createdAt: NOW,
  });
  events = new IntegrationEventsRepo(db, mk);
  deps.integrations = integrations;
  deps.integrationEmit = {
    integrations, integrationEvents: events, guards: new IntegrationGuardsRepo(db), deliveries: deps.deliveries, jobs: deps.jobs, engine: new TemplateEngine(),
    group: { accounts: deps.accounts, apiKeys: deps.apiKeys, messages: deps.messages, events: new MessageEventsRepo(db), jobs: deps.jobs, inbound: deps.inbound },
  };
});

const sent = () => deps.messages.list({ limit: 10, offset: 0 }).map((m) => [m.dest, m.body]).sort();

describe('odbiór SMS-a od nadpisu przez grupę w trybie system', () => {
  it.each(['Serwis-Net', 'SERWIS NET', 'serwis.net', 'Serwis (Net)'])('nadpis %j od Multiinfo trafia do odbiorców, podpisany zapisem administratora', async (sender) => {
    getSms.mockResolvedValue({ ...SMS, sender, content: 'kod7319: awaria UPS w serwerowni' });
    const out = await new Receiver(deps).pollOnce({ accountId, serviceId: '24138' }) as { id: string };
    expect(deps.inbound.get(out.id)!.sender).toBe(sender.replace(/[\s\-().]/g, ''));
    expect(sent()).toEqual([['48601000011', 'Serwis-Net: awaria UPS w serwerowni'], ['48601000012', 'Serwis-Net: awaria UPS w serwerowni']]);
    expect(events.list(groupId, 5).map((e) => [e.result, e.reason])).toEqual([['sent', '2 odbiorców']]);
  });
  it('numer telefonu z poprawnym prefiksem zostaje pominięty bez wysyłki i bez potwierdzenia', async () => {
    getSms.mockResolvedValue({ ...SMS, sender: '+48 601 000 001', content: 'kod7319: awaria UPS' });
    await new Receiver(deps).pollOnce({ accountId, serviceId: '24138' });
    expect(sent()).toEqual([]);
    expect(events.list(groupId, 5).map((e) => [e.result, e.reason])).toEqual([['skipped', 'nadawca spoza listy: 48601000001']]);
  });
});
