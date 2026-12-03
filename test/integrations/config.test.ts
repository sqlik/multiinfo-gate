import { describe, expect, it } from 'vitest';
import {
  AGENT_SCOPES, GROUP_LIMITS, INTEGRATION_KINDS, PA_RECIPIENT_LIMIT_MAX, defaultAgentConfig, defaultInboundConfig, defaultMailInConfig, defaultOutboundConfig,
  defaultPowerAutomateConfig, defaultSmsGroupConfig, parseConfig,
} from '../../src/integrations/config.ts';
import { isAgent, isMailIn, isSmsGroup } from '../../src/store/integrations.ts';
import { ORIG_MAX, isValidOrig } from '../../src/text/phone.ts';
import { prefixProblem } from '../../src/integrations/group/prefix.ts';

const outbound = () => ({ ...defaultOutboundConfig(), url: 'https://example.invalid/hook' });

describe('parseConfig', () => {
  it('konfiguracja skrzynki bez authservId (zapis sprzed 1.8.3) wczytuje się z pustą nazwą', () => {
    const { authservId: _x, ...stara } = defaultMailInConfig() as Record<string, unknown>;
    expect((parseConfig('mail_in', stara) as { authservId: string }).authservId).toBe('');
  });
  it('domyślne konfiguracje przechodzą', () => {
    expect(() => parseConfig('webhook_in', defaultInboundConfig())).not.toThrow();
    expect(() => parseConfig('webhook_out', outbound())).not.toThrow();
  });
  it('wychodząca bez adresu nie przechodzi', () => {
    expect(() => parseConfig('webhook_out', defaultOutboundConfig())).toThrow();
  });
  it('odrzuca złą ścieżkę, zły limit części i pustą listę zdarzeń', () => {
    expect(() => parseConfig('webhook_in', { ...defaultInboundConfig(), to: { path: 'a[]', fallback: [] } })).toThrow();
    expect(() => parseConfig('webhook_in', { ...defaultInboundConfig(), maxParts: 12 })).toThrow();
    expect(() => parseConfig('webhook_out', { ...outbound(), events: [] })).toThrow();
  });
  it('odrzuca metodę spoza listy i nagłówek bez nazwy', () => {
    expect(() => parseConfig('webhook_out', { ...outbound(), method: 'DELETE' })).toThrow();
    expect(() => parseConfig('webhook_out', { ...outbound(), headers: [{ name: '', value: 'x' }] })).toThrow();
  });
  it('przyjmuje sekret w polu ładunku', () => {
    const config = parseConfig('webhook_in', { ...defaultInboundConfig(), auth: { sources: [], payload: { path: 'api_token', valueRef: 'payloadToken' } } });
    expect(config.auth.payload).toEqual({ path: 'api_token', valueRef: 'payloadToken' });
  });
  it('odrzuca sekret w polu ładunku z nieprawidłową ścieżką albo bez odniesienia', () => {
    expect(() => parseConfig('webhook_in', { ...defaultInboundConfig(), auth: { sources: [], payload: { path: 'a..b', valueRef: 'payloadToken' } } })).toThrow();
    expect(() => parseConfig('webhook_in', { ...defaultInboundConfig(), auth: { sources: [], payload: { path: 'api_token', valueRef: '' } } })).toThrow();
  });
});

