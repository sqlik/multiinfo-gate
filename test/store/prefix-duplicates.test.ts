import { randomBytes } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import { defaultSmsGroupConfig, type SmsGroupConfig } from '../../src/integrations/config.ts';
import { AccountsRepo } from '../../src/store/accounts.ts';
import { ApiKeysRepo } from '../../src/store/api-keys.ts';
import { openDatabase } from '../../src/store/db.ts';
import { IntegrationsRepo } from '../../src/store/integrations.ts';
import { accountInput } from './helpers.ts';

let repo: IntegrationsRepo;
let keyA: number;
let keyB: number;

beforeEach(() => {
  const db = openDatabase(':memory:');
  const key = randomBytes(32);
  const accounts = new AccountsRepo(db, key);
  const keys = new ApiKeysRepo(db, key);
  const addKey = (accountId: number, name: string) => keys.insert({
    accountId, name, keyHash: `h-${name}`, keyPrefix: `p-${name}`, defaultServiceId: '24138', defaultOrig: null,
    maxParts: 9, ratePerMin: 60, webhookUrl: null, webhookSecret: null, serviceIds: ['24138'],
  });
  keyA = addKey(accounts.insert(accountInput()), 'Monitoring');
  keyB = addKey(accounts.insert(accountInput({ name: 'Biuro handlowe', login: 'biuro' })), 'CRM');
  repo = new IntegrationsRepo(db, key);
});

const group = (name: string, prefix: string, enabled: 0 | 1, createdAt: string, apiKeyId = keyA): number => repo.insert({
  name, kind: 'sms_group', apiKeyId, serviceId: null, orig: null, preset: 'sms-grupa', enabled,
  config: { ...defaultSmsGroupConfig(), prefix }, secrets: {}, storePayloads: 0, createdAt: new Date(createdAt),
});

describe('duplikaty prefiksu grup sprzed 1.15', () => {
  let a: number;
  let b: number;
  let c: number;
  let d: number;
  beforeEach(() => {
    a = group('Dyżur IT', 'Serwis', 1, '2026-01-01T08:00:00Z');
    b = group('Serwis stary', 'serwis', 0, '2025-01-01T08:00:00Z', keyB);
    c = group('Serwis zapasowy', 'SERWIS', 1, '2026-02-01T08:00:00Z');
    d = group('Flota', '', 1, '2025-06-01T08:00:00Z');
  });

  it('prefiks zachowuje grupa włączona, potem starsza; pozostałe dostają znacznik, a drugie ustalenie niczego nie zmienia', () => {
    expect(repo.markPrefixDuplicates()).toEqual([{ id: b, holderId: a }, { id: c, holderId: a }]);
    expect([a, b, c, d].map((id) => repo.get(id)!.prefixDuplicate)).toEqual([0, 1, 1, 0]);
    expect(repo.markPrefixDuplicates()).toEqual([]);
  });

  it('przy tym samym stanie prefiks zachowuje grupa utworzona wcześniej, a przy równym czasie niższy identyfikator', () => {
    const e = group('Serwis drugi', 'serwis', 1, '2026-01-01T08:00:00Z');
    expect(repo.markPrefixDuplicates()).toEqual([{ id: b, holderId: a }, { id: c, holderId: a }, { id: e, holderId: a }]);
  });

  it('prefixHolderName podaje nazwę grupy, która zachowała prefiks; grupa bez duplikatu nie ma posiadacza', () => {
    repo.markPrefixDuplicates();
    expect(repo.prefixHolderName(c)).toBe('Dyżur IT');
    expect(repo.prefixHolderName(b)).toBe('Dyżur IT');
    expect(repo.prefixHolderName(a)).toBeNull();
    expect(repo.prefixHolderName(d)).toBeNull();
  });

  it('usunięcie albo wyłączenie grupy, która zachowała prefiks, nie zdejmuje znacznika duplikatu', () => {
    repo.markPrefixDuplicates();
    repo.setEnabled(a, false, new Date('2026-12-03T10:00:00Z'));
    expect(repo.get(c)!.prefixDuplicate).toBe(1);
    repo.remove(a);
    expect(repo.get(c)!.prefixDuplicate).toBe(1);
    expect(repo.markPrefixDuplicates()).toEqual([]);
    expect(repo.prefixHolderName(c)).toBeNull();
  });

  it('prefixTaken: rezerwuje grupa bez problemu, także innego konta; duplikaty i grupa bez prefiksu nie rezerwują', () => {
    repo.markPrefixDuplicates();
    expect(repo.prefixTaken('SERWIS', null)).toEqual({ id: a, name: 'Dyżur IT' });
    expect(repo.prefixTaken('serwis', a)).toBeNull();
    expect(repo.prefixTaken('', null)).toBeNull();
    expect(repo.prefixTaken('flota', null)).toBeNull();
  });

  it('update zdejmuje znacznik duplikatu', () => {
    repo.markPrefixDuplicates();
    const row = repo.get(c)!;
    repo.update(c, {
      name: row.name, serviceId: null, orig: null, preset: row.preset, enabled: 1,
      config: { ...(row.config as SmsGroupConfig), prefix: 'zapas' }, storePayloads: 0,
    }, new Date('2026-12-03T10:00:00Z'));
    expect(repo.get(c)!.prefixDuplicate).toBe(0);
  });
});

describe('rezerwacja prefiksu i kopia grupy', () => {
  it('grupa wyłączona bez duplikatu rezerwuje prefiks, także przy polskich znakach', () => {
    const id = group('Oddział Łódź', 'Łódź', 0, '2026-03-01T08:00:00Z', keyB);
    expect(repo.prefixTaken('lodz', null)).toEqual({ id, name: 'Oddział Łódź' });
  });

  it('copy grupy daje wyłączoną kopię z pustym prefiksem i bez znacznika duplikatu', () => {
    const id = group('Dyżur IT', 'serwis', 1, '2026-01-01T08:00:00Z');
    const copyId = repo.copy(id, 'Dyżur IT (kopia)', new Date('2026-12-03T10:00:00Z'));
    const copy = repo.get(copyId)!;
    expect(copy.enabled).toBe(0);
    expect(copy.prefixDuplicate).toBe(0);
    expect((copy.config as SmsGroupConfig).prefix).toBe('');
    expect((repo.get(id)!.config as SmsGroupConfig).prefix).toBe('serwis');
  });
});
