import { describe, expect, it } from 'vitest';
import { defaultSmsGroupConfig } from '../../../src/integrations/config.ts';
import { matchPrefix, prefixProblem, prefixProblemReason, samePrefix } from '../../../src/integrations/group/prefix.ts';

describe('prefixProblem: reguła prefiksu grupy z 1.15', () => {
  it.each([
    ['lists', '', false, 'missing'],
    ['lists', 'Alert:', false, 'colon'],
    ['lists', 'serwis:awaria', false, 'colon'],
    ['lists', 'a\u200Bb', false, 'invalid'],
    ['lists', 'serwis\u3164', false, 'invalid'],
    ['lists', 'serwis\uFE0F', false, 'invalid'],
    ['system', 'kod7319\u034F', false, 'invalid'],
    ['lists', 'serwis\uFFA0', false, 'invalid'],
    ['lists', 'x'.repeat(21), false, 'invalid'],
    ['lists', 'dla serwisu', false, 'invalid'],
    ['system', 'Alrt', false, 'invalid'],
    ['system', '\u{1F6A8}\u{1F6A8}\u{1F6A8}', false, 'invalid'],
    ['lists', '', true, 'missing'],
    ['lists', 'Alert:', true, 'colon'],
    ['lists', 'serwis', true, 'duplicate'],
    ['lists', '!Hola', false, null],
    ['lists', '#serwis', false, null],
    ['lists', 'kod-7319', false, null],
    ['lists', 'x'.repeat(20), false, null],
    ['system', 'kod7319', false, null],
  ] as const)('tryb %s, prefiks %j, duplikat %s: %s', (mode, prefix, dup, expected) => {
    expect(prefixProblem({ ...defaultSmsGroupConfig(), mode, prefix }, dup)).toBe(expected);
  });

  it.each([
    ['missing', null, 'grupa bez prefiksu'],
    ['colon', null, 'prefiks zawiera dwukropek'],
    ['invalid', null, 'prefiks niezgodny z zasadami grupy'],
    ['duplicate', { name: 'Dyżur IT' }, 'prefiks używany przez grupę Dyżur IT'],
    ['duplicate', { name: null }, 'prefiks używany przez inną grupę'],
    ['duplicate', null, 'prefiks zwolniony przez inną grupę'],
  ] as const)('prefixProblemReason(%s, %o) = %s', (problem, holder, expected) => expect(prefixProblemReason(problem, holder)).toBe(expected));

  it('samePrefix porównuje bez wielkości liter i polskich znaków', () => {
    expect(samePrefix('Łódź', 'lodz')).toBe(true);
    expect(samePrefix('Serwis', 'serwis')).toBe(true);
    expect(samePrefix('serwis', 'serwis2')).toBe(false);
  });

  // matchPrefix się nie zmienia (specyfikacja 5.2); test przypina granicę prefiksu na spacji albo dwukropku.
  it('serwis!awaria nie pasuje do prefiksu serwis, a serwis:awaria pasuje', () => {
    expect(matchPrefix('serwis!awaria', 'serwis').ok).toBe(false);
    expect(matchPrefix('serwis:awaria', 'serwis')).toEqual({ ok: true, body: 'awaria' });
  });
});
