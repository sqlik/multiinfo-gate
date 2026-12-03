import { describe, expect, it } from 'vitest';
import { defaultSmsGroupConfig, type SmsGroupConfig } from '../../src/integrations/config.ts';
import { TemplateEngine } from '../../src/integrations/templates.ts';
import { groupConfigToValues, groupFormToConfig, groupFormValues, groupNeedsAdvanced, groupSampleEvent } from '../../src/admin/group-form.ts';

const engine = new TemplateEngine();
const NOW = new Date('2026-10-30T10:00:00Z');
const base = { name: 'Ekipa serwisowa', apiKeyId: '1', serviceId: '', orig: '', enabled: '1', preset: 'sms-grupa', throttleLimit: '10', throttleWindow: '10', eventLogLimit: '200', conditionMode: 'builder', mode: 'lists', senders: '601 000 001 Ania', recipients: '+48 601 000 002\n0601000003\n601000002', prefix: 'Serwis', textMode: 'body', maxParts: '1', overflow: 'truncate' };

describe('groupFormToConfig', () => {
  it('tryb osobnych list: normalizacja, powtórzenia, prefiks zapisany jak wpisano', () => {
    const out = groupFormToConfig(groupFormValues(base), '48', engine);
    expect(out).toMatchObject({ ok: true, config: { mode: 'lists', senders: [{ phone: '48601000001', name: 'Ania' }], recipients: [{ phone: '48601000002', name: '' }, { phone: '48601000003', name: '' }], members: [], prefix: 'Serwis', text: { mode: 'body' }, confirm: { enabled: false }, maxParts: 1, overflow: 'truncate' } });
  });
  it.each([
    [{ senders: '' }, 'Podaj co najmniej jeden numer uprawniony do pisania.'],
    [{ senders: Array.from({ length: 101 }, (_, i) => `4860${String(1000000 + i)}`).join('\n') }, 'Numery uprawnione do pisania: najwyżej 100.'],
    [{ recipients: '' }, 'Podaj co najmniej jeden numer odbiorcy.'],
    [{ recipients: Array.from({ length: 501 }, (_, i) => `4860${String(1000000 + i)}`).join('\n') }, 'Numery odbiorców: najwyżej 500.'],
    [{ mode: 'closed', members: '601000001' }, 'Grupa zamknięta wymaga co najmniej dwóch członków.'],
    [{ mode: 'closed', members: Array.from({ length: 501 }, (_, i) => `4860${String(1000000 + i)}`).join('\n') }, 'Numery członków: najwyżej 500.'],
    [{ prefix: 'dla serwisu' }, 'Prefiks: jedno słowo bez spacji, do 20 znaków.'],
    [{ prefix: 'x'.repeat(21) }, 'Prefiks: jedno słowo bez spacji, do 20 znaków.'],
    [{ prefix: '' }, 'Podaj prefiks grupy.'],
    [{ mode: 'closed', members: '601000005\n601000006', prefix: '' }, 'Podaj prefiks grupy.'],
    [{ prefix: 'Alert:' }, 'Prefiks nie może zawierać dwukropka.'],
    [{ prefix: 'serwis:awaria' }, 'Prefiks nie może zawierać dwukropka.'],
    [{ senders: '12 Jan' }, expect.stringContaining('„12 Jan”')],
    [{ recipients: '601000002\nabc' }, expect.stringContaining('„abc”')],
    [{ textMode: 'liquid', textTemplate: '' }, 'Szablon treści jest pusty.'],
    [{ textMode: 'liquid', textTemplate: '{{ body | nieznany }}' }, expect.stringContaining('Szablon treści')],
    [{ maxParts: '12' }, 'Limit części: podaj liczbę od 1 do 9.'],
    [{ name: '' }, 'Podaj nazwę integracji.'],
  ])('błąd %o', (over, error) => expect(groupFormToConfig(groupFormValues({ ...base, ...over }), '48', engine)).toEqual({ ok: false, error }));
  it('prefiks ze znakami specjalnymi innymi niż dwukropek zapisuje się', () => {
    expect(groupFormToConfig(groupFormValues({ ...base, prefix: '!Hola' }), '48', engine)).toMatchObject({ ok: true, config: { prefix: '!Hola' } });
  });
  it('osobne listy: nazwy odbiorców zapisują się i wracają do edycji', () => {
    const out = groupFormToConfig(groupFormValues({ ...base, recipients: '601 000 011 Marek Kowalski\n601000012\n601 000 013 Jan Wiśniewski' }), '48', engine);
    expect(out).toMatchObject({ ok: true, config: { recipients: [{ phone: '48601000011', name: 'Marek Kowalski' }, { phone: '48601000012', name: '' }, { phone: '48601000013', name: 'Jan Wiśniewski' }] } });
    if (!out.ok) return;
    const { senders, recipients } = groupConfigToValues(out.config, base as never);
    expect(senders).toBe('48601000001 Ania');
    expect(recipients).toBe('48601000011 Marek Kowalski\n48601000012\n48601000013 Jan Wiśniewski');
  });
  it('osobne listy: nazwa odbiorcy dłuższa niż 40 znaków zatrzymuje zapis', () => {
    expect(groupFormToConfig(groupFormValues({ ...base, recipients: `601000011 ${'x'.repeat(41)}` }), '48', engine)).toEqual({ ok: false, error: 'Nazwa przy numerze 48601000011 liczy więcej niż 40 znaków.' });
  });
  it('grupa zamknięta: członkowie, listy trybu lists puste; potwierdzenie z pola wyboru', () => {
    const out = groupFormToConfig(groupFormValues({ ...base, mode: 'closed', members: '601000001 Ania\n601000002 Basia', confirmEnabled: 'on' }), '48', engine);
    expect(out).toMatchObject({ ok: true, config: { mode: 'closed', members: [{ phone: '48601000001', name: 'Ania' }, { phone: '48601000002', name: 'Basia' }], senders: [], recipients: [], confirm: { enabled: true } } });
  });
  it('tryb zaawansowany: Liquid w treści, nadmiar odrzucany, więcej części, warunek konstruktora', () => {
    const out = groupFormToConfig(groupFormValues({ ...base, textMode: 'liquid', textTemplate: '{{ sender }}: {{ body }}', overflow: 'reject', maxParts: '3', rulePath: 'body', ruleOp: 'contains', ruleValue: 'pilne' }), '48', engine);
    expect(out).toMatchObject({ ok: true, config: { text: { mode: 'liquid', template: '{{ sender }}: {{ body }}' }, overflow: 'reject', maxParts: 3, condition: { mode: 'builder', rules: [{ path: 'body', op: 'contains', value: 'pilne' }] } } });
    const sb = groupFormToConfig(groupFormValues({ ...base, textMode: 'sender_body' }), '48', engine);
    expect(sb).toMatchObject({ ok: true, config: { text: { mode: 'sender_body' } } });
  });
});

