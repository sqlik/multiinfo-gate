import { describe, expect, it } from 'vitest';
import { defaultSmsGroupConfig, parseConfig } from '../../../src/integrations/config.ts';
import { foldText } from '../../../src/integrations/group/prefix.ts';
import { normalizeSender } from '../../../src/text/phone.ts';
import { groupRecipients, groupSender, memberLines, origKey, origLines, parseMemberLines, parseOrigLines } from '../../../src/integrations/group/members.ts';

describe('parseMemberLines', () => {
  it('czyta numer i nazwę, normalizuje i usuwa powtórzenia', () => {
    expect(parseMemberLines('601 000 001 Ania Kowalska\n+48 601 000 002\n0601000001 Ania\n\n48601000003 Basia', '48')).toEqual({ ok: true, members: [
      { phone: '48601000001', name: 'Ania Kowalska' }, { phone: '48601000002', name: '' }, { phone: '48601000003', name: 'Basia' },
    ] });
  });
  it('zły numer wraca zdaniem z numerem', () => {
    const out = parseMemberLines('601 000 001\n12 Jan', '48');
    expect(out).toMatchObject({ ok: false });
    expect((out as { error: string }).error).toContain('„12 Jan”');
  });
  it('zły numer z przyczyną wraca zdaniem z przyczyną', () => {
    const out = parseMemberLines('4848601000001 Ania', '48');
    expect((out as { error: string }).error).toContain('podwojony');
  });
  it('nazwa dłuższa niż 40 znaków to błąd', () => {
    expect(parseMemberLines(`601000001 ${'a'.repeat(41)}`, '48')).toMatchObject({ ok: false, error: expect.stringContaining('40') });
  });
  it('wiersz z numerem, tysiącami spacji i znakiem spoza wzorca kończy się od razu, bez wielokrotnego dopasowania', () => {
    const started = performance.now();
    const out = parseMemberLines(`1${' '.repeat(100_000)}!`, '48');
    expect(performance.now() - started).toBeLessThan(100);
    expect(out).toMatchObject({ ok: false });
  });
  it('wiersz dłuższy niż 200 znaków to błąd z numerem wiersza', () => {
    expect(parseMemberLines(`601000001 Ania\n601000002 ${'a'.repeat(30)}${' '.repeat(170)}x`, '48'))
      .toEqual({ ok: false, error: 'Wiersz 2 listy numerów liczy więcej niż 200 znaków.' });
  });
  it('numer z nawiasami, kropkami i plusem, a nazwa od pierwszej litery', () => {
    expect(parseMemberLines('+48 (601) 000.001 Jan Kowalski', '48')).toEqual({ ok: true, members: [{ phone: '48601000001', name: 'Jan Kowalski' }] });
  });
  it('pusty tekst to pusta lista', () => {
    expect(parseMemberLines('\n  \n', '48')).toEqual({ ok: true, members: [] });
  });
  it('memberLines odtwarza linie z nazwą i bez', () => {
    expect(memberLines([{ phone: '48601000001', name: 'Ania' }, { phone: '48601000002', name: '' }])).toBe('48601000001 Ania\n48601000002');
  });
});

describe('groupSender i groupRecipients', () => {
  it('w obu trybach; grupa zamknięta bez nadawcy, jedyny członek bez odbiorców', () => {
    const lists = { ...defaultSmsGroupConfig(), senders: [{ phone: '48601000001', name: 'Ania' }], recipients: [{ phone: '48601000002', name: 'Marek' }, { phone: '48601000003', name: '' }, { phone: '48601000002', name: '' }] };
    expect(groupSender(lists, '48601000001')).toEqual({ phone: '48601000001', name: 'Ania' });
    expect(groupSender(lists, '48601000002')).toBeNull();
    expect(groupRecipients(lists, '48601000001')).toEqual(['48601000002', '48601000003']);
    const closed = { ...defaultSmsGroupConfig(), mode: 'closed' as const, members: [{ phone: '48601000001', name: '' }, { phone: '48601000002', name: '' }, { phone: '48601000001', name: 'dubel' }] };
    expect(groupRecipients(closed, '48601000001')).toEqual(['48601000002']);
    expect(groupRecipients({ ...closed, members: [closed.members[0]!] }, '48601000001')).toEqual([]);
    expect(groupSender(closed, '48601000002')).toEqual({ phone: '48601000002', name: '' });
    expect(groupSender(closed, '48601000009')).toBeNull();
  });
  it('tryb lists nie czyta członków, a closed nie czyta nadawców', () => {
    const mixed = { ...defaultSmsGroupConfig(), senders: [{ phone: '48601000001', name: '' }], recipients: [{ phone: '48601000002', name: '' }], members: [{ phone: '48601000005', name: '' }, { phone: '48601000006', name: '' }] };
    expect(groupSender(mixed, '48601000005')).toBeNull();
    expect(groupSender({ ...mixed, mode: 'closed' }, '48601000001')).toBeNull();
    expect(groupRecipients({ ...mixed, mode: 'closed' }, '48601000005')).toEqual(['48601000006']);
  });
});

