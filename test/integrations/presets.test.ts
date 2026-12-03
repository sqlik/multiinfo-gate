import { describe, expect, it } from 'vitest';
import { defaultInboundConfig, defaultMailInConfig, defaultOutboundConfig, defaultSmsGroupConfig, parseConfig, type InboundConfig } from '../../src/integrations/config.ts';
import { PRESETS, catalogFor, presetById, presetsFor } from '../../src/integrations/presets/index.ts';
import { previewInbound, previewSmsGroup } from '../../src/integrations/pipeline.ts';
import { TemplateEngine } from '../../src/integrations/templates.ts';
import { paramPatternFor } from '../../src/admin/simple-form.ts';
import { buildOutboundContext, renderOutbound } from '../../src/worker/integrations.ts';

const engine = new TemplateEngine();
const NOW = new Date('2026-09-02T10:00:00Z');
const received = { id: 'in_1', serviceId: '24138', from: '48601000001', to: '7968', kind: 'text', text: 'Pomocy, nie działa', receivedAt: NOW.toISOString(), relatedMessageId: null };
const outboundOf = (preset: (typeof PRESETS)[number]) => {
  const config = { ...defaultOutboundConfig(), url: 'https://example.invalid/x', ...preset.outbound };
  if (!/^https?:\/\/[^…]+$/.test(config.url)) config.url = 'https://example.invalid/x';
  return config;
};

