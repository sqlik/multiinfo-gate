// Próbka „Sprawdź” podaje nadpis w postaci, w jakiej odbiornik przekazuje nadawcę do potoku (normalizeSender
// zdejmuje spacje, kropki, myślniki i nawiasy), dlatego szablon z {{ from }} wygląda w podglądzie jak w SMS-ie.
import { beforeEach, describe, expect, it } from 'vitest';
import { groupConfigToValues, groupFormToConfig, groupFormValues, groupSampleEvent } from '../../src/admin/group-form.ts';
import type { SmsGroupConfig } from '../../src/integrations/config.ts';
import { TemplateEngine } from '../../src/integrations/templates.ts';
import { normalizeSender } from '../../src/text/phone.ts';
import { startAdminHarness, seedAccount, type AdminHarness } from '../helpers/admin-app.ts';

const NOW = new Date('2026-10-30T10:00:00Z');
const engine = new TemplateEngine();
const sys = {
  name: 'Alarmy serwerowni', apiKeyId: '1', serviceId: '', orig: '', enabled: '1', preset: 'sms-grupa', throttleLimit: '10', throttleWindow: '10', eventLogLimit: '200',
  conditionMode: 'builder', mode: 'system', origs: 'Firma X', recipients: '601000002', prefix: 'kod7319', originAck: 'on', textMode: 'body', maxParts: '1', overflow: 'truncate',
};
const base = { name: 'Alarmy serwerowni', apiKeyId: '1', serviceId: '', orig: '', enabled: true, preset: 'sms-grupa', storePayloads: false };

describe('nadawca próbki w postaci, w jakiej przekazuje go odbiornik', () => {
  const config = (groupFormToConfig(groupFormValues(sys), '48', engine) as { ok: true; config: SmsGroupConfig }).config;
  const v = groupConfigToValues(config, base);

  it('domyślna próbka: pierwszy nadpis tak, jak zapisałby go odbiornik', () => {
    expect(groupSampleEvent(v, config, NOW).from).toBe(normalizeSender('Firma X', '48'));
  });
  it('nadpis wpisany w polu próbki: tak, jak zapisałby go odbiornik', () => {
    expect(groupSampleEvent({ ...v, sampleFrom: 'Firma X' }, config, NOW).from).toBe(normalizeSender('Firma X', '48'));
    expect(groupSampleEvent({ ...v, sampleFrom: '+48 601 000 001' }, config, NOW).from).toBe('48601000001');
  });
});

describe('„Sprawdź” z szablonem {{ from }} pokazuje to, co otrzymają odbiorcy', () => {
  let h: AdminHarness;
  let apiKeyId: number;
  beforeEach(async () => {
    h = await startAdminHarness(NOW);
    const accountId = seedAccount(h);
    apiKeyId = h.apiKeys.insert({
      accountId, name: 'Firma serwisowa', keyHash: 'argon2:aaa', keyPrefix: 'a1b2c3d4', defaultServiceId: '24138', defaultOrig: null, maxParts: 5, ratePerMin: 60,
      webhookUrl: null, webhookSecret: null, serviceIds: ['24138'],
    });
  });

  it('podgląd: FirmaX, bo odbiornik zdejmuje spację z nadpisu (receiver.ts, normalizeSender)', async () => {
    const params = new URLSearchParams({
      kind: 'sms_group', preset: 'sms-grupa', ...sys, apiKeyId: String(apiKeyId), textMode: 'liquid', textTemplate: '{{ from }}: {{ body }}',
      tryb: 'zaawansowany', action: 'sprawdz', sampleFrom: '', sampleText: 'kod7319 awaria UPS',
    });
    const res = await h.app.inject({ method: 'POST', url: '/integracje', headers: { cookie: h.cookie, 'content-type': 'application/x-www-form-urlencoded' }, payload: params.toString() });
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('Nadawca na liście');
    expect(res.body).toContain(`${normalizeSender('Firma X', '48')}: awaria UPS`);
  });
});