describe('groupConfigToValues i próbka', () => {
  it('odtwarza linie z nazwami, a próbka domyślna bierze pierwszego nadawcę i prefiks', () => {
    const config = (groupFormToConfig(groupFormValues(base), '48', engine) as { config: SmsGroupConfig }).config;
    const v = groupConfigToValues(config, { name: 'Ekipa serwisowa', apiKeyId: '1', serviceId: '', orig: '', enabled: true, preset: 'sms-grupa', storePayloads: false });
    expect(v).toMatchObject({ senders: '48601000001 Ania', recipients: '48601000002\n48601000003', members: '', prefix: 'Serwis', mode: 'lists', textMode: 'body', textTemplate: '', confirmEnabled: false, maxParts: '1', overflow: 'truncate', sampleFrom: '', sampleText: '' });
    expect(groupSampleEvent(v, config, NOW)).toMatchObject({ from: '48601000001', text: 'Serwis Awaria pompy w hali B, proszę o kontakt', kind: 'text', serviceId: '', receivedAt: NOW.toISOString() });
    expect(groupSampleEvent({ ...v, sampleFrom: '+48 601 000 009', sampleText: 'serwis: halo' }, config, NOW)).toMatchObject({ from: '48601000009', text: 'serwis: halo' });
    expect(groupSampleEvent({ ...v, sampleFrom: 'INFO' }, config, NOW).from).toBe('INFO');
  });
  it('próbka w grupie zamkniętej bez prefiksu: pierwszy członek i sama treść', () => {
    const config: SmsGroupConfig = { ...defaultSmsGroupConfig(), mode: 'closed', members: [{ phone: '48601000005', name: '' }, { phone: '48601000006', name: '' }] };
    const v = groupConfigToValues(config, { name: 'Z', apiKeyId: '1', serviceId: '', orig: '', enabled: true, preset: 'sms-grupa', storePayloads: false });
    expect(v.members).toBe('48601000005\n48601000006');
    expect(groupSampleEvent(v, config, NOW)).toMatchObject({ from: '48601000005', text: 'Awaria pompy w hali B, proszę o kontakt' });
  });
  it('pełna konfiguracja przechodzi w obie strony bez strat', () => {
    const config: SmsGroupConfig = {
      ...defaultSmsGroupConfig(), mode: 'closed', members: [{ phone: '48601000001', name: 'Ania' }, { phone: '48601000002', name: '' }], prefix: 'zespol',
      text: { mode: 'liquid', template: '{{ sender }}: {{ body }}' }, confirm: { enabled: true }, maxParts: 2, overflow: 'reject',
      condition: { mode: 'liquid', expr: '{{ body contains "x" }}' }, throttle: { limit: 5, windowMinutes: 30 }, eventLogLimit: 100,
    };
    const v = groupConfigToValues(config, { name: 'Z', apiKeyId: '1', serviceId: '', orig: '', enabled: true, preset: 'sms-grupa', storePayloads: false });
    const back = groupFormToConfig(v, '48', engine);
    expect(back).toEqual({ ok: true, config });
  });
});