describe('mail_in', () => {
  it('domyślna konfiguracja przechodzi przez schemat i ma bezpieczne wartości', () => {
    const c = parseConfig('mail_in', defaultMailInConfig());
    expect(c.imap).toEqual({ host: '', port: 993, security: 'tls', verifyCert: true, user: '', passRef: 'imap_password', auth: { mode: 'password' } });
    expect([c.folder, c.intervalSec, c.senders, c.requireAuthResults]).toEqual(['INBOX', 60, [], false]);
    expect(c.recipientsFromMail).toEqual({ enabled: false, where: 'subject' });
    expect(c.text).toEqual({ mode: 'simple', variant: 'subject_text' });
    expect([c.maxParts, c.overflow, c.after, c.reply]).toEqual([1, 'truncate', { action: 'keep' }, { enabled: false }]);
    expect([c.clean, c.fields, c.to]).toEqual([{ cutFrom: [] }, [], { fallback: [] }]);
    expect(c.throttle).toEqual({ limit: 10, windowMinutes: 10 });
    expect(c.maxAgeHours).toBe(24);
  });
  it('skrzynka bez limitu wieku maila (zapis sprzed 1.10) wczytuje się bez limitu', () => {
    const { maxAgeHours: _m, ...stara } = defaultMailInConfig() as Record<string, unknown>;
    expect(parseConfig('mail_in', stara).maxAgeHours).toBeNull();
  });
  it('limit wieku maila przyjmuje wyłącznie 1, 6 albo 24 h albo brak limitu', () => {
    const c = defaultMailInConfig();
    for (const hours of [1, 6, 24, null]) expect(parseConfig('mail_in', { ...c, maxAgeHours: hours }).maxAgeHours).toBe(hours);
    for (const hours of [0, 12, 48, '24']) expect(() => parseConfig('mail_in', { ...c, maxAgeHours: hours })).toThrow();
  });
  it('skrzynka bez sposobu logowania (zapis sprzed 1.10) wczytuje się z hasłem', () => {
    const c = defaultMailInConfig();
    const { auth: _a, ...imap } = c.imap;
    expect(parseConfig('mail_in', { ...c, imap }).imap.auth).toEqual({ mode: 'password' });
  });
  it('logowanie kontem Microsoft 365 wymaga dodatniego identyfikatora konta', () => {
    const c = defaultMailInConfig();
    expect(parseConfig('mail_in', { ...c, imap: { ...c.imap, auth: { mode: 'm365', accountId: 3 } } }).imap.auth).toEqual({ mode: 'm365', accountId: 3 });
    expect(() => parseConfig('mail_in', { ...c, imap: { ...c.imap, auth: { mode: 'm365', accountId: 0 } } })).toThrow();
    expect(() => parseConfig('mail_in', { ...c, imap: { ...c.imap, auth: { mode: 'm365' } } })).toThrow();
  });
  it('odrzuca częstotliwość spoza listy, port poza zakresem i nadawcę bez małpy', () => {
    const base = defaultMailInConfig();
    expect(() => parseConfig('mail_in', { ...base, intervalSec: 45 })).toThrow();
    expect(() => parseConfig('mail_in', { ...base, imap: { ...base.imap, port: 70000 } })).toThrow();
    expect(() => parseConfig('mail_in', { ...base, senders: [{ pattern: 'przyklad.pl', recipients: [] }] })).toThrow();
  });
  it('przyjmuje adres oraz domenę nadawcy, wycinki obu rodzajów i przeniesienie do folderu', () => {
    const base = defaultMailInConfig();
    const c = parseConfig('mail_in', {
      ...base,
      senders: [{ pattern: 'jan@przyklad.pl', recipients: ['48601000001'] }, { pattern: '@przyklad.pl', recipients: [] }],
      fields: [{ name: 'kod', mode: 'between', after: 'Error code:' }, { name: 'stan', mode: 'regex', pattern: 'Status: (\\w+)', flags: 'i' }],
      after: { action: 'move', folder: 'Przetworzone' },
    });
    expect(c.senders).toHaveLength(2);
    expect(c.fields[1]).toEqual({ name: 'stan', mode: 'regex', pattern: 'Status: (\\w+)', flags: 'i' });
    expect(c.after).toEqual({ action: 'move', folder: 'Przetworzone' });
  });
  it('odrzuca przeniesienie bez folderu, nazwę pola z wielką literą i wzorzec dłuższy niż 200 znaków', () => {
    const base = defaultMailInConfig();
    expect(() => parseConfig('mail_in', { ...base, after: { action: 'move' } })).toThrow();
    expect(() => parseConfig('mail_in', { ...base, fields: [{ name: 'Kod', mode: 'between', after: 'x' }] })).toThrow();
    expect(() => parseConfig('mail_in', { ...base, fields: [{ name: 'kod', mode: 'regex', pattern: 'a'.repeat(201) }] })).toThrow();
  });
  it('odrzuca wzorzec, który się nie kompiluje', () => {
    const base = defaultMailInConfig();
    expect(() => parseConfig('mail_in', { ...base, fields: [{ name: 'kod', mode: 'regex', pattern: '(' }] })).toThrow();
    expect(() => parseConfig('mail_in', { ...base, fields: [{ name: 'kod', mode: 'regex', pattern: '[a-' }] })).toThrow();
  });
  it('isMailIn rozpoznaje rodzaj po wierszu', () => {
    expect(isMailIn({ kind: 'mail_in' } as never)).toBe(true);
    expect(isMailIn({ kind: 'webhook_in' } as never)).toBe(false);
  });
});

