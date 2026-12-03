import { beforeEach, describe, expect, it } from 'vitest';
import { ProviderError } from '../../src/multiinfo/response.ts';
import { Receiver, RELATED_WINDOW_MS, type ReceiverDeps } from '../../src/inbound/receiver.ts';
import { randomBytes } from 'node:crypto';
import { NOW, SMS, buildReceiverDeps, keyInput } from './helpers.ts';
import { defaultOutboundConfig, defaultSmsGroupConfig } from '../../src/integrations/config.ts';
import { MessageEventsRepo } from '../../src/store/message-events.ts';
import { sha256Hex } from '../../src/text/hash.ts';
import { TemplateEngine } from '../../src/integrations/templates.ts';
import { IntegrationEventsRepo } from '../../src/store/integration-events.ts';
import { IntegrationGuardsRepo } from '../../src/store/integration-guards.ts';
import { IntegrationsRepo } from '../../src/store/integrations.ts';

let db: ReturnType<typeof buildReceiverDeps>['db'];
let deps: ReceiverDeps;
let receiver: Receiver;
let accountId: number;
let getSms: ReturnType<typeof buildReceiverDeps>['getSms'];
let confirmSms: ReturnType<typeof buildReceiverDeps>['confirmSms'];
const target = () => ({ accountId, serviceId: '24138' });

beforeEach(() => {
  ({ db, deps, accountId, getSms, confirmSms } = buildReceiverDeps());
  receiver = new Receiver(deps);
});

