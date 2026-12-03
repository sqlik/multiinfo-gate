import { beforeEach, describe, expect, it } from 'vitest';
import { defaultSmsGroupConfig } from '../../src/integrations/config.ts';
import { AccountsRepo } from '../../src/store/accounts.ts';
import { ApiKeysRepo } from '../../src/store/api-keys.ts';
import { openDatabase } from '../../src/store/db.ts';
import { InboundMessagesRepo, visibleToKey, type InboundInput } from '../../src/store/inbound-messages.ts';
import { IntegrationsRepo } from '../../src/store/integrations.ts';
import { accountInput, testKey } from './helpers.ts';

let repo: InboundMessagesRepo;
let integrations: IntegrationsRepo;
let accountId: number;
let monitoring: number;
let crm: number;
let groupId: number;

const input = (over: Partial<InboundInput> = {}): InboundInput => ({
  id: 'in_1', accountId, serviceId: '24138', miId: '22', sender: '48601000001', dest: '7968',
  kind: 'text', body: 'kod7319: awaria pompy', bodyHash: 'h', protocolId: 0, codingScheme: 0, connectorId: '60199',
  relatedMessageId: null, receivedAt: '2026-12-03T09:14:00.000Z', createdAt: '2026-12-03T09:14:02.000Z', ...over,
});

beforeEach(() => {
  const db = openDatabase(':memory:');
  const key = testKey();
  accountId = new AccountsRepo(db, key).insert(accountInput());
  const keys = new ApiKeysRepo(db, key);
  const addKey = (name: string) => keys.insert({
    accountId, name, keyHash: `h-${name}`, keyPrefix: `p-${name}`, defaultServiceId: '24138', defaultOrig: null,
    maxParts: 9, ratePerMin: 60, webhookUrl: null, webhookSecret: null, serviceIds: ['24138'],
  });
  monitoring = addKey('Monitoring');
  crm = addKey('CRM');
  integrations = new IntegrationsRepo(db, key);
  groupId = integrations.insert({
    name: 'Alarmy serwerowni', kind: 'sms_group', apiKeyId: monitoring, serviceId: null, orig: null, preset: 'sms-grupa', enabled: 1,
    config: { ...defaultSmsGroupConfig(), prefix: 'kod7319' }, secrets: {}, storePayloads: 0, createdAt: new Date('2026-12-01T08:00:00Z'),
  });
  repo = new InboundMessagesRepo(db);
});

describe('właściciel odebranego SMS-a', () => {
  beforeEach(() => {
    repo.insertIfNew(input({ id: 'in_grupy', miId: '1', ownerKeyId: monitoring, groupId, createdAt: '2026-12-03T09:14:02.000Z' }));
    repo.insertIfNew(input({ id: 'in_wolny', miId: '2', body: 'Dziękuję', createdAt: '2026-12-03T09:15:02.000Z' }));
  });

  it('insertIfNew zapisuje klucz i grupę, a bez tych pól zostawia puste', () => {
    expect(repo.get('in_grupy')).toMatchObject({ ownerKeyId: monitoring, groupId });
    expect(repo.get('in_wolny')).toMatchObject({ ownerKeyId: null, groupId: null });
  });

  it('lista w imieniu klucza pomija SMS innego klucza, a bez klucza widzi wszystko', () => {
    const ids = (viewerKeyId?: number) => repo.list({ limit: 10, offset: 0, ...(viewerKeyId === undefined ? {} : { viewerKeyId }) }).map((r) => r.id);
    expect(ids(crm)).toEqual(['in_wolny']);
    expect(ids(monitoring)).toEqual(['in_wolny', 'in_grupy']);
    expect(ids()).toEqual(['in_wolny', 'in_grupy']);
  });

  it('visibleToKey: SMS bez właściciela widzi każdy klucz, SMS z właścicielem tylko jego klucz', () => {
    expect(visibleToKey(repo.get('in_grupy')!, monitoring)).toBe(true);
    expect(visibleToKey(repo.get('in_grupy')!, crm)).toBe(false);
    expect(visibleToKey(repo.get('in_wolny')!, crm)).toBe(true);
  });

  it('usunięcie grupy zeruje grupę, a klucz zostaje i SMS nadal nie jest widoczny dla innego klucza', () => {
    integrations.remove(groupId);
    expect(repo.get('in_grupy')).toMatchObject({ ownerKeyId: monitoring, groupId: null });
    expect(repo.list({ limit: 10, offset: 0, viewerKeyId: crm }).map((r) => r.id)).toEqual(['in_wolny']);
  });
});
