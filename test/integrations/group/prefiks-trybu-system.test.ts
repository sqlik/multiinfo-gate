import { describe, expect, it } from 'vitest';
import { groupFormToConfig, groupFormValues } from '../../../src/admin/group-form.ts';
import { defaultSmsGroupConfig, parseConfig } from '../../../src/integrations/config.ts';
import { TemplateEngine } from '../../../src/integrations/templates.ts';

/**
 * Minimum prefiksu trybu `system` liczy znaki widoczne (grafemy), a prefiks ze znakiem niewidocznym albo
 * sterującym nie przechodzi: administrator widziałby zero albo jeden znak przy pięciu „znakach”.
 */
const engine = new TemplateEngine();
const system = (prefix: string) => ({
  ...defaultSmsGroupConfig(), mode: 'system', origs: ['Firma'], prefix, recipients: [{ phone: '48601000002', name: '' }],
});
const form = (prefix: string) => groupFormValues({
  name: 'Alarmy serwerowni', apiKeyId: '1', serviceId: '', orig: '', enabled: '1', preset: 'sms-grupa', throttleLimit: '10',
  throttleWindow: '10', eventLogLimit: '200', conditionMode: 'builder', mode: 'system', origs: 'Firma', originAck: 'on',
  recipients: '601000002', prefix, textMode: 'body', maxParts: '1', overflow: 'truncate',
});

const INVISIBLE: Array<[string, string]> = [
  ['pięć spacji zerowej szerokości', '​'.repeat(5)],
  ['pięć miękkich dywizów', '­'.repeat(5)],
  ['pięć znaków NUL', '\u0000'.repeat(5)],
  ['litera z czterema znakami łączącymi', `a${'́'.repeat(4)}`],
  ['jedno emoji rodziny (sekwencja ZWJ)', '\u{1F468}‍\u{1F469}‍\u{1F467}'],
  ['dwa widoczne znaki i trzy niewidoczne', `ab${'⁠'.repeat(3)}`],
];

describe('prefiks trybu system liczy znaki widoczne', () => {
  it.each(INVISIBLE)('schemat odrzuca prefiks: %s', (_, prefix) => {
    expect(() => parseConfig('sms_group', system(prefix))).toThrow();
  });
  it.each(INVISIBLE)('formularz odrzuca prefiks: %s', (_, prefix) => {
    expect(groupFormToConfig(form(prefix), '48', engine).ok).toBe(false);
  });
  it('formularz wyjaśnia, że prefiks zawiera znak niewidoczny albo sterujący, także poza trybem system', () => {
    expect(groupFormToConfig(form('kod7319\u200B'), '48', engine)).toEqual({ ok: false, error: 'Prefiks nie może zawierać znaków niewidocznych ani sterujących.' });
    expect(groupFormToConfig({ ...form('serw\u00ADis'), mode: 'lists', senders: '601000001' }, '48', engine)).toEqual({ ok: false, error: 'Prefiks nie może zawierać znaków niewidocznych ani sterujących.' });
  });
  it('prefiksy złożone z co najmniej 5 znaków widocznych nadal przechodzą', () => {
    for (const prefix of ['Alert', 'kod7319', 'Łódź1', '\u{1F6A8}'.repeat(5)]) {
      expect(parseConfig('sms_group', system(prefix)).prefix).toBe(prefix);
      expect(groupFormToConfig(form(prefix), '48', engine).ok).toBe(true);
    }
  });
});