describe('nadpisy', () => {
  it('origKey sprowadza nadpis do postaci z odbiornika, bez względu na wielkość liter', () => {
    expect(origKey(' Firma X ')).toBe('firmax');
    expect(origKey('INFOSMS')).toBe(origKey('infoSMS'));
  });
  it('parseOrigLines przycina, pomija puste wiersze i powtórzenia według origKey', () => {
    expect(parseOrigLines('Dyspozytor\n infoSMS \nINFOSMS\n\nFirma X')).toEqual({ ok: true, origs: ['Dyspozytor', 'infoSMS', 'Firma X'] });
  });
  it.each(['8080', 'Dyspozytor12', 'Fir\u0007ma'])('parseOrigLines odrzuca %j zdaniem z nadpisem', (line) => {
    expect(parseOrigLines(`Firma\n${line}`)).toEqual({ ok: false, error: `Nadpis „${line}” jest nieprawidłowy. Nadpis liczy od 1 do 11 znaków i zawiera co najmniej jedną literę.` });
  });
  it('parseOrigLines nie powtarza w komunikacie wiersza dłuższego niż 200 znaków', () => {
    expect(parseOrigLines(`Firma\n${'x'.repeat(5000)}`)).toEqual({ ok: false, error: 'Wiersz 2 listy nadpisów liczy więcej niż 200 znaków.' });
  });
  it('origLines zapisuje jeden nadpis w wierszu', () => {
    expect(origLines(['Firma X', 'infoSMS'])).toBe('Firma X\ninfoSMS');
  });
  it('groupSender w trybie system: wielkość liter i spacje bez znaczenia, numer i obcy nadpis odrzucone', () => {
    const config = { ...defaultSmsGroupConfig(), mode: 'system' as const, origs: ['Firma X', 'infoSMS'], prefix: 'Alert' };
    expect(groupSender(config, 'FirmaX')).toEqual({ phone: 'FirmaX', name: 'Firma X' });
    expect(groupSender(config, 'INFOSMS')).toEqual({ phone: 'INFOSMS', name: 'infoSMS' });
    expect(groupSender(config, '48601000001')).toBeNull();
    expect(groupSender(config, 'Inny')).toBeNull();
  });
  it('groupSender w trybie system nie dopuszcza numeru z listy nadawców, a tryb lists nie dopuszcza nadpisu', () => {
    const config = { ...defaultSmsGroupConfig(), mode: 'system' as const, origs: ['Firma'], senders: [{ phone: '48601000001', name: 'Ania' }] };
    expect(groupSender(config, '48601000001')).toBeNull();
    expect(groupSender({ ...config, mode: 'lists' }, 'Firma')).toBeNull();
  });
  it('groupRecipients w trybie system to lista odbiorców', () => {
    const config = { ...defaultSmsGroupConfig(), mode: 'system' as const, origs: ['Firma'], recipients: [{ phone: '48601000002', name: '' }] };
    expect(groupRecipients(config, 'Firma')).toEqual(['48601000002']);
  });
});

describe('nadpis z polskimi literami pasuje bez polskich znaków, jak prefiks', () => {
  it('nadpis „Serwis Łódź” jest odrzucany przy zapisie albo pasuje do „Serwis Lodz” z odbiornika', () => {
    const parsed = parseOrigLines('Serwis Łódź');
    if (!parsed.ok) {
      expect(parsed.error).toContain('Serwis Łódź');
      return;
    }
    const config = parseConfig('sms_group', {
      ...defaultSmsGroupConfig(), mode: 'system', origs: parsed.origs, prefix: 'kod7319', recipients: [{ phone: '48601000002', name: '' }],
    });
    const from = normalizeSender('Serwis Lodz', '48');
    expect(foldText('Łódź')).toBe(foldText('Lodz'));
    expect(groupSender(config, from)).toEqual({ phone: 'SerwisLodz', name: 'Serwis Łódź' });
  });
});

describe('postać porównania nadpisu jest stała po normalizacji odbiornika', () => {
  it('origKey(normalizeSender(x)) jest równe origKey(x) dla nadpisu z dwoma plusami', () => {
    expect(origKey(normalizeSender('++Info', '48'))).toBe(origKey('++Info'));
  });
  it('nadpis „++Info” z listy dopuszcza ten sam nadpis z odbiornika', () => {
    const config = parseConfig('sms_group', {
      ...defaultSmsGroupConfig(), mode: 'system', origs: ['++Info'], prefix: 'kod7319', recipients: [{ phone: '48601000002', name: '' }],
    });
    expect(groupSender(config, normalizeSender('++Info', '48'))).not.toBeNull();
  });
  it('formularz zapisuje „+Info” i „++Info” raz, bo odbiornik nie odróżnia ich po zapisie', () => {
    expect(parseOrigLines('+Info\n++Info')).toEqual({ ok: true, origs: ['+Info'] });
  });
});