describe('tryb „Nadawca z systemu”', () => {
  const sysBase = { ...base, mode: 'system', origs: 'Firma X', prefix: 'Alert', originAck: 'on' };
  const baseValues = { name: 'Alarmy serwerowni', apiKeyId: '1', serviceId: '', orig: '', enabled: true, preset: 'sms-grupa', storePayloads: false };
  it.each([
    [{ origs: '' }, 'Podaj co najmniej jeden nadpis uprawniony do pisania.'],
    [{ origs: '8080' }, 'Nadpis „8080” jest nieprawidłowy. Nadpis liczy od 1 do 11 znaków i zawiera co najmniej jedną literę.'],
    [{ origs: Array.from({ length: 11 }, (_, i) => `Firma${i}`).join('\n') }, 'Nadpisy uprawnione do pisania: najwyżej 10.'],
    [{ prefix: '' }, 'Podaj prefiks grupy.'],
    [{ prefix: 'Alert:' }, 'Prefiks nie może zawierać dwukropka.'],
    [{ prefix: 'Alrt' }, 'W trybie „Nadawca z systemu” prefiks liczy co najmniej 5 znaków.'],
    [{ prefix: '\u{1F6A8}\u{1F6A8}\u{1F6A8}' }, 'W trybie „Nadawca z systemu” prefiks liczy co najmniej 5 znaków.'],
    [{ prefix: 'dla serwisu' }, 'Prefiks: jedno słowo bez spacji, do 20 znaków.'],
    [{ originAck: '' }, 'Zaznacz pole „Rozumiem, że nadpis nie potwierdza tożsamości nadawcy”.'],
    [{ recipients: '' }, 'Podaj co najmniej jeden numer odbiorcy.'],
  ])('błąd %o', (over, error) => expect(groupFormToConfig(groupFormValues({ ...sysBase, ...over }), '48', engine)).toEqual({ ok: false, error }));
  it('zapis: nadpisy, odbiorcy, puste listy drugiego trybu i potwierdzenie wyłączone mimo zaznaczonego pola', () => {
    const out = groupFormToConfig(groupFormValues({ ...sysBase, confirmEnabled: 'on', senders: '601 000 001 Ania', members: '601000005\n601000006' }), '48', engine);
    expect(out).toMatchObject({ ok: true, config: {
      mode: 'system', origs: ['Firma X'], senders: [], members: [], prefix: 'Alert', confirm: { enabled: false },
      recipients: [{ phone: '48601000002', name: '' }, { phone: '48601000003', name: '' }],
    } });
  });
  it('powtórzony nadpis zapisuje się raz', () => {
    const out = groupFormToConfig(groupFormValues({ ...sysBase, origs: 'Firma X\nFIRMAX\ninfoSMS' }), '48', engine);
    expect(out).toMatchObject({ ok: true, config: { origs: ['Firma X', 'infoSMS'] } });
  });
  it('tryb lists i closed zapisują pustą listę nadpisów', () => {
    expect(groupFormToConfig(groupFormValues({ ...base, origs: 'Firma X' }), '48', engine)).toMatchObject({ ok: true, config: { mode: 'lists', origs: [] } });
    expect(groupFormToConfig(groupFormValues({ ...base, mode: 'closed', members: '601000005\n601000006', origs: 'Firma X' }), '48', engine)).toMatchObject({ ok: true, config: { mode: 'closed', origs: [] } });
  });
  it('wartości wracają do formularza: tryb, nadpisy i zaznaczone pole potwierdzenia ostrzeżenia', () => {
    expect(groupFormValues(sysBase)).toMatchObject({ mode: 'system', origs: 'Firma X', originAck: true });
    const config = (groupFormToConfig(groupFormValues({ ...sysBase, origs: 'Firma X\ninfoSMS' }), '48', engine) as { config: SmsGroupConfig }).config;
    expect(groupConfigToValues(config, baseValues)).toMatchObject({ mode: 'system', origs: 'Firma X\ninfoSMS', originAck: true, senders: '' });
    expect(groupConfigToValues(defaultSmsGroupConfig(), baseValues)).toMatchObject({ mode: 'lists', origs: '', originAck: false });
  });
  it('konfiguracja trybu system przechodzi w obie strony bez strat', () => {
    const config = (groupFormToConfig(groupFormValues(sysBase), '48', engine) as { config: SmsGroupConfig }).config;
    expect(groupFormToConfig(groupConfigToValues(config, baseValues), '48', engine)).toEqual({ ok: true, config });
  });
  it('próbka: pierwszy nadpis z listy w postaci z odbiornika i prefiks; nadpis z pola próbki bez spacji', () => {
    const config = (groupFormToConfig(groupFormValues(sysBase), '48', engine) as { config: SmsGroupConfig }).config;
    const v = groupConfigToValues(config, baseValues);
    expect(groupSampleEvent(v, config, NOW)).toMatchObject({ from: 'FirmaX', text: 'Alert Awaria pompy w hali B, proszę o kontakt' });
    expect(groupSampleEvent({ ...v, sampleFrom: 'infoSMS' }, config, NOW).from).toBe('infoSMS');
  });
});

describe('groupNeedsAdvanced', () => {
  it('Liquid albo warunek; limit części i nadmiar są w trybie prostym', () => {
    const d = defaultSmsGroupConfig();
    expect(groupNeedsAdvanced(d)).toBe(false);
    expect(groupNeedsAdvanced({ ...d, overflow: 'reject' })).toBe(false);
    expect(groupNeedsAdvanced({ ...d, maxParts: 2 })).toBe(false);
    expect(groupNeedsAdvanced({ ...d, text: { mode: 'liquid', template: '{{ body }}' } })).toBe(true);
    expect(groupNeedsAdvanced({ ...d, condition: { mode: 'builder', rules: [{ path: 'body', op: 'contains', value: 'x' }] } })).toBe(true);
    expect(groupNeedsAdvanced({ ...d, text: { mode: 'sender_body' }, confirm: { enabled: true } })).toBe(false);
  });
});