describe('Receiver.pollOnce', () => {
  it('pusta odpowiedź: odnotowuje pytanie, nic nie zapisuje, nie potwierdza', async () => {
    getSms.mockResolvedValue(null);
    expect(await receiver.pollOnce(target())).toEqual({ kind: 'empty' });
    expect(deps.services.states(accountId)[0]!.lastPollAt).toBe(NOW.toISOString());
    expect(confirmSms).not.toHaveBeenCalled();
    expect(getSms).toHaveBeenCalledWith('24138', 60_000, undefined);
  });

  it('wiadomość: zapis, webhook dla każdego subskrybenta, potem potwierdzenie', async () => {
    deps.apiKeys.insert(keyInput(accountId));
    deps.apiKeys.insert(keyInput(accountId, { keyPrefix: 'p2', name: 'drugi' }));
    deps.apiKeys.insert(keyInput(accountId, { keyPrefix: 'p3', name: 'nie subskrybuje', inboundSubscribed: 0 }));
    getSms.mockResolvedValue(SMS);
    const out = await receiver.pollOnce(target());
    expect(out).toMatchObject({ kind: 'message', duplicate: false });
    const id = (out as { id: string }).id;
    const row = deps.inbound.get(id)!;
    expect(row).toMatchObject({ miId: '22', sender: '48601000001', dest: '7968', body: 'Dziekuje, jasne', receivedAt: '2026-08-29T07:14:00.000Z' });
    expect(id).toMatch(/^in_[0-9a-f]{20}$/);
    const deliveries = deps.deliveries.listForInbound(id);
    expect(deliveries).toHaveLength(2);
    expect(JSON.parse(deliveries[0]!.payload)).toMatchObject({ event: 'message.received', id, serviceId: '24138', from: '48601000001', to: '7968', kind: 'text', text: 'Dziekuje, jasne', relatedMessageId: null });
    expect(deps.jobs.depth()).toBe(2);
    expect(confirmSms).toHaveBeenCalledWith('22');
    expect(deps.services.states(accountId)[0]!.lastReceivedAt).toBe(NOW.toISOString());
  });

  it('integracja wychodząca klucza bez subskrypcji dostaje dostawę obok webhooka subskrybenta', async () => {
    deps.apiKeys.insert(keyInput(accountId));
    const quiet = deps.apiKeys.insert(keyInput(accountId, { keyPrefix: 'p2', name: 'tylko integracja', inboundSubscribed: 0, webhookUrl: null, webhookSecret: null }));
    const mk = randomBytes(32);
    const integrations = new IntegrationsRepo(db, mk);
    const integrationId = integrations.insert({
      name: 'HA', kind: 'webhook_out', apiKeyId: quiet, serviceId: null, orig: null, preset: 'custom', enabled: 1,
      config: { ...defaultOutboundConfig(), url: 'https://ha.example/api/webhook/x', body: { mode: 'json', template: '{"from": {{ from | json }}, "text": {{ text | json }}}' } },
      secrets: {}, storePayloads: 0, createdAt: NOW,
    });
    deps.integrations = integrations;
    deps.integrationEmit = { integrations, integrationEvents: new IntegrationEventsRepo(db, mk), guards: new IntegrationGuardsRepo(db), deliveries: deps.deliveries, jobs: deps.jobs, engine: new TemplateEngine() };
    getSms.mockResolvedValue(SMS);
    const out = await receiver.pollOnce(target());
    const id = (out as { id: string }).id;
    const deliveries = deps.deliveries.listForInbound(id);
    expect(deliveries).toHaveLength(2);
    const own = deliveries.find((d) => d.integrationId === integrationId)!;
    expect(own.apiKeyId).toBe(quiet);
    expect(JSON.parse(own.payload)).toEqual({ from: '48601000001', text: 'Dziekuje, jasne' });
    expect(deps.jobs.depth()).toBe(2);
  });

  it('kolejność: potwierdzenie dopiero po zapisie', async () => {
    deps.apiKeys.insert(keyInput(accountId));
    const order: string[] = [];
    getSms.mockResolvedValue(SMS);
    confirmSms.mockImplementation(async () => { order.push(`confirm:${deps.inbound.list({ limit: 1, offset: 0 }).length}`); });
    await receiver.pollOnce(target());
    expect(order).toEqual(['confirm:1']);
  });

  it('duplikat po identyfikatorze MI: bez webhooków, ale z potwierdzeniem', async () => {
    deps.apiKeys.insert(keyInput(accountId));
    getSms.mockResolvedValue(SMS);
    await receiver.pollOnce(target());
    const again = await receiver.pollOnce(target());
    expect(again).toMatchObject({ kind: 'message', duplicate: true });
    expect(deps.inbound.list({ limit: 10, offset: 0 })).toHaveLength(1);
    expect(deps.jobs.depth()).toBe(1);
    expect(confirmSms).toHaveBeenCalledTimes(2);
  });

  it('okno powiązania to 48 godzin - na numerach testowych 7 dni dawało fałszywe „odpowiedzi” (2026-08-29)', () => {
    expect(RELATED_WINDOW_MS).toBe(48 * 3600_000);
  });

  it('wiąże z ostatnią wysłaną na ten numer z tej usługi w oknie 48 godzin', async () => {
    deps.apiKeys.insert(keyInput(accountId));
    const keyId = deps.apiKeys.list()[0]!.id;
    const msg = (id: string, createdAt: string, serviceId = '24138') => deps.messages.insert({
      id, apiKeyId: keyId, accountId, serviceId, dest: '48601000001', body: null, bodyHash: 'h', encoding: 'gsm',
      parts: 1, slots: 1, orig: null, costCenter: null, validTo: null, idempotencyKey: null, createdAt,
    });
    msg('msg_stara', new Date(NOW.getTime() - RELATED_WINDOW_MS - 1000).toISOString());
    msg('msg_sprzed_3_dni', new Date(NOW.getTime() - 3 * 86_400_000).toISOString());
    msg('msg_a', new Date(NOW.getTime() - 3600_000).toISOString());
    msg('msg_b', new Date(NOW.getTime() - 60_000).toISOString());
    msg('msg_inna', new Date(NOW.getTime() - 1000).toISOString(), '24902');
    getSms.mockResolvedValue(SMS);
    const out = await receiver.pollOnce(target()) as { id: string };
    expect(deps.inbound.get(out.id)!.relatedMessageId).toBe('msg_b');
    expect(JSON.parse(deps.deliveries.listForInbound(out.id)[0]!.payload).relatedMessageId).toBe('msg_b');
  });

  describe('odpowiedź administratora na SMS powiadomienia bramki', () => {
    const systemSms = (keyId: number, createdAt: string, system: 0 | 1 = 1, id = 'msg_sys') => deps.messages.insert({
      id, apiKeyId: keyId, accountId, serviceId: '24138', dest: '48601000001', body: null, bodyHash: 'h', encoding: 'gsm',
      parts: 1, slots: 1, orig: null, costCenter: null, validTo: null, idempotencyKey: null,
      requestedBy: 'Powiadomienie bramki', system, createdAt,
    });
    const withIntegration = (keyId: number) => {
      const mk = randomBytes(32);
      const integrations = new IntegrationsRepo(db, mk);
      integrations.insert({
        name: 'Helpdesk', kind: 'webhook_out', apiKeyId: keyId, serviceId: null, orig: null, preset: 'custom', enabled: 1,
        config: { ...defaultOutboundConfig(), url: 'https://helpdesk.example/hook', body: { mode: 'json', template: '{"from": {{ from | json }}}' } },
        secrets: {}, storePayloads: 0, createdAt: NOW,
      });
      deps.integrations = integrations;
      deps.integrationEmit = { integrations, integrationEvents: new IntegrationEventsRepo(db, mk), guards: new IntegrationGuardsRepo(db), deliveries: deps.deliveries, jobs: deps.jobs, engine: new TemplateEngine() };
    };

    it('zostaje tylko w panelu: bez webhooka subskrybenta, bez integracji, oznaczona jako systemowa', async () => {
      const keyId = deps.apiKeys.insert(keyInput(accountId));
      withIntegration(keyId);
      systemSms(keyId, new Date(NOW.getTime() - 60_000).toISOString());
      getSms.mockResolvedValue({ ...SMS, content: 'Przyjalem, loguje sie' });
      const out = await receiver.pollOnce(target()) as { id: string };
      const row = deps.inbound.get(out.id)!;
      expect(row).toMatchObject({ system: 1, relatedMessageId: 'msg_sys', body: 'Przyjalem, loguje sie' });
      expect(deps.deliveries.listForInbound(out.id)).toEqual([]);
      expect(deps.jobs.depth()).toBe(0);
      expect(confirmSms).toHaveBeenCalledWith('22');
    });

    it('wiadomość wysłana przez aplikację po SMS-ie powiadomienia przywraca zwykłą obsługę odpowiedzi', async () => {
      const keyId = deps.apiKeys.insert(keyInput(accountId));
      systemSms(keyId, new Date(NOW.getTime() - 3600_000).toISOString());
      systemSms(keyId, new Date(NOW.getTime() - 60_000).toISOString(), 0, 'msg_app');
      getSms.mockResolvedValue(SMS);
      const out = await receiver.pollOnce(target()) as { id: string };
      expect(deps.inbound.get(out.id)).toMatchObject({ system: 0, relatedMessageId: 'msg_app' });
      expect(deps.deliveries.listForInbound(out.id)).toHaveLength(1);
    });
  });

  it('konto bez przechowywania treści: skrót w bazie, treść w dostawie, dostawa do wyczyszczenia', async () => {
    db.prepare('UPDATE accounts SET store_content = 0').run();
    deps.apiKeys.insert(keyInput(accountId));
    getSms.mockResolvedValue(SMS);
    const out = await receiver.pollOnce(target()) as { id: string };
    expect(deps.inbound.get(out.id)!.body).toBeNull();
    expect(deps.inbound.get(out.id)!.bodyHash).toHaveLength(64);
    const d = deps.deliveries.listForInbound(out.id)[0]!;
    expect(JSON.parse(d.payload).text).toBe('Dziekuje, jasne');
    expect(d.scrubAfter).toBe(1);
  });

  it('konto bez przechowywania treści: grupa SMS dostaje treść, bo działa przed czyszczeniem; odebrana zostaje bez treści', async () => {
    db.prepare('UPDATE accounts SET store_content = 0').run();
    const keyId = deps.apiKeys.insert(keyInput(accountId, { inboundSubscribed: 0, webhookUrl: null, webhookSecret: null }));
    const mk = randomBytes(32);
    const integrations = new IntegrationsRepo(db, mk);
    const groupId = integrations.insert({
      name: 'Grupa', kind: 'sms_group', apiKeyId: keyId, serviceId: null, orig: null, preset: 'sms-grupa', enabled: 1,
      config: { ...defaultSmsGroupConfig(), senders: [{ phone: '48601000001', name: '' }], recipients: [{ phone: '48601000002', name: '' }], prefix: 'serwis', confirm: { enabled: true } },
      secrets: {}, storePayloads: 0, createdAt: NOW,
    });
    deps.integrations = integrations;
    deps.integrationEmit = {
      integrations, integrationEvents: new IntegrationEventsRepo(db, mk), guards: new IntegrationGuardsRepo(db), deliveries: deps.deliveries, jobs: deps.jobs, engine: new TemplateEngine(),
      group: { accounts: deps.accounts, apiKeys: deps.apiKeys, messages: deps.messages, events: new MessageEventsRepo(db), jobs: deps.jobs, inbound: deps.inbound },
    };
    getSms.mockResolvedValue({ ...SMS, content: 'serwis Dziekuje, jasne' });
    const out = await receiver.pollOnce(target()) as { id: string };
    expect(deps.inbound.get(out.id)!.body).toBeNull();
    // Konto nie przechowuje treści, więc wiadomości wychodzące też mają tylko skrót: on dowodzi, że grupa dostała pełną treść.
    const sent = deps.messages.list({ limit: 10, offset: 0 }).sort((a, b) => a.dest.localeCompare(b.dest));
    expect(sent.map((m) => [m.dest, m.body, m.bodyHash, m.integrationId, m.inReplyTo])).toEqual([
      ['48601000001', null, sha256Hex('Wysłano do 1 odbiorcy'), groupId, out.id], ['48601000002', null, sha256Hex('Dziekuje, jasne'), groupId, null],
    ]);
    expect(deps.deliveries.listForInbound(out.id)).toHaveLength(0);
    expect(deps.integrationEmit.integrationEvents.list(groupId, 5)[0]).toMatchObject({ result: 'sent', inboundId: out.id });
  });

  it('wiadomość binarna: hex bez interpretacji', async () => {
    deps.apiKeys.insert(keyInput(accountId));
    getSms.mockResolvedValue({ ...SMS, kind: 'binary', content: '0605040B8423F0 48656C6C6F' });
    const out = await receiver.pollOnce(target()) as { id: string };
    expect(deps.inbound.get(out.id)).toMatchObject({ kind: 'binary', body: '0605040B8423F0 48656C6C6F' });
    const payload = JSON.parse(deps.deliveries.listForInbound(out.id)[0]!.payload);
    expect(payload.hex).toBe('0605040B8423F0 48656C6C6F');
    expect(payload.text).toBeUndefined();
  });

  it('numer nadawcy niedający się znormalizować zostaje surowy', async () => {
    deps.apiKeys.insert(keyInput(accountId));
    getSms.mockResolvedValue({ ...SMS, sender: '7968' });
    const out = await receiver.pollOnce(target()) as { id: string };
    expect(deps.inbound.get(out.id)!.sender).toBe('7968');
  });

  it('czas zapisu to chwila odpowiedzi Plusa, nie początek pytania', async () => {
    deps.apiKeys.insert(keyInput(accountId));
    const later = new Date(NOW.getTime() + 55_000);
    let clock = NOW;
    deps.now = () => clock;
    getSms.mockImplementation(async () => { clock = later; return SMS; });
    const out = await receiver.pollOnce(target()) as { id: string };
    expect(deps.inbound.get(out.id)!.createdAt).toBe(later.toISOString());
    expect(deps.services.states(accountId)[0]!.lastPollAt).toBe(later.toISOString());
    expect(JSON.parse(deps.deliveries.listForInbound(out.id)[0]!.payload).at).toBe(later.toISOString());
  });

  it('błąd certyfikatu wstrzymuje konto jak przy wysyłce i zatrzymuje pętlę', async () => {
    deps.apiKeys.insert(keyInput(accountId));
    getSms.mockRejectedValue(new ProviderError(-85, 'CN inny niż login', 'certificate'));
    expect(await receiver.pollOnce(target())).toMatchObject({ kind: 'stopped' });
    expect(deps.accounts.get(accountId)!.pausedReason).toContain('-85');
    expect(deps.clients.invalidate).toHaveBeenCalledWith(accountId);
  });

  it('-23 i -24 zatrzymują pętlę i zapisują błąd przy usłudze', async () => {
    getSms.mockRejectedValue(new ProviderError(-24, 'Usluga nie jest aktywna', 'permanent'));
    expect(await receiver.pollOnce(target())).toEqual({ kind: 'stopped', error: '-24: Usluga nie jest aktywna' });
    expect(deps.services.states(accountId)[0]!.error).toBe('-24: Usluga nie jest aktywna');
  });

  it('błąd sieci to błąd przejściowy z zapisem przyczyny', async () => {
    getSms.mockRejectedValue(new ProviderError(-71, 'Nie udało się połączyć: ECONNRESET', 'transient'));
    expect(await receiver.pollOnce(target())).toEqual({ kind: 'error', error: '-71: Nie udało się połączyć: ECONNRESET' });
    expect(deps.services.states(accountId)[0]!.error).toContain('ECONNRESET');
    getSms.mockResolvedValue(null);
    await receiver.pollOnce(target());
    expect(deps.services.states(accountId)[0]!.error).toBeNull();
  });

  it('przerwanie sygnałem nie zostawia błędu przy usłudze', async () => {
    const controller = new AbortController();
    controller.abort();
    getSms.mockRejectedValue(new ProviderError(-71, 'Żądanie przerwane', 'transient'));
    expect(await receiver.pollOnce(target(), controller.signal)).toEqual({ kind: 'error', error: 'przerwane' });
    expect(deps.services.states(accountId)[0]!.error).toBeNull();
  });

  it('nieudane potwierdzenie nie psuje wyniku - wiadomość i tak jest zapisana', async () => {
    deps.apiKeys.insert(keyInput(accountId));
    getSms.mockResolvedValue(SMS);
    confirmSms.mockRejectedValue(new ProviderError(-71, 'sieć', 'transient'));
    expect(await receiver.pollOnce(target())).toMatchObject({ kind: 'message', duplicate: false });
    expect(deps.inbound.list({ limit: 10, offset: 0 })).toHaveLength(1);
  });

  it('data odbioru w postaci Plusa (ddMMyyHHmmss) trafia do bazy jako czas odbioru', async () => {
    deps.apiKeys.insert(keyInput(accountId));
    getSms.mockResolvedValue({ ...SMS, receivedAt: '290826191802' });
    const out = await receiver.pollOnce(target()) as { id: string };
    expect(deps.inbound.get(out.id)!.receivedAt).toBe('2026-08-29T17:18:02.000Z');
  });

  it('data odbioru nieczytelna: wiadomość zapisana z czasem bramki, nie zgubiona', async () => {
    deps.apiKeys.insert(keyInput(accountId));
    getSms.mockResolvedValue({ ...SMS, receivedAt: 'zla-data' });
    const out = await receiver.pollOnce(target()) as { id: string };
    expect(out).toMatchObject({ kind: 'message', duplicate: false });
    expect(deps.inbound.get(out.id)!.receivedAt).toBe(NOW.toISOString());
    expect(confirmSms).toHaveBeenCalledWith('22');
  });

  it('wyjątek przy zapisie: brak potwierdzenia, błąd przejściowy', async () => {
    deps.apiKeys.insert(keyInput(accountId));
    getSms.mockResolvedValue(SMS);
    deps.inbound.insertIfNew = () => { throw new Error('database or disk is full'); };
    expect(await receiver.pollOnce(target())).toMatchObject({ kind: 'error', error: 'database or disk is full' });
    expect(deps.services.states(accountId)[0]!.error).toBe('zapis nieudany: database or disk is full');
    expect(confirmSms).not.toHaveBeenCalled();
    expect(deps.inbound.list({ limit: 10, offset: 0 })).toHaveLength(0);
  });
});