describe('sms_group', () => {
  it('domyślna konfiguracja przechodzi i ma bezpieczne wartości', () => {
    const c = parseConfig('sms_group', defaultSmsGroupConfig());
    expect(c).toMatchObject({ mode: 'lists', senders: [], recipients: [], members: [], prefix: '', text: { mode: 'body' }, confirm: { enabled: false }, maxParts: 1, overflow: 'truncate' });
    expect(c.throttle).toEqual({ limit: 10, windowMinutes: 10 });
    expect(c.eventLogLimit).toBe(200);
  });
  it('odrzuca prefiks ze spacją, numer nieznormalizowany i nazwę dłuższą niż 40 znaków', () => {
    const base = defaultSmsGroupConfig();
    expect(() => parseConfig('sms_group', { ...base, prefix: 'dla serwisu' })).toThrow();
    expect(() => parseConfig('sms_group', { ...base, prefix: 'x'.repeat(21) })).toThrow();
    expect(() => parseConfig('sms_group', { ...base, recipients: ['+48 601 000 001'] })).toThrow();
    expect(() => parseConfig('sms_group', { ...base, senders: [{ phone: '48601000001', name: 'x'.repeat(41) }] })).toThrow();
    expect(() => parseConfig('sms_group', { ...base, mode: 'open' })).toThrow();
  });
  it('odbiorcy osobnych list: numer z nazwą; zapis sprzed 1.11.4 z samymi numerami wczytuje się bez nazw', () => {
    const base = defaultSmsGroupConfig();
    expect(parseConfig('sms_group', { ...base, recipients: [{ phone: '48601000002', name: 'Marek Kowalski' }] }).recipients).toEqual([{ phone: '48601000002', name: 'Marek Kowalski' }]);
    expect(parseConfig('sms_group', { ...base, recipients: ['48601000002', { phone: '48601000003' }] }).recipients).toEqual([{ phone: '48601000002', name: '' }, { phone: '48601000003', name: '' }]);
    expect(() => parseConfig('sms_group', { ...base, recipients: [{ phone: '+48 601 000 002', name: '' }] })).toThrow();
    expect(() => parseConfig('sms_group', { ...base, recipients: [{ phone: '48601000002', name: 'x'.repeat(41) }] })).toThrow();
  });
  it('nazwa przy numerze jest opcjonalna i wczytuje się jako pusty ciąg', () => {
    expect(parseConfig('sms_group', { ...defaultSmsGroupConfig(), members: [{ phone: '48601000001' }] }).members[0]).toEqual({ phone: '48601000001', name: '' });
  });
  it('isSmsGroup rozpoznaje rodzaj po wierszu, a INTEGRATION_KINDS zawiera sms_group', () => {
    expect(isSmsGroup({ kind: 'sms_group' } as never)).toBe(true);
    expect(isSmsGroup({ kind: 'mail_in' } as never)).toBe(false);
    expect(INTEGRATION_KINDS).toContain('sms_group');
    expect(GROUP_LIMITS).toEqual({ senders: 100, recipients: 500, members: 500, prefix: 20, name: 40, origs: 10, origLength: 11, systemPrefixMin: 5 });
  });
});

describe('sms_group w trybie system', () => {
  const system = () => ({ ...defaultSmsGroupConfig(), mode: 'system', origs: ['Firma'], prefix: 'Alert' });
  it('zapis sprzed 1.14 bez pola origs wczytuje się z pustą listą nadpisów', () => {
    const { origs: _, ...old } = defaultSmsGroupConfig();
    expect(parseConfig('sms_group', old).origs).toEqual([]);
  });
  it('tryb system z nadpisem i prefiksem od 5 znaków przechodzi, a nadpis jest przycinany', () => {
    expect(parseConfig('sms_group', system())).toMatchObject({ mode: 'system', origs: ['Firma'], prefix: 'Alert', confirm: { enabled: false } });
    expect(parseConfig('sms_group', { ...system(), origs: [' Firma X '] }).origs).toEqual(['Firma X']);
  });
  it('tryb system odrzuca krótki prefiks i włączone potwierdzenie', () => {
    expect(() => parseConfig('sms_group', { ...system(), prefix: 'Alrt' })).toThrow();
    expect(() => parseConfig('sms_group', { ...system(), prefix: '\u{1F6A8}\u{1F6A8}\u{1F6A8}' })).toThrow();
    expect(() => parseConfig('sms_group', { ...system(), confirm: { enabled: true } })).toThrow();
  });
  it('odrzuca nadpis bez litery, dłuższy niż 11 znaków, ze znakiem sterującym i ponad 10 nadpisów', () => {
    expect(() => parseConfig('sms_group', { ...system(), origs: ['8080'] })).toThrow();
    expect(() => parseConfig('sms_group', { ...system(), origs: ['Dyspozytor12'] })).toThrow();
    expect(() => parseConfig('sms_group', { ...system(), origs: ['Fir\u0007ma'] })).toThrow();
    expect(() => parseConfig('sms_group', { ...system(), origs: Array.from({ length: 11 }, (_, i) => `Firma${i}`) })).toThrow();
  });
  it('tryb system przyjmuje pusty prefiks kopii, a grupa bez prefiksu nie działa (problem „missing”)', () => {
    const copy = parseConfig('sms_group', { ...system(), prefix: '' });
    expect(copy.prefix).toBe('');
    expect(prefixProblem(copy, false)).toBe('missing');
  });
  it('krótki prefiks i potwierdzenie poza trybem system nadal przechodzą', () => {
    expect(parseConfig('sms_group', { ...defaultSmsGroupConfig(), prefix: 'sms', confirm: { enabled: true } }).prefix).toBe('sms');
  });
});