describe('gotowe ustawienia', () => {
  it('identyfikatory są unikalne, custom ostatni, rejestr działa', () => {
    const ids = PRESETS.map((p) => p.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.at(-1)).toBe('custom');
    expect(presetById('uptime-kuma')?.name).toBe('Uptime Kuma');
    expect(presetById('brak')).toBeUndefined();
    expect(presetsFor('webhook_in').map((p) => p.id)).toEqual(['prosty-json', 'n8n', 'uptime-kuma', 'grafana', 'zabbix', 'woocommerce', 'woocommerce-klient', 'fakturownia', 'fakturownia-klient', 'home-assistant', 'freescout-zgloszenie', 'freshdesk-zgloszenie', 'custom']);
    expect(presetsFor('webhook_out').map((p) => p.id)).toEqual(['prosty-json', 'n8n', 'home-assistant', 'freescout', 'freshdesk', 'slack', 'ntfy', 'bitrix24', 'custom']);
    expect(presetsFor('mail_in').map((p) => p.id)).toEqual(['poczta-m365', 'poczta-gmail', 'poczta-home', 'poczta-ovh', 'poczta-wlasny']);
    expect(presetsFor('sms_group').map((p) => p.id)).toEqual(['sms-grupa']);
    expect(presetsFor('power_automate').map((p) => p.id)).toEqual(['power-automate']);
    expect(presetsFor('agent').map((p) => p.id)).toEqual(['agent-ai']);
  });
  it('katalog „do SMS” pokazuje Power Automate po n8n i Agent AI po Power Automate, choć obie integracje mają własne kind', () => {
    expect(catalogFor('webhook_in').map((p) => p.id)).toEqual(['prosty-json', 'n8n', 'power-automate', 'agent-ai', 'uptime-kuma', 'grafana', 'zabbix', 'woocommerce', 'woocommerce-klient', 'fakturownia', 'fakturownia-klient', 'home-assistant', 'freescout-zgloszenie', 'freshdesk-zgloszenie', 'custom']);
    expect(catalogFor('webhook_out').map((p) => p.id)).toEqual(presetsFor('webhook_out').map((p) => p.id));
    expect(presetById('power-automate')).toMatchObject({ name: 'Power Automate', kinds: ['power_automate'], listedUnder: 'webhook_in' });
    expect(presetById('agent-ai')).toMatchObject({ name: 'Agent AI', kinds: ['agent'], listedUnder: 'webhook_in' });
    expect(presetById('agent-ai')!.guide).toContain('„Agenci AI”');
  });
  it('sms-grupa: przykładowe zdarzenie z prefiksem daje treść bez prefiksu dla listy', () => {
    const preset = presetById('sms-grupa')!;
    expect(preset).toMatchObject({ name: 'SMS do grupy', kinds: ['sms_group'] });
    expect(preset.warning).toContain('20 numerów oznacza 20 wiadomości');
    expect(preset.guide).toContain('Serwis: awaria pompy');
    const config = parseConfig('sms_group', { ...defaultSmsGroupConfig(), ...preset.smsGroup, senders: [{ phone: '48601000001', name: 'Ania' }], recipients: ['48601000002'], prefix: 'serwis' });
    const p = previewSmsGroup(engine, config, { ...received, text: 'Serwis: jutro odprawa 8:00' }, NOW);
    expect(p).toMatchObject({ senderAllowed: true, prefixMatched: true, recipients: ['48601000002'], text: 'jutro odprawa 8:00', parts: 1 });
  });
  it('ustawienia poczty mają port 993, TLS i instrukcję o haśle; home.pl bez nazwy serwera (per konto); Własny serwer ma puste pola', () => {
    for (const id of ['poczta-gmail', 'poczta-home', 'poczta-ovh']) {
      const p = presetById(id)!;
      expect(p.kinds).toEqual(['mail_in']);
      expect(p.mailIn?.imap).toMatchObject({ port: 993, security: 'tls', verifyCert: true });
      expect(p.guide.toLowerCase()).toContain('hasło');
      expect(p.sampleSource).toMatch(/2026-/);
      expect(() => parseConfig('mail_in', { ...defaultMailInConfig(), ...p.mailIn })).not.toThrow();
    }
    expect(presetById('poczta-gmail')?.mailIn?.imap?.host).toBe('imap.gmail.com');
    expect(presetById('poczta-ovh')?.mailIn?.imap?.host).toBe('imap.mail.ovh.net');
    expect(presetById('poczta-home')?.mailIn?.imap?.host).toBe('');
    expect(presetById('poczta-home')?.guide).toContain('Panel');
    expect(presetById('poczta-wlasny')?.mailIn?.imap?.host ?? '').toBe('');
    expect(presetById('poczta-gmail')?.guide).toContain('kosz');
    // Outlook.com i Microsoft 365 nie przyjmują hasła do IMAP od 2024-09-16: nie ma kafelka, dokumentacja mówi dlaczego.
    expect(presetById('poczta-outlook')).toBeUndefined();
    const m365 = presetById('poczta-m365');
    expect(m365?.name).toBe('Microsoft 365');
    expect(m365?.mailIn?.imap).toMatchObject({ host: 'outlook.office365.com', port: 993, security: 'tls', verifyCert: true, auth: { mode: 'm365' } });
    expect(m365?.guide).toContain('uruchomienie/#48-konto-microsoft-365');
  });
  it('wartości z ładunku w adresie zapytania uzupełniającego są kodowane', () => {
    for (const preset of PRESETS) {
      const url = preset.inbound?.enrich?.url;
      if (url === undefined) continue;
      // Ładunek podaje ten, kto zna sekret webhooka. Bez kodowania wstawiłby ukośnik albo znak
      // zapytania i przestawiłby żądanie na inną końcówkę API konta.
      for (const znacznik of url.matchAll(/\{\{([^}]*)\}\}/g)) {
        expect(znacznik[1], `${preset.id}: ${znacznik[0]}`).toMatch(/\|\s*url_encode\s*$/);
      }
    }
  });
  it('każde ustawienie ma konfigurację dla każdego swojego rodzaju, instrukcję i sekrety ze wskazówką', () => {
    for (const p of PRESETS) {
      if (p.kinds.includes('webhook_in')) expect(p.inbound, p.id).toBeDefined();
      if (p.kinds.includes('webhook_out')) expect(p.outbound, p.id).toBeDefined();
      if (p.kinds.includes('mail_in')) expect(p.mailIn, p.id).toBeDefined();
      if (p.kinds.includes('sms_group')) expect(p.smsGroup, p.id).toBeDefined();
      expect(p.guide.length, p.id).toBeGreaterThan(40);
      for (const s of p.secrets ?? []) expect(s.hint.length, `${p.id}:${s.ref}`).toBeGreaterThan(5);
    }
  });
  for (const preset of PRESETS) {
    it(`${preset.id}: konfiguracje domyślne przechodzą walidację`, () => {
      if (preset.inbound) expect(() => parseConfig('webhook_in', { ...defaultInboundConfig(), ...preset.inbound })).not.toThrow();
      if (preset.outbound) expect(() => parseConfig('webhook_out', outboundOf(preset))).not.toThrow();
    });
    it(`${preset.id}: szablony przechodzą walidację silnika`, () => {
      const inboundText = preset.inbound?.text;
      if (inboundText?.mode === 'liquid') expect(engine.validate(inboundText.template)).toBeNull();
      const body = preset.outbound?.body;
      if (body && body.mode !== 'form') expect(engine.validate(body.template)).toBeNull();
      for (const h of preset.outbound?.headers ?? []) if (h.value !== undefined) expect(engine.validate(h.value)).toBeNull();
    });
    if (preset.inbound && preset.sample !== undefined && preset.expect) {
      it(`${preset.id}: przykładowy ładunek daje oczekiwany wynik`, () => {
        const config = { ...defaultInboundConfig(), ...preset.inbound };
        const out = previewInbound(engine, config, preset.sample, '48', NOW, preset.enrichSample);
        expect(out.error).toBeNull();
        if (preset.expect!.skipped) expect(out.matches).toBe(false);
        if (preset.expect!.recipients) expect(out.recipients).toEqual(preset.expect!.recipients);
        if (preset.expect!.text !== undefined) expect(out.text).toBe(preset.expect!.text);
      });
    }
    if (preset.outbound && (preset.expect?.outboundJson || preset.expect?.outboundText !== undefined)) {
      it(`${preset.id}: zdarzenie message.received daje oczekiwane body`, () => {
        const out = renderOutbound(engine, outboundOf(preset), {}, buildOutboundContext('message.received', received, { name: 'Test' }, NOW));
        if (preset.expect!.outboundJson) expect(JSON.parse(out.body)).toEqual(preset.expect!.outboundJson);
        if (preset.expect!.outboundText !== undefined) {
          expect(out.body).toBe(preset.expect!.outboundText);
          expect(out.contentType).toBe('text/plain; charset=utf-8');
        }
      });
    }
  }
  for (const preset of PRESETS.filter((p) => p.simple?.inbound)) {
    it(`${preset.id}: tryb prosty - każdy wariant „kiedy” i „co w SMS-ie” działa na próbce, pierwszy wariant „kiedy” przepuszcza próbkę`, () => {
      const simple = preset.simple!.inbound!;
      expect(simple.when.length).toBeGreaterThan(0);
      expect(simple.text.length).toBeGreaterThan(0);
      expect(new Set(simple.when.map((w) => w.id)).size).toBe(simple.when.length);
      expect(new Set(simple.text.map((w) => w.id)).size).toBe(simple.text.length);
      for (const w of simple.when) {
        for (const t of simple.text) {
          const config = parseConfig('webhook_in', { ...defaultInboundConfig(), ...preset.inbound, condition: w.condition, text: t.text });
          const out = previewInbound(engine, config, preset.sample, '48', NOW, preset.enrichSample);
          expect(out.error, `${preset.id} ${w.id} ${t.id}`).toBeNull();
          if (out.matches) expect(out.text, `${preset.id} ${t.id}`).not.toBe('');
        }
      }
      const first = parseConfig('webhook_in', { ...defaultInboundConfig(), ...preset.inbound, condition: simple.when[0]!.condition });
      expect(previewInbound(engine, first, preset.sample, '48', NOW).matches, `${preset.id} ${simple.when[0]!.id}`).toBe(true);
      // Wariant domyślny treści to ten sam szablon, co w trybie zaawansowanym.
      expect(simple.text[0]!.text).toEqual(preset.inbound!.text);
    });
  }
  for (const preset of PRESETS.filter((p) => p.simple?.outbound)) {
    it(`${preset.id}: tryb prosty wychodzącej - parametry występują w szablonie body, sekrety w nagłówkach`, () => {
      const simple = preset.simple!.outbound!;
      const body = preset.outbound!.body!;
      for (const param of simple.params) {
        expect(body.mode).toBe('json');
        expect((body as { template: string }).template).toMatch(paramPatternFor(param));
      }
      for (const s of simple.secrets) expect(preset.outbound!.headers!.some((h) => h.valueRef === s.ref), `${preset.id} ${s.ref}`).toBe(true);
    });
  }

  it('ntfy: nagłówki z szablonu dostają numer nadawcy', () => {
    const out = renderOutbound(engine, outboundOf(presetById('ntfy')!), {}, buildOutboundContext('message.received', received, { name: 'Test' }, NOW));
    expect(out.headers['Title']).toBe('SMS od 48601000001');
  });

  it('Grafana: powrót daje OK, cztery alerty w grupie dają trzy nazwy i licznik', () => {
    const preset = presetById('grafana')!;
    const config = { ...defaultInboundConfig(), ...preset.inbound } as InboundConfig;
    const alert = (alertname: string, status = 'firing') => ({ status, labels: { alertname, grafana_folder: 'Alerty' }, annotations: {}, values: null });
    // Kształt „resolved” z Grafany 13.2.0: values null, title [RESOLVED], state ok.
    const resolved = previewInbound(engine, config, {
      receiver: 'sms', status: 'resolved', alerts: [alert('CPU high', 'resolved')],
      groupKey: '{}:{alertname="CPU high", grafana_folder="Alerty"}', title: '[RESOLVED] CPU high Alerty (web-1 critical)', state: 'ok',
    }, '48', NOW);
    expect(resolved.error).toBeNull();
    expect(resolved.text).toBe('OK: CPU high');
    const many = previewInbound(engine, config, { receiver: 'sms', status: 'firing', alerts: [alert('CPU high'), alert('Disk full'), alert('Swap'), alert('Load')] }, '48', NOW);
    expect(many.text).toBe('ALARM: CPU high, Disk full, Swap (+1)');
  });

  it('Zabbix: ładunek RESOLVED ma inny identyfikator niż PROBLEM i daje temat rozwiązania', () => {
    const preset = presetById('zabbix')!;
    const config = { ...defaultInboundConfig(), ...preset.inbound } as InboundConfig;
    const out = previewInbound(engine, config, {
      to: '48601000001', subject: 'Resolved in 1m 1s: High CPU utilization on web-1',
      message: 'Problem has been resolved at 18:57:38 on 2026.09.02\r\nProblem name: High CPU utilization on web-1\r\nProblem duration: 1m 1s\r\nHost: web-1\r\nSeverity: High\r\nOriginal problem ID: 26\r\n',
      eventId: '26:RESOLVED', status: 'RESOLVED',
    }, '48', NOW);
    expect(out.error).toBeNull();
    expect(out.recipients).toEqual(['48601000001']);
    expect(out.text).toBe('Resolved in 1m 1s: High CPU utilization on web-1');
    expect((preset.sample as { eventId: string }).eventId).not.toBe('26:RESOLVED');
  });

  it('Uptime Kuma: ładunek z przycisku „Test” (bez heartbeat) daje sam komunikat, UP daje OK', () => {
    const preset = presetById('uptime-kuma')!;
    const config = { ...defaultInboundConfig(), ...preset.inbound } as InboundConfig;
    const test = previewInbound(engine, config, { heartbeat: null, monitor: null, msg: 'webhook Testing' }, '48', NOW);
    expect(test.text).toBe('webhook Testing');
    const up = previewInbound(engine, config, {
      heartbeat: { monitorID: 54, status: 1, time: '2026-09-02 17:06:33.919', msg: '200 - OK', ping: 473, important: true, retries: 0 },
      monitor: { id: 54, name: 'Strona firmowa', url: 'https://firma.example' }, msg: '[Strona firmowa] [✅ Up] 200 - OK',
    }, '48', NOW);
    expect(up.text).toBe('OK: Strona firmowa - 200 - OK');
    // Z warunkiem z instrukcji ani UP, ani „Test” nie wysyła SMS-a.
    const withRule = { ...config, condition: { mode: 'builder' as const, rules: [{ path: 'heartbeat.status', op: 'eq' as const, value: '0' }] } };
    expect(previewInbound(engine, withRule, { heartbeat: null, monitor: null, msg: 'webhook Testing' }, '48', NOW).matches).toBe(false);
  });


  it('helpdeski: odpowiedź klienta ma inny nagłówek SMS-a niż nowe zgłoszenie', () => {
    const fs = presetById('freescout-zgloszenie')!;
    const fsConfig = { ...defaultInboundConfig(), ...fs.inbound } as InboundConfig;
    const reply = previewInbound(engine, fsConfig, { ...(fs.sample as object), threadsCount: 3 }, '48', NOW);
    expect(reply.text).toMatch(/^Odpowiedz klienta w #10143/);
    const fd = presetById('freshdesk-zgloszenie')!;
    const fdConfig = { ...defaultInboundConfig(), ...fd.inbound } as InboundConfig;
    const fdReply = previewInbound(engine, fdConfig, { ...(fd.sample as object), event: 'odpowiedz', subject: 'Nie działa' }, '48', NOW);
    expect(fdReply.text).toMatch(/^Odpowiedz klienta w #6541: Nie dziala - /);
  });

  it('Freshdesk: odpowiedź klienta z e-maila bez cytowanej korespondencji', () => {
    const fd = presetById('freshdesk-zgloszenie')!;
    const config = { ...defaultInboundConfig(), ...fd.inbound } as InboundConfig;
    const text = "Jan Nowak : <div>To jest odpowiedź klienta</div><div><br></div><div>----- Original message -----</div><div></div><div class='freshdesk_quote'><blockquote class='freshdesk_quote'><div>From: Support</div><div>Subject: Re: [#6541] Nie działa</div></blockquote></div>";
    const out = previewInbound(engine, config, { event: 'odpowiedz', ticket_id: '6541', text }, '48', NOW);
    expect(out.text).toBe('Odpowiedz klienta w #6541 - Jan Nowak : To jest odpowiedz klienta');
  });

  it('Fakturownia: webhook bez faktury jest pomijany, a wariant nieopłaconych odsiewa opłacone', () => {
    const preset = presetById('fakturownia')!;
    const config = (over: Partial<InboundConfig> = {}) => ({ ...defaultInboundConfig(), ...preset.inbound, ...over } as InboundConfig);
    // Webhook zdarzenia klienta ma inny kształt: bez numeru faktury nie ma z czego złożyć SMS-a.
    expect(previewInbound(engine, config(), { id: 276200905, app_name: 'fakturownia', locale: 'pl' }, '48', NOW).matches).toBe(false);

    const nieoplacone = preset.simple!.inbound!.when.find((w) => w.id === 'tylko-nieoplacone')!;
    const zWariantem = config({ condition: nieoplacone.condition });
    expect(previewInbound(engine, zWariantem, preset.sample, '48', NOW).matches).toBe(true);
    const oplacona = { ...(preset.sample as { deal: object }), deal: { ...(preset.sample as { deal: object }).deal, paid: true } };
    expect(previewInbound(engine, zWariantem, oplacona, '48', NOW).matches).toBe(false);
  });

  it('ustawienie wysyłające do klienta końcowego niesie ostrzeżenie o nadawcy', () => {
    const p = presetById('woocommerce-klient')!;
    expect(p.warning).toContain('Dynamiczny Nadpis');
    expect(p.warning).toContain('486610xxxxx');
    expect(p.inbound?.to?.fallback).toEqual([]);
  });

  it('WooCommerce do klienta pomija zamówienie bez telefonu oraz z wpisem, który nie jest numerem', () => {
    // Błąd znaczy kod 422, a sklep liczy go jako nieudane dostarczenie i po siódmym z rzędu wyłącza webhook.
    // Pole rozliczeniowe sklepu to zwykły tekst, więc trafia tam wszystko, co kupujący wpisze.
    const preset = presetById('woocommerce-klient')!;
    const odsiewane = ['', ' ', 'brak', 'nie podam', '601000001 lub 602000002', '+48 601 000 001 (dom)'];
    for (const phone of odsiewane) {
      const zamowienie = { ...(preset.sample as Record<string, unknown>), billing: { ...(preset.sample as { billing: object }).billing, phone } };
      for (const wariant of preset.simple!.inbound!.when) {
        const config = { ...defaultInboundConfig(), ...preset.inbound, condition: wariant.condition } as InboundConfig;
        expect(previewInbound(engine, config, zamowienie, '48', NOW).matches, `${wariant.id}: ${phone}`).toBe(false);
      }
    }
  });

  it('WooCommerce do klienta odpowiada sklepowi pominięciem, nie błędem, gdy numer jest nie do odczytania', () => {
    // Ostatnia zapora: numer, którego wzorzec nie odsiał, a bramka nie umie odczytać, nie może dać 422.
    expect(presetById('woocommerce-klient')!.inbound!.invalidRecipient).toBe('skip');
    expect(presetById('woocommerce')!.inbound!.invalidRecipient).toBeUndefined();
  });

  it('WooCommerce do klienta przepuszcza numer w każdym zapisie, jakiego używają kupujący', () => {
    const preset = presetById('woocommerce-klient')!;
    const przepuszczane = ['601000001', '601 000 001', '+48 601 000 001', '48-601-000-001', '(48) 601 000 001'];
    for (const phone of przepuszczane) {
      const zamowienie = { ...(preset.sample as Record<string, unknown>), billing: { ...(preset.sample as { billing: object }).billing, phone } };
      const config = { ...defaultInboundConfig(), ...preset.inbound } as InboundConfig;
      const out = previewInbound(engine, config, zamowienie, '48', NOW);
      expect(out.matches, phone).toBe(true);
      expect(out.recipients, phone).toEqual(['48601000001']);
    }
  });

  it('oba ustawienia WooCommerce odsiewają żądanie próbne sklepu', () => {
    // Body żądania próbnego po rozpakowaniu formularza; żaden wariant „kiedy” nie może go przepuścić.
    const proba = { webhook_id: '1' };
    for (const id of ['woocommerce', 'woocommerce-klient']) {
      const preset = presetById(id)!;
      for (const wariant of preset.simple!.inbound!.when) {
        const config = { ...defaultInboundConfig(), ...preset.inbound, condition: wariant.condition } as InboundConfig;
        expect(previewInbound(engine, config, proba, '48', NOW).matches, `${id}/${wariant.id}`).toBe(false);
      }
    }
  });
});
