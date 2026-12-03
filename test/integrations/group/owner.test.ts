import { describe, expect, it } from 'vitest';
import { defaultSmsGroupConfig, type SmsGroupConfig } from '../../../src/integrations/config.ts';
import { claimInbound, prefixHits } from '../../../src/integrations/group/owner.ts';
import type { SmsGroupIntegration } from '../../../src/integrations/pipeline.ts';

let nextId = 1;
const group = (apiKeyId: number, config: Partial<SmsGroupConfig>, prefixDuplicate: 0 | 1 = 0): SmsGroupIntegration => ({
  id: nextId++, name: `Grupa ${nextId}`, kind: 'sms_group', apiKeyId, serviceId: null, orig: null, preset: 'sms-grupa', enabled: 1,
  hookId: null, storePayloads: 0, lastEventAt: null, createdAt: '2026-12-01T08:00:00.000Z', updatedAt: '2026-12-01T08:00:00.000Z',
  prefixDuplicate, config: { ...defaultSmsGroupConfig(), ...config },
});

const alarmy = group(4, { mode: 'system', origs: ['Serwis-Net'], prefix: 'kod7319' });
const lodz = group(5, { senders: [{ phone: '48601000001', name: 'Ania' }], prefix: 'Łódź' });
const text = (from: string, body: string) => ({ kind: 'text', text: body, from });

describe('claimInbound: SMS z prefiksem grupy należy do klucza grupy', () => {
  it.each([
    ['KOD7319: awaria', 'SerwisNet', alarmy],
    ['kod7319 awaria UPS', 'SerwisNet', alarmy],
    ['kod7319', 'SerwisNet', alarmy],
    ['lodz awaria', '48601000001', lodz],
    ['ŁÓDŹ: awaria', '48601000001', lodz],
  ])('%j od %s należy do klucza grupy', (body, from, owner) => {
    expect(claimInbound([alarmy, lodz], text(from, body))).toEqual({ keyId: owner.apiKeyId, groupId: owner.id });
  });

  it.each([
    ['obcy nadawca', text('Obcy', 'kod7319: awaria')],
    ['numer telefonu w trybie system', text('48601000001', 'kod7319: awaria')],
    ['brak prefiksu', text('SerwisNet', 'awaria UPS')],
    ['prefiks jako część słowa', text('SerwisNet', 'kod7319x awaria')],
    ['SMS binarny', { kind: 'binary', text: '0500', from: 'SerwisNet' }],
  ])('%s: SMS bez właściciela', (_, event) => expect(claimInbound([alarmy, lodz], event)).toBeNull());

  it('grupa z problemem prefiksu nie zabiera SMS-a', () => {
    const bezPrefiksu = group(6, { senders: [{ phone: '48601000002', name: '' }], prefix: '' });
    const dwukropek = group(6, { senders: [{ phone: '48601000002', name: '' }], prefix: 'Alert:' });
    const duplikat = group(6, { mode: 'system', origs: ['Serwis-Net'], prefix: 'KOD7319' }, 1);
    expect(claimInbound([bezPrefiksu, dwukropek], text('48601000002', 'Alert: awaria'))).toBeNull();
    expect(claimInbound([duplikat, alarmy], text('SerwisNet', 'kod7319: awaria'))).toEqual({ keyId: 4, groupId: alarmy.id });
  });
});

describe('prefixHits: grupy z problemem prefiksu, do których SMS trafiłby przed 1.15', () => {
  const bezPrefiksu = group(6, { senders: [{ phone: '48601000002', name: '' }], prefix: '' });
  const dwukropek = group(6, { senders: [{ phone: '48601000003', name: '' }], prefix: 'Alert:' });
  const duplikat = group(7, { mode: 'system', origs: ['Serwis-Net'], prefix: 'KOD7319' }, 1);
  const all = [alarmy, lodz, bezPrefiksu, dwukropek, duplikat];

  it('grupa bez prefiksu: każda niepusta treść od uprawnionego numeru', () => {
    expect(prefixHits(all, text('48601000002', 'awaria pompy'))).toEqual([bezPrefiksu]);
    expect(prefixHits(all, text('48601000002', '   '))).toEqual([]);
  });

  it('grupa z dwukropkiem w prefiksie: SMS z tym prefiksem od uprawnionego numeru', () => {
    expect(prefixHits(all, text('48601000003', 'Alert: awaria'))).toEqual([dwukropek]);
    expect(prefixHits(all, text('48601000003', 'awaria'))).toEqual([]);
  });

  it('duplikat: SMS z prefiksem od uprawnionego nadpisu, także gdy SMS należy do grupy, która zachowała prefiks', () => {
    expect(prefixHits(all, text('SerwisNet', 'kod7319: awaria'))).toEqual([duplikat]);
  });

  it('SMS od nieuprawnionego nadawcy i SMS binarny nie trafiają do żadnej grupy', () => {
    expect(prefixHits(all, text('48601000009', 'Alert: awaria'))).toEqual([]);
    expect(prefixHits(all, { kind: 'binary', text: '0500', from: '48601000002' })).toEqual([]);
  });
});
