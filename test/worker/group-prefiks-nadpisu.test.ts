import { randomBytes } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { defaultSmsGroupConfig, type SmsGroupConfig } from '../../src/integrations/config.ts';
import { TemplateEngine } from '../../src/integrations/templates.ts';
import { emitIntegrations } from '../../src/worker/integrations.ts';
import { openDatabase } from '../../src/store/db.ts';
import { AccountsRepo } from '../../src/store/accounts.ts';
import { ApiKeysRepo } from '../../src/store/api-keys.ts';
import { IntegrationEventsRepo } from '../../src/store/integration-events.ts';
import { IntegrationGuardsRepo } from '../../src/store/integration-guards.ts';
import { InboundMessagesRepo } from '../../src/store/inbound-messages.ts';
import { IntegrationsRepo } from '../../src/store/integrations.ts';
import { JobsRepo } from '../../src/store/jobs.ts';
import { MessageEventsRepo } from '../../src/store/message-events.ts';
import { MessagesRepo } from '../../src/store/messages.ts';
import { WebhookDeliveriesRepo } from '../../src/store/webhook-deliveries.ts';
import { accountInput } from '../store/helpers.ts';

/**
 * W trybie „Nadawca z systemu” prefiks jest jedynym sekretem grupy. SMS od uprawnionego nadpisu bez prefiksu
 * może być próbą jego odgadnięcia, dlatego bramka powiadamia administratora (z limitem reguły „Błąd integracji”).
 */

const NOW = new Date('2026-12-03T10:00:00Z');
let deps: Parameters<typeof emitIntegrations>[0];
let integrations: IntegrationsRepo;
let apiKeyId: number;
let messages: MessagesRepo;
const notify = vi.fn();

beforeEach(() => {
  notify.mockReset();
  const db = openDatabase(':memory:');
  const key = randomBytes(32);
  const accounts = new AccountsRepo(db, key);
  const accountId = accounts.insert(accountInput({ storeContent: 1 }));
  const apiKeys = new ApiKeysRepo(db, key);
  apiKeyId = apiKeys.insert({ accountId, name: 'k', keyHash: 'h', keyPrefix: 'p', defaultServiceId: '24138', defaultOrig: null, maxParts: 9, ratePerMin: 60, webhookUrl: null, webhookSecret: null, serviceIds: ['24138'] });
  integrations = new IntegrationsRepo(db, key);
  const inbound = new InboundMessagesRepo(db);
  inbound.insertIfNew({ id: 'in_1', accountId, serviceId: '24138', miId: '1', sender: 'FirmaX', dest: '7968', kind: 'text', body: 'x', bodyHash: 'h', protocolId: 0, codingScheme: 0, connectorId: null, relatedMessageId: null, receivedAt: NOW.toISOString(), createdAt: NOW.toISOString() });
  const jobs = new JobsRepo(db);
  messages = new MessagesRepo(db);
  deps = {
    integrations, integrationEvents: new IntegrationEventsRepo(db, key), guards: new IntegrationGuardsRepo(db),
    deliveries: new WebhookDeliveriesRepo(db, key), jobs, engine: new TemplateEngine(), notifier: { notify },
    group: { accounts, apiKeys, messages, events: new MessageEventsRepo(db), jobs, inbound },
  };
});

const group = (over: Partial<SmsGroupConfig> = {}) => integrations.insert({
  name: 'Alarmy', kind: 'sms_group', apiKeyId, serviceId: null, orig: null, preset: 'sms-grupa', enabled: 1,
  config: { ...defaultSmsGroupConfig(), mode: 'system', origs: ['Firma X'], recipients: [{ phone: '48601000002', name: '' }], prefix: 'kod7319', ...over },
  secrets: {}, storePayloads: 0, createdAt: NOW,
});
const received = (from: string, text: string) => ({ id: 'in_1', serviceId: '24138', from, to: '7968', kind: 'text', text, receivedAt: NOW.toISOString(), relatedMessageId: null });
const notifiedAbout = (id: number) => notify.mock.calls.filter((c) => c[1] === `integration:${id}`);

describe('odgadywanie prefiksu w trybie „Nadawca z systemu”', () => {
  it('seria chybionych prefiksów od uprawnionego nadpisu powiadamia administratora', () => {
    const g = group();
    for (const guess of ['Alert: test', 'alarm test', 'pilne test', 'serwis test', 'kod1234 test']) {
      emitIntegrations(deps, apiKeyId, 'message.received', received('FirmaX', guess), NOW, { inboundId: 'in_1' });
    }
    expect(messages.list({ limit: 10, offset: 0 })).toHaveLength(0);
    // Kolejka powiadomień przyjmuje jeden wpis na klucz `dedupKey`, więc zalew daje najwyżej jedno powiadomienie
    // na grupę w godzinie i nie zużywa limitu reguły „Błąd integracji” wspólnego dla wszystkich integracji.
    const hour = Math.floor(NOW.getTime() / 3_600_000);
    expect(notifiedAbout(g)).toEqual(Array(5).fill(['integration_error', `integration:${g}`, 'Alarmy: SMS od uprawnionego nadpisu FirmaX bez prefiksu grupy', NOW, `bez-prefiksu:${g}:${hour}`]));
  });

  it('chybiony prefiks od nadawcy spoza listy niczego nie zgłasza', () => {
    const g = group();
    emitIntegrations(deps, apiKeyId, 'message.received', received('48601000009', 'Alert: test'), NOW, { inboundId: 'in_1' });
    emitIntegrations(deps, apiKeyId, 'message.received', received('InnyNadpis', 'Alert: test'), NOW, { inboundId: 'in_1' });
    expect(notifiedAbout(g)).toEqual([]);
  });

  it('grupa w trybie osobnych list nie zgłasza SMS-a bez prefiksu od uprawnionego numeru', () => {
    const g = group({ mode: 'lists', origs: [], senders: [{ phone: '48601000001', name: '' }] });
    emitIntegrations(deps, apiKeyId, 'message.received', received('48601000001', 'Alert: test'), NOW, { inboundId: 'in_1' });
    expect(notifiedAbout(g)).toEqual([]);
  });
});