describe('power_automate', () => {
  it('domyślna konfiguracja przechodzi: burza 30 wywołań i 5000 odbiorców w 10 min, dziennik 200, pusta lista, 3 części, odrzucenie nadmiaru', () => {
    expect(parseConfig('power_automate', defaultPowerAutomateConfig())).toEqual({
      throttle: { limit: 30, windowMinutes: 10, recipients: 5000 }, eventLogLimit: 200, recipients: [], maxParts: 3, overflow: 'reject',
    });
    expect(INTEGRATION_KINDS).toContain('power_automate');
  });
  it('odrzuca 501 odbiorców i numer nieznormalizowany', () => {
    const base = defaultPowerAutomateConfig();
    const many = Array.from({ length: 501 }, (_, i) => ({ phone: `48601${String(i).padStart(6, '0')}`, name: '' }));
    expect(() => parseConfig('power_automate', { ...base, recipients: many })).toThrow();
    expect(() => parseConfig('power_automate', { ...base, recipients: [{ phone: '601000001', name: '' }] })).toThrow();
  });
  it('lista do 500 odbiorców z nazwami przechodzi, nazwa opcjonalna', () => {
    const c = parseConfig('power_automate', { ...defaultPowerAutomateConfig(), recipients: [{ phone: '48601000011', name: 'Marek Kowalski' }, { phone: '48601000012' }] });
    expect(c.recipients).toEqual([{ phone: '48601000011', name: 'Marek Kowalski' }, { phone: '48601000012', name: '' }]);
  });
  it('nie wymaga pola condition i odrzuca limit części spoza 1-9', () => {
    expect(defaultPowerAutomateConfig()).not.toHaveProperty('condition');
    expect(() => parseConfig('power_automate', { ...defaultPowerAutomateConfig(), maxParts: 10 })).toThrow();
    expect(() => parseConfig('power_automate', { ...defaultPowerAutomateConfig(), overflow: 'skip' })).toThrow();
  });
});

describe('agent', () => {
  it('defaultAgentConfig przechodzi parseConfig("agent", …)', () => {
    expect(parseConfig('agent', defaultAgentConfig())).toEqual({
      scopes: ['send', 'read_sent'], throttle: { limit: 30, windowMinutes: 60, recipients: 1000 }, eventLogLimit: 200, maxParts: 3, overflow: 'reject',
    });
    expect(INTEGRATION_KINDS).toContain('agent');
    expect(AGENT_SCOPES).toEqual(['send', 'send_group', 'read_sent', 'campaigns', 'read_inbound', 'reply']);
  });
  it('agentConfigSchema odrzuca pustą listę zakresów, powtórzenie i limit odbiorców 50 001', () => {
    const base = defaultAgentConfig();
    expect(() => parseConfig('agent', { ...base, scopes: [] })).toThrow();
    expect(() => parseConfig('agent', { ...base, scopes: ['send', 'send'] })).toThrow();
    expect(() => parseConfig('agent', { ...base, scopes: ['send', 'wszystko'] })).toThrow();
    expect(() => parseConfig('agent', { ...base, throttle: { ...base.throttle, recipients: PA_RECIPIENT_LIMIT_MAX + 1 } })).toThrow();
    expect(parseConfig('agent', { ...base, throttle: { ...base.throttle, recipients: PA_RECIPIENT_LIMIT_MAX } }).throttle.recipients).toBe(50_000);
  });
  it('limit odbiorców pominięty w zapisie wczytuje się jako 1000', () => {
    const { recipients: _, ...throttle } = defaultAgentConfig().throttle;
    expect(parseConfig('agent', { ...defaultAgentConfig(), throttle }).throttle.recipients).toBe(1000);
  });
  it('isAgent rozpoznaje rodzaj po wierszu', () => {
    expect(isAgent({ kind: 'agent' } as never)).toBe(true);
    expect(isAgent({ kind: 'power_automate' } as never)).toBe(false);
  });
});

describe('limit długości nadpisu', () => {
  it('GROUP_LIMITS.origLength jest limitem, który sprawdza walidacja nadpisu', () => {
    expect(GROUP_LIMITS.origLength).toBe(ORIG_MAX);
    expect(isValidOrig('A'.repeat(ORIG_MAX))).toBe(true);
    expect(isValidOrig('A'.repeat(ORIG_MAX + 1))).toBe(false);
  });
});
