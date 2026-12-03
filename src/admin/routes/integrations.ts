import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { matches } from '../../integrations/conditions.ts';
import { INTEGRATION_KINDS, MAIL_IN_PASSWORD_REF, defaultAgentConfig, defaultInboundConfig, defaultMailInConfig, defaultPowerAutomateConfig, defaultSmsGroupConfig, type AgentConfig, type InboundConfig, type IntegrationKind, type MailInConfig, type OutboundConfig, type PowerAutomateConfig, type SmsGroupConfig } from '../../integrations/config.ts';
import { previewInbound, previewMailIn, previewSmsGroup, type Shorten } from '../../integrations/pipeline.ts';
import { prepareLinks } from '../../links/shortener.ts';
import { checkMailbox } from '../../worker/mail-in.ts';
import { mailConfigToValues, mailFormToConfig, mailFormValues, mailWarnings, needsAdvanced, sampleMail, type MailFormValues } from '../mail-form.ts';
import { mailFormPage, type MailConnection, type MailFormOptions } from '../views/integration-mail.ts';
import { groupConfigToValues, groupFormToConfig, groupFormValues, groupNeedsAdvanced, groupSampleEvent, type GroupFormValues } from '../group-form.ts';
import { GROUP_MODE_LABELS, groupFormPage, type GroupFormOptions } from '../views/integration-group.ts';
import { catalogFor, presetById, presetsFor, type Preset } from '../../integrations/presets/index.ts';
import { buildPowerAutomateConnector, connectorAddress } from '../../api/power-automate.ts';
import { keyUsable } from '../../api/submit.ts';
import { cancelPackage } from '../../api/cancel-package.ts';
import { ApiError } from '../../api/errors.ts';
import { plural } from '../../text/plural.ts';
import { paConfigToValues, paFormToConfig, paFormValues, type PaFormValues } from '../power-automate-form.ts';
import { paFormPage, type PaFormOptions } from '../views/integration-power-automate.ts';
import { agentConfigToValues, agentFormToConfig, agentFormValues, type AgentFormValues } from '../agent-form.ts';
import { agentFormPage, type AgentFormOptions } from '../views/integration-agent.ts';
import { connectionItems } from './agent-connections.ts';
import { needsWarning } from '../../agents/scopes.ts';
import { PRIVATE_MAIL_MESSAGE, PRIVATE_TARGET_MESSAGE, hostTarget, systemResolver, webhookTarget } from '../../net/private-address.ts';
import { guardedConnect, type MailboxAuth } from '../../integrations/mail/client.ts';
import { imapTarget, m365MailboxAuth } from '../../m365/mailbox.ts';
import { isSmsGroup, type BrokenIntegration, type IntegrationRow } from '../../store/integrations.ts';
import { PREFIX_RELEASED_REASON, prefixProblem, prefixProblemReason } from '../../integrations/group/prefix.ts';
import { BROKEN_LOG_LIMIT, buildOutboundContext, previewOutbound } from '../../worker/integrations.ts';
import { formToConfig, formValues, type ExistingSecrets } from '../integration-form.ts';
import { detectSimple, hasSimple, simpleDefaults, simpleLabels, simpleToValues, simpleValuesFromBody, type SimpleValues } from '../simple-form.ts';
import { modeSwitch, simpleFormPage } from '../views/integration-simple.ts';
import type { Renderer } from '../render.ts';
import type { AdminDeps } from '../server.ts';
import { WINDOW_MS } from '../window.ts';
import {
  brokenIntegrationPage, chooseKindPage, choosePresetPage, integrationDetailPage, integrationFormPage, integrationsPage, valuesFromPreset, valuesOf,
  type CreatedHook, type FormContext, type FormPreview, type IntegrationFormValues, type IntegrationsFilter, type IntegrationView, type BrokenView,
  type KeyOption,
} from '../views/integrations.ts';

type Body = Record<string, string | string[] | undefined>;

/** To, co zostaje po walidacji formularza: konfiguracja, komplet sekretów do zapisu i czy sekrety się zmieniły. */
interface SavedForm {
  config: IntegrationRow['config']; secrets: Record<string, string>; secretsChanged: boolean;
  keyId: number; accountId: number; v: IntegrationFormValues;
}

const isKind = (raw: string | undefined): raw is IntegrationKind => (INTEGRATION_KINDS as string[]).includes(raw ?? '');

export function registerIntegrationRoutes(app: FastifyInstance, deps: AdminDeps, render: Renderer): void {
  const now = deps.now ?? (() => new Date());

  const presetNames = new Map(INTEGRATION_KINDS.flatMap((k) => presetsFor(k)).map((p) => [p.id, p.name]));

  /** Czynne klucze z usługami i nadpisami - do wyboru w formularzu i do filtra listy. Wygasły klucz nie wyśle SMS-a. */
  const keyOptions = (): KeyOption[] => {
    const accounts = new Map(deps.accounts.list().map((a) => [a.id, a.name]));
    return deps.apiKeys.list().filter((k) => keyUsable(k, now()).ok).map((k) => ({
      id: k.id, name: k.name, accountName: accounts.get(k.accountId) ?? `konto ${k.accountId}`,
      serviceIds: k.allowedServiceIds, origs: k.allowedOrigs,
    }));
  };

  const brokenViewOf = (broken: BrokenIntegration): BrokenView => {
    const key = deps.apiKeys.get(broken.apiKeyId);
    const account = key ? deps.accounts.get(key.accountId) : undefined;
    return {
      broken, keyName: key?.name ?? `klucz ${broken.apiKeyId}`, accountName: account?.name ?? '',
      presetName: presetNames.get(broken.preset) ?? broken.preset, lastEvent: deps.integrationEvents.latest(broken.id) ?? null,
    };
  };

  /**
   * Przyczyna problemu z prefiksem grupy (1.15) albo null. Panel ma jednego administratora, dlatego przyczyna duplikatu
   * podaje nazwę grupy, która zachowała prefiks, także grupy innego konta.
   */
  const prefixReasonOf = (row: IntegrationRow): string | null => {
    if (!isSmsGroup(row)) return null;
    const problem = prefixProblem(row.config, row.prefixDuplicate === 1);
    if (problem === null) return null;
    const holder = problem === 'duplicate' ? deps.integrations.prefixHolderName(row.id, now()) : null;
    return prefixProblemReason(problem, holder === null ? null : { name: holder });
  };

  const viewOf = (row: IntegrationRow, since: Date): IntegrationView => {
    const key = deps.apiKeys.get(row.apiKeyId);
    const account = key ? deps.accounts.get(key.accountId) : undefined;
    return {
      row, keyName: key?.name ?? `klucz ${row.apiKeyId}`, accountName: account?.name ?? '',
      presetName: presetNames.get(row.preset) ?? row.preset,
      counts: deps.integrationEvents.countsSince(row.id, since),
      lastEvent: deps.integrationEvents.latest(row.id) ?? null,
      mailbox: row.kind === 'mail_in' ? deps.mailIn?.state(row.id) ?? null : null,
      activeConnections: row.kind === 'agent' ? deps.agentConnections.countActive(row.id, key?.expiresAt ?? null, now()) : null,
      prefixProblem: prefixReasonOf(row),
      now: now(),
    };
  };

  /** Przycisk „Do SMS” obejmuje także integracje z Power Automate i agentów AI: wysyłają SMS na wywołanie aplikacji. */
  const KIND_OF_FILTER: Record<'in' | 'out' | 'mail' | 'grupa', IntegrationKind[]> = {
    in: ['webhook_in', 'power_automate', 'agent'], out: ['webhook_out'], mail: ['mail_in'], grupa: ['sms_group'],
  };

  const listBody = (request: FastifyRequest, filter: IntegrationsFilter, created: CreatedHook | null = null) => {
    const since = new Date(now().getTime() - WINDOW_MS);
    const fits = (r: { kind: IntegrationKind; apiKeyId: number }) =>
      (filter.kind === null || KIND_OF_FILTER[filter.kind].includes(r.kind)) && (filter.keyId === null || r.apiKeyId === filter.keyId);
    const rows = deps.integrations.list().filter(fits);
    const broken = deps.integrations.broken().filter(fits);
    return render.page(request, {
      title: 'Integracje', active: 'integracje',
      body: integrationsPage(rows.map((r) => viewOf(r, since)), filter, keyOptions(), created, deps.settings.apiUrl(), broken.map(brokenViewOf)),
    });
  };

  const formContext = (kind: IntegrationKind, preset: Preset, row?: IntegrationRow): FormContext => ({
    kind, preset, keys: keyOptions(), secretNames: row ? deps.integrations.secretNames(row.id) : [], ...(row ? { row } : {}),
    apiUrl: deps.settings.apiUrl(),
  });

  const actorOf = (userId: number | null): string => {
    if (userId === null) return '(nieznany)';
    return deps.users.findById(userId)?.login ?? String(userId);
  };

  /** Ustawienie z wiersza; usunięte z listy ustawień wraca jako „Własne”, żeby formularz zawsze się narysował. */
  const presetOf = (row: IntegrationRow): Preset => {
    const preset = presetById(row.preset);
    return preset && preset.kinds.includes(row.kind) ? preset : presetById('custom')!;
  };

  /** Sekrety już zapisane i odniesienia nagłówków - do przeniesienia sekretu bez wpisywania go ponownie. */
  const existingSecrets = (row?: IntegrationRow): ExistingSecrets => {
    if (!row) return { names: [], headerRefs: {} };
    const headerRefs: Record<string, string> = {};
    if (row.kind === 'webhook_out') {
      for (const h of (row.config as OutboundConfig).headers) if (h.valueRef !== undefined) headerRefs[h.name] = h.valueRef;
    }
    return { names: deps.integrations.secretNames(row.id), headerRefs };
  };

  /**
   * Adres wychodzącej sprawdzany przy zapisie jak adres webhooka klucza: cel w sieci wewnętrznej bez
   * zgody w środowisku i nazwa bez adresu wracają jako błąd formularza, nie psują się po cichu przy dostawie.
   */
  const targetError = async (config: IntegrationRow['config'], kind: IntegrationKind): Promise<string | null> => {
    if (kind !== 'webhook_out') return null;
    const target = await webhookTarget((config as OutboundConfig).url, deps.resolve ?? systemResolver);
    if (target.kind === 'private' && !deps.allowPrivateWebhooks) return `${PRIVATE_TARGET_MESSAGE} (${target.address}).`;
    if (target.kind === 'unresolved') return `Nazwa serwera z adresu nie rozwiązuje się na adres IP: ${target.reason}.`;
    return null;
  };

  /** Klucz, usługa i nadpis z formularza: klucz czynny, usługa i nadpis z jego listy albo puste (domyślne klucza). */
  const keyCheck = (v: Pick<IntegrationFormValues, 'apiKeyId' | 'serviceId' | 'orig'>, fixedKeyId?: number): { ok: true; keyId: number; accountId: number } | { ok: false; error: string } => {
    // Sam numer: „12abc” nie jest kluczem 12.
    const keyId = fixedKeyId ?? (/^\d{1,10}$/.test(v.apiKeyId) ? Number(v.apiKeyId) : Number.NaN);
    const key = Number.isNaN(keyId) ? undefined : deps.apiKeys.get(keyId);
    // Odwołany i wygasły klucz nie wyśle SMS-a, więc integracja na nim nie zadziała.
    if (!key || !keyUsable(key, now()).ok) return { ok: false, error: 'Wskaż czynny klucz API.' };
    if (v.serviceId !== '' && !key.allowedServiceIds.includes(v.serviceId)) {
      return { ok: false, error: `Klucz ${key.name} nie obejmuje ID usługi ${v.serviceId}.` };
    }
    if (v.orig !== '' && !key.allowedOrigs.includes(v.orig)) return { ok: false, error: `Klucz ${key.name} nie obejmuje nadpisu ${v.orig}.` };
    return { ok: true, keyId: key.id, accountId: key.accountId };
  };

  const countryCodeOf = (accountId: number): string => deps.accounts.get(accountId)?.defaultCountryCode ?? '48';
  /** Skracanie linków według ustawień klucza integracji, do podglądu „Sprawdź”. */
  const shortenWith = (apiKeyId: number): Shorten => (text) => prepareLinks(deps, apiKeyId, text, {}, {});

  /** Wynik każdego wariantu „co w SMS-ie” na próbce ustawienia - tryb prosty pokazuje wynik, nie szablon. */
  const textPreviews = (preset: Preset): Record<string, string> => {
    const out: Record<string, string> = {};
    for (const t of preset.simple?.inbound?.text ?? []) {
      const config: InboundConfig = { ...defaultInboundConfig(), ...preset.inbound, condition: { mode: 'builder', rules: [] }, text: t.text };
      const p = previewInbound(deps.engine, config, preset.sample ?? {}, '48', now(), preset.enrichSample);
      out[t.id] = p.error === null ? p.text ?? '' : `(błąd szablonu: ${p.error})`;
    }
    return out;
  };

  type Mode = { mode: 'prosty' } | { mode: 'zaawansowany'; note?: string };
  /**
   * Tryb formularza: prosty, gdy ustawienie go ma i konfiguracja mieści się w jego listach; ?tryb= przełącza.
   * Prośba o prosty przy konfiguracji spoza list daje zaawansowany z wyjaśnieniem, nie cichą podmianę.
   */
  const modeOf = (tryb: string | undefined, preset: Preset, kind: IntegrationKind, values: IntegrationFormValues | null): Mode => {
    if (!hasSimple(preset, kind)) return { mode: 'zaawansowany' };
    if (tryb === 'zaawansowany') return { mode: 'zaawansowany' };
    if (values === null || detectSimple(preset, kind, values) !== null) return { mode: 'prosty' };
    return { mode: 'zaawansowany', note: 'Ta integracja ma ustawienia spoza list trybu prostego (np. własny szablon albo warunek), dlatego otwiera się w trybie zaawansowanym' };
  };

  const simplePage = (request: FastifyRequest, ctx: FormContext, sv: SimpleValues, opts: { error?: string; created?: CreatedHook } = {}) =>
    render.page(request, {
      title: ctx.row ? ctx.row.name : 'Nowa integracja', active: 'integracje',
      body: simpleFormPage(ctx, sv, { ...opts, textPreviews: textPreviews(ctx.preset) }),
    });

  const advancedPage = (request: FastifyRequest, ctx: FormContext, v: IntegrationFormValues, opts: { error?: string; preview?: FormPreview; created?: CreatedHook; note?: string } = {}) =>
    render.page(request, {
      title: ctx.row ? ctx.row.name : 'Nowa integracja', active: 'integracje',
      body: integrationFormPage(ctx, v, { ...opts, ...(hasSimple(ctx.preset, ctx.kind) ? { modeSwitch: modeSwitch(ctx, 'zaawansowany') } : {}) }),
    });

  /** Podgląd „Sprawdź szablon” z próbki; błąd JSON-a próbki to błąd formularza, nie podglądu. */
  const preview = (kind: IntegrationKind, config: IntegrationRow['config'], v: IntegrationFormValues, secretNames: string[], countryCode: string, shorten: Shorten, enrichSample?: unknown):
    { ok: true; preview: FormPreview } | { ok: false; error: string } => {
    let sample: unknown;
    try {
      sample = JSON.parse(v.sample === '' ? '{}' : v.sample);
    } catch (e) {
      return { ok: false, error: `Próbka nie jest poprawnym JSON-em: ${e instanceof Error ? e.message : String(e)}` };
    }
    const at = now();
    if (kind === 'webhook_in') {
      const inbound = config as InboundConfig;
      const p = previewInbound(deps.engine, inbound, sample, countryCode, at, enrichSample, shorten);
      return {
        ok: true,
        preview: {
          matches: p.matches, recipients: p.recipients, text: p.text, parts: p.parts, error: p.error, threadRecipient: p.threadRecipient,
          ...(inbound.enrich === undefined ? {} : { enriched: enrichSample === undefined ? 'bez-probki' as const : 'z-probka' as const }),
        },
      };
    }
    const out = config as OutboundConfig;
    const event = typeof sample === 'object' && sample !== null ? sample as Record<string, unknown> : {};
    const rendered = previewOutbound(deps.engine, out, secretNames, event, at);
    let ok = false;
    try {
      ok = matches(out.condition, buildOutboundContext(out.events[0] ?? 'message.received', event, { name: 'podgląd' }, at), deps.engine);
    } catch (e) {
      return { ok: true, preview: { matches: false, error: e instanceof Error ? e.message : String(e) } };
    }
    return { ok: true, preview: { matches: ok, headers: rendered.headers, body: rendered.body, error: rendered.error } };
  };

  /** Wspólna droga POST tworzenia i edycji: walidacja, ewentualny podgląd, potem zapis przez `save`. */
  const handleForm = async (
    request: FastifyRequest, reply: FastifyReply, kind: IntegrationKind, preset: Preset, row: IntegrationRow | undefined,
    save: (saved: SavedForm) => Promise<string> | string,
  ) => {
    reply.type('text/html; charset=utf-8');
    const body = (request.body ?? {}) as Body;
    const ctx = formContext(kind, preset, row);
    // Tryb prosty: wybory z list na pełne wartości formularza, dalej ta sama walidacja i zapis.
    const simple = String(body.tryb ?? '') === 'prosty' && hasSimple(preset, kind) ? simpleValuesFromBody(body, preset) : null;
    let v: IntegrationFormValues;
    if (simple !== null) {
      const base = row ? valuesOf(row, null) : valuesFromPreset(kind, preset);
      const mapped = simpleToValues(kind, preset, simple, base);
      if (!mapped.ok) {
        reply.code(400);
        return simplePage(request, ctx, simple, { error: mapped.error });
      }
      v = mapped.values;
    } else {
      v = formValues(body);
    }
    const title = row ? row.name : 'Nowa integracja';
    const fail = (error: string, code = 400) => {
      reply.code(code);
      return simple !== null ? simplePage(request, ctx, simple, { error }) : advancedPage(request, ctx, v, { error });
    };

    const key = keyCheck(v, row?.apiKeyId);
    if (!key.ok) return fail(key.error);
    const existing = existingSecrets(row);
    const built = formToConfig(kind, v, deps.engine, existing);
    if (!built.ok) return fail(built.error);
    const target = await targetError(built.config, kind);
    if (target !== null) return fail(target);

    if (String(body.action ?? '') === 'sprawdz') {
      const secretNames = [...new Set([...existing.names, ...Object.keys(built.secrets), ...Object.keys(built.carried)])];
      const result = preview(kind, built.config, v, secretNames, countryCodeOf(key.accountId), shortenWith(key.keyId), ctx.preset.enrichSample);
      if (!result.ok) return fail(result.error);
      void title;
      return advancedPage(request, ctx, v, { preview: result.preview });
    }

    // Sekrety przenoszone: wartości z bazy pod nowymi odniesieniami; stare, nieużyte, znikają.
    const old = row ? deps.integrations.secrets(row.id) : {};
    const secrets: Record<string, string> = { ...built.secrets };
    for (const [ref, oldRef] of Object.entries(built.carried)) if (old[oldRef] !== undefined) secrets[ref] = old[oldRef];
    const secretsChanged = Object.keys(built.secrets).length > 0 || existing.names.some((n) => !Object.values(built.carried).includes(n));
    try {
      return await save({ config: built.config, secrets, secretsChanged, keyId: key.keyId, accountId: key.accountId, v });
    } catch (e) {
      // Nazwa jest unikalna w obrębie klucza - to jedyny błąd bazy, który jest błędem użytkownika.
      if ((e as { code?: string }).code === 'SQLITE_CONSTRAINT_UNIQUE') return fail(`Integracja o tej nazwie już istnieje przy tym kluczu: ${v.name}.`);
      throw e;
    }
  };

  /** Konta Microsoft 365 do wyboru w formularzu skrzynki. */
  const m365Accounts = () => (deps.m365Accounts?.list() ?? []).map((a) => ({ id: a.id, name: a.name, address: a.address, state: a.state }));

  /**
   * Wartości formularza skrzynki z wiersza albo z ustawienia. Nowa skrzynka Microsoft 365 dostaje pierwsze
   * połączone konto i jego adres skrzynki (spec 6.1).
   */
  const mailValuesOf = (preset: Preset, row?: IntegrationRow): MailFormValues => {
    if (row) {
      return mailConfigToValues(row.config as MailInConfig, { name: row.name, apiKeyId: String(row.apiKeyId), serviceId: row.serviceId ?? '', orig: row.orig ?? '', enabled: row.enabled === 1, preset: row.preset, storePayloads: row.storePayloads === 1 }, m365Accounts());
    }
    const v = mailConfigToValues({ ...defaultMailInConfig(), ...preset.mailIn }, { name: preset.id === 'poczta-wlasny' ? '' : preset.name, apiKeyId: '', serviceId: '', orig: '', enabled: true, preset: preset.id, storePayloads: false });
    if (v.authMode !== 'm365' || v.m365AccountId !== '') return v;
    const first = m365Accounts().find((a) => a.state === 'connected');
    return first ? { ...v, m365AccountId: String(first.id) } : v;
  };

  /** Trzy pola próbki z ładunku wpisu dziennika skrzynki (JSON z `runMailIn`); ładunek spoza tego kształtu daje pustą próbkę. */
  const mailSampleOf = (payload: string): Pick<MailFormValues, 'sampleFrom' | 'sampleSubject' | 'sampleText'> | null => {
    try {
      const p = JSON.parse(payload) as Record<string, unknown>;
      const str = (k: string): string => (typeof p[k] === 'string' ? (p[k] as string) : '');
      // Nazwa nadawcy wraca do próbki w postaci „Nazwa <adres>”, bo od niej zależy ucięcie podpisu.
      const sampleFrom = str('from_name') !== '' ? `${str('from_name')} <${str('from')}>` : str('from');
      return { sampleFrom, sampleSubject: str('subject'), sampleText: str('text_full') };
    } catch {
      return null;
    }
  };

  /** Tryb formularza skrzynki: prosty, chyba że konfiguracja używa pól zaawansowanych albo proszono o zaawansowany. */
  const mailModeOf = (tryb: string | undefined, config: MailInConfig | null): { mode: MailFormOptions['mode']; note?: string } => {
    if (tryb === 'zaawansowany') return { mode: 'zaawansowany' };
    if (config !== null && needsAdvanced(config)) {
      return { mode: 'zaawansowany', note: 'Ta skrzynka ma ustawienia spoza trybu prostego (szablon Liquid, wyrażenie regularne, warunek Liquid, wyłączone sprawdzanie certyfikatu albo nazwa serwera w nagłówku Authentication-Results), dlatego otwiera się w trybie zaawansowanym' };
    }
    return { mode: 'prosty' };
  };

  const mailPage = (request: FastifyRequest, ctx: FormContext, v: MailFormValues, opts: Omit<MailFormOptions, 'hasPassword' | 'smtpConfigured'>) =>
    render.page(request, {
      title: ctx.row ? ctx.row.name : 'Nowa skrzynka', active: 'integracje',
      body: mailFormPage(ctx, v, {
        ...opts, hasPassword: ctx.secretNames.includes(MAIL_IN_PASSWORD_REF), smtpConfigured: deps.notifications.smtp() !== null, m365Accounts: m365Accounts(),
      }),
    });

  interface SavedMailForm { config: MailInConfig; password: string | null; keyId: number; v: MailFormValues }

  // „Sprawdź połączenie” łączy się tak jak poller: po sprawdzeniu sieci i pod przypięty adres.
  const mailboxConnect = guardedConnect(deps.mailboxConnect, deps.resolve ?? systemResolver, deps.allowPrivateMail === true);
  /** Błąd formularza, gdy serwer IMAP leży w sieci wewnętrznej bez zgody albo nazwa nie ma adresu; `null`, gdy wolno się łączyć. */
  const mailHostError = async (host: string): Promise<string | null> => {
    const target = await hostTarget(host, deps.resolve ?? systemResolver);
    if (target.kind === 'private' && !deps.allowPrivateMail) return `${PRIVATE_MAIL_MESSAGE} (${target.address}).`;
    if (target.kind === 'unresolved') return `Nazwa serwera IMAP nie rozwiązuje się na adres IP: ${target.reason}.`;
    return null;
  };

  /** Droga POST skrzynki: walidacja, „Sprawdź połączenie”, „Sprawdź szablon”, zapis przez `save`. */
  const handleMailForm = async (request: FastifyRequest, reply: FastifyReply, preset: Preset, row: IntegrationRow | undefined, save: (saved: SavedMailForm) => string) => {
    reply.type('text/html; charset=utf-8');
    const body = (request.body ?? {}) as Body;
    const ctx = formContext('mail_in', preset, row);
    const v = mailFormValues(body);
    const mode = mailModeOf(String(body.tryb ?? ''), null).mode;
    const hasPassword = ctx.secretNames.includes(MAIL_IN_PASSWORD_REF);
    const fail = (error: string, code = 400) => {
      reply.code(code);
      return mailPage(request, ctx, v, { mode, error });
    };
    const key = keyCheck(v, row?.apiKeyId);
    if (!key.ok) return fail(key.error);
    const built = mailFormToConfig(v, hasPassword, deps.engine, m365Accounts());
    if (!built.ok) return fail(built.error);
    // Zapisane hasło wolno użyć tylko wobec tego samego serwera i loginu: inaczej zmiana serwera w formularzu
    // wysłałaby hasło, którego panel nigdy nie pokazuje, do obcego serwera. Skrzynka Microsoft 365 hasła nie używa,
    // a po powrocie do hasła stare hasło mogło należeć do innego serwera, dlatego wtedy też należy je podać.
    if (row && built.password === null && built.config.imap.auth.mode === 'password') {
      const saved = (row.config as MailInConfig).imap;
      const next = built.config.imap;
      // Wyłączenie sprawdzania certyfikatu też się liczy: bez niego hasło da się podsłuchać w drodze.
      if (saved.auth.mode !== 'password' || saved.host !== next.host || saved.port !== next.port || saved.security !== next.security || saved.user !== next.user || (saved.verifyCert && !next.verifyCert)) {
        return fail('Zmieniono serwer, port, zabezpieczenie, sprawdzanie certyfikatu albo login: podaj hasło ponownie.');
      }
    }
    const warnings = mailWarnings(built.config);
    const action = String(body.action ?? '');
    if (action !== 'sprawdz') {
      const hostError = await mailHostError(built.config.imap.host);
      if (hostError !== null) return fail(hostError);
    }

    if (action === 'polaczenie') {
      const imapMode = built.config.imap.auth;
      let auth: MailboxAuth;
      if (imapMode.mode === 'm365') {
        // Token pobierany tak jak w pollerze; konto wymagające logowania kończy sprawdzenie bez łączenia się z serwerem.
        const got = await m365MailboxAuth(deps.m365Tokens && deps.m365Accounts ? { tokens: deps.m365Tokens, accounts: deps.m365Accounts } : undefined, imapMode.accountId, now());
        if (!got.ok) return mailPage(request, ctx, v, { mode, connection: { ok: false, kind: got.kind, error: got.error, folders: [] }, warnings });
        auth = got.auth;
      } else {
        auth = { kind: 'password', password: built.password ?? (row ? deps.integrations.secrets(row.id)[MAIL_IN_PASSWORD_REF] ?? '' : '') };
      }
      const connection: MailConnection = await checkMailbox(mailboxConnect, { ...imapTarget(built.config.imap), auth }, built.config.folder);
      return mailPage(request, ctx, v, { mode, connection, warnings });
    }
    if (action === 'sprawdz') {
      const sample = await sampleMail(v, now());
      if (sample === null) return fail('Podaj próbkę: wklej surową wiadomość albo wypełnij nadawcę, temat i treść.');
      const preview = previewMailIn(deps.engine, built.config, sample, countryCodeOf(key.accountId), now(), shortenWith(key.keyId));
      return mailPage(request, ctx, v, { mode, preview, warnings });
    }
    try {
      return save({ config: built.config, password: built.password, keyId: key.keyId, v });
    } catch (e) {
      if ((e as { code?: string }).code === 'SQLITE_CONSTRAINT_UNIQUE') return fail(`Integracja o tej nazwie już istnieje przy tym kluczu: ${v.name}.`);
      throw e;
    }
  };

  /** Stan skrzynki po zapisie: wiersz stanu, zaległe na jedno uruchomienie, nowy próg po zmianie folderu, serwera albo adresu. */
  const afterMailSave = (id: number, v: MailFormValues, before: MailInConfig | null, after: MailInConfig, reenabled = false) => {
    const at = now();
    deps.mailIn?.ensureState(id, at);
    deps.mailIn?.setBacklog(id, v.backlog ? 1 : 0);
    // Włączenie wyłączonej skrzynki działa jak nowe włączenie (spec 5.4): maile z okresu wyłączenia zostają nietknięte.
    // Inny folder, serwer albo adres skrzynki wskazuje inną skrzynkę. Zmiana samego konta Microsoft 365 albo sposobu
    // logowania przy tym samym adresie nie zmienia skrzynki, dlatego maile z przerwy nie przepadają bez wpisu.
    const moved = reenabled || (before !== null && (before.folder !== after.folder || before.imap.host !== after.imap.host
      || before.imap.user !== after.imap.user));
    if (moved) {
      deps.mailIn?.setFloor(id, 0, 0);
      deps.mailIn?.pollNow(id, at);
    } else if (before !== null && before.intervalSec !== after.intervalSec) {
      // Nowa częstotliwość działa od razu, a nie dopiero po terminie wyliczonym ze starej.
      deps.mailIn?.pollNow(id, at);
    }
  };

  /** Wartości formularza grupy z wiersza albo z ustawienia. */
  const groupValuesOf = (preset: Preset, row?: IntegrationRow): GroupFormValues => (row
    ? groupConfigToValues(row.config as SmsGroupConfig, { name: row.name, apiKeyId: String(row.apiKeyId), serviceId: row.serviceId ?? '', orig: row.orig ?? '', enabled: row.enabled === 1, preset: row.preset, storePayloads: row.storePayloads === 1 })
    : groupConfigToValues({ ...defaultSmsGroupConfig(), ...preset.smsGroup }, { name: '', apiKeyId: '', serviceId: '', orig: '', enabled: true, preset: preset.id, storePayloads: false }));

  /** Próbka z ładunku wpisu dziennika grupy (zdarzenie message.received): numer nadawcy i treść. */
  const groupSampleOf = (payload: string): Pick<GroupFormValues, 'sampleFrom' | 'sampleText'> | null => {
    try {
      const p = JSON.parse(payload) as Record<string, unknown>;
      const str = (k: string): string => (typeof p[k] === 'string' ? (p[k] as string) : '');
      return { sampleFrom: str('from'), sampleText: str('text') };
    } catch {
      return null;
    }
  };

  /** Tryb formularza grupy: prosty, chyba że konfiguracja używa pól zaawansowanych albo proszono o zaawansowany. */
  const groupModeOf = (tryb: string | undefined, config: SmsGroupConfig | null): { mode: GroupFormOptions['mode']; note?: string } => {
    if (tryb === 'zaawansowany') return { mode: 'zaawansowany' };
    if (config !== null && groupNeedsAdvanced(config)) {
      return { mode: 'zaawansowany', note: 'Ta grupa ma ustawienia spoza trybu prostego (warunek albo szablon Liquid), dlatego otwiera się w trybie zaawansowanym' };
    }
    return { mode: 'prosty' };
  };

  const groupPage = (request: FastifyRequest, ctx: FormContext, v: GroupFormValues, opts: GroupFormOptions) =>
    render.page(request, { title: ctx.row ? ctx.row.name : 'Nowa grupa', active: 'integracje', body: groupFormPage(ctx, v, opts) });

  interface SavedGroupForm { config: SmsGroupConfig; keyId: number; accountId: number; v: GroupFormValues }

  /** Droga POST grupy: walidacja, „Sprawdź”, zapis przez `save`. */
  const handleGroupForm = async (request: FastifyRequest, reply: FastifyReply, preset: Preset, row: IntegrationRow | undefined, save: (saved: SavedGroupForm) => string) => {
    reply.type('text/html; charset=utf-8');
    const body = (request.body ?? {}) as Body;
    const ctx = formContext('sms_group', preset, row);
    const v = groupFormValues(body);
    const mode = groupModeOf(String(body.tryb ?? ''), null).mode;
    const fail = (error: string, code = 400) => {
      reply.code(code);
      return groupPage(request, ctx, v, { mode, error });
    };
    const key = keyCheck(v, row?.apiKeyId);
    if (!key.ok) return fail(key.error);
    const countryCode = countryCodeOf(key.accountId);
    const built = groupFormToConfig(v, countryCode, deps.engine);
    if (!built.ok) return fail(built.error);
    if (String(body.action ?? '') === 'sprawdz') {
      const preview = previewSmsGroup(deps.engine, built.config, groupSampleEvent(v, built.config, now(), countryCode), now(), shortenWith(key.keyId));
      return groupPage(request, ctx, v, { mode, preview });
    }
    try {
      // Unikalność prefiksu sprawdza wyłącznie zapis, w jednej transakcji z zapisem; „Sprawdź” pokazuje próbkę także z zajętym prefiksem.
      // Edytowana grupa nie koliduje sama ze sobą, a duplikat koliduje z grupą, która zachowała prefiks.
      const outcome = deps.integrations.transaction(() => {
        const taken = deps.integrations.prefixTaken(built.config.prefix, row?.id ?? null, now());
        return taken === null ? { page: save({ config: built.config, keyId: key.keyId, accountId: key.accountId, v }) } : { taken };
      });
      if ('taken' in outcome) return fail(`Prefiks „${built.config.prefix}” jest już używany przez grupę ${outcome.taken.name}. Prefiks musi być unikalny w bramce.`);
      return outcome.page;
    } catch (e) {
      if ((e as { code?: string }).code === 'SQLITE_CONSTRAINT_UNIQUE') return fail(`Integracja o tej nazwie już istnieje przy tym kluczu: ${v.name}.`);
      throw e;
    }
  };

  /** Wartości formularza Power Automate z wiersza albo z wartości domyślnych. */
  const paValuesOf = (preset: Preset, row?: IntegrationRow): PaFormValues => (row
    ? paConfigToValues(row.config as PowerAutomateConfig, { name: row.name, apiKeyId: String(row.apiKeyId), serviceId: row.serviceId ?? '', orig: row.orig ?? '', enabled: row.enabled === 1, preset: row.preset, storePayloads: row.storePayloads === 1 })
    : paConfigToValues(defaultPowerAutomateConfig(), { name: '', apiKeyId: '', serviceId: '', orig: '', enabled: true, preset: preset.id, storePayloads: false }));

  /** Tryb prosty, chyba że proszono o zaawansowany. Pola trybu zaawansowanego jadą w prostym jako ukryte, więc nic nie ginie. */
  const paModeOf = (tryb: string | undefined): PaFormOptions['mode'] => (tryb === 'zaawansowany' ? 'zaawansowany' : 'prosty');

  const paPage = (request: FastifyRequest, ctx: FormContext, v: PaFormValues, opts: Omit<PaFormOptions, 'apiUrl'>) =>
    render.page(request, { title: ctx.row ? ctx.row.name : 'Nowa integracja', active: 'integracje', body: paFormPage(ctx, v, { ...opts, apiUrl: deps.settings.apiUrl() }) });

  interface SavedPaForm { config: PowerAutomateConfig; keyId: number; v: PaFormValues }

  /** Droga POST integracji z Power Automate: walidacja i zapis przez `save`. */
  const handlePaForm = async (request: FastifyRequest, reply: FastifyReply, preset: Preset, row: IntegrationRow | undefined, save: (saved: SavedPaForm) => string) => {
    reply.type('text/html; charset=utf-8');
    const body = (request.body ?? {}) as Body;
    const ctx = formContext('power_automate', preset, row);
    const v = paFormValues(body);
    const mode = paModeOf(String(body.tryb ?? ''));
    const fail = (error: string) => {
      reply.code(400);
      return paPage(request, ctx, v, { mode, error });
    };
    const key = keyCheck(v, row?.apiKeyId);
    if (!key.ok) return fail(key.error);
    const built = paFormToConfig(v, countryCodeOf(key.accountId));
    if (!built.ok) return fail(built.error);
    try {
      return save({ config: built.config, keyId: key.keyId, v });
    } catch (e) {
      if ((e as { code?: string }).code === 'SQLITE_CONSTRAINT_UNIQUE') return fail(`Integracja o tej nazwie już istnieje przy tym kluczu: ${v.name}.`);
      throw e;
    }
  };

  /** Wartości formularza agenta z wiersza albo z wartości domyślnych. */
  const agentValuesOf = (preset: Preset, row?: IntegrationRow): AgentFormValues => (row
    ? agentConfigToValues(row.config as AgentConfig, { name: row.name, apiKeyId: String(row.apiKeyId), serviceId: row.serviceId ?? '', orig: row.orig ?? '', enabled: row.enabled === 1, preset: row.preset, storePayloads: row.storePayloads === 1 })
    : agentConfigToValues(defaultAgentConfig(), { name: '', apiKeyId: '', serviceId: '', orig: '', enabled: true, preset: preset.id, storePayloads: false }));

  const agentPage = (request: FastifyRequest, ctx: FormContext, v: AgentFormValues, opts: Omit<AgentFormOptions, 'apiUrl'>) =>
    render.page(request, { title: ctx.row ? ctx.row.name : 'Nowa integracja', active: 'integracje', body: agentFormPage(ctx, v, { ...opts, apiUrl: deps.settings.apiUrl() }) });

  interface SavedAgentForm { config: AgentConfig; keyId: number; v: AgentFormValues; addedReadInbound: boolean; warning: boolean }

  /** Droga POST integracji agenta: walidacja i zapis przez `save`. Tryb jak w Power Automate. */
  const handleAgentForm = async (request: FastifyRequest, reply: FastifyReply, preset: Preset, row: IntegrationRow | undefined, save: (saved: SavedAgentForm) => string) => {
    reply.type('text/html; charset=utf-8');
    const body = (request.body ?? {}) as Body;
    const ctx = formContext('agent', preset, row);
    const v = agentFormValues(body);
    const mode = paModeOf(String(body.tryb ?? ''));
    const fail = (error: string) => {
      reply.code(400);
      return agentPage(request, ctx, v, { mode, error });
    };
    const key = keyCheck(v, row?.apiKeyId);
    if (!key.ok) return fail(key.error);
    const built = agentFormToConfig(v);
    if (!built.ok) return fail(built.error);
    try {
      return save({ config: built.config, keyId: key.keyId, v, addedReadInbound: built.addedReadInbound, warning: built.warning });
    } catch (e) {
      if ((e as { code?: string }).code === 'SQLITE_CONSTRAINT_UNIQUE') return fail(`Integracja o tej nazwie już istnieje przy tym kluczu: ${v.name}.`);
      throw e;
    }
  };

  /** Świadome połączenie wysyłki z odczytem odebranych: wpis przy zapisie, który to połączenie wprowadza. */
  const recordScopeWarning = (request: FastifyRequest, id: number, name: string, config: AgentConfig) => {
    deps.audit.record({
      actor: actorOf(request.adminUserId), action: 'agent.zakresy_ostrzezenie', target: `integracja:${id}`,
      meta: { nazwa: name, zakresy: config.scopes }, ip: request.ip,
    });
  };

  const READ_INBOUND_ADDED = ' Zakres „Odpowiedź nadawcy” wymaga odczytu odebranych, dlatego zapis zaznaczył także „Odczyt odebranych”.';

  /**
   * Powrót z pobrania konektora: wyłącznie strony, na których panel pokazuje pobranie (lista,
   * szczegóły, edycja, nowa integracja), bez znaków spoza ASCII i bez segmentów „..”.
   */
  const backFromDownload = (raw: string | string[] | undefined): string => {
    const back = typeof raw === 'string' ? raw : '';
    return /^\/integracje(?:\/\d{1,10}(?:\/edytuj)?|\/nowa)?(?:\?[A-Za-z0-9_=&-]*)?$/.test(back) ? back : '/integracje';
  };

  /**
   * Plik konektora z adresem z pola panelu; adres nie jest zapisywany. Tylko metodą POST z formularza
   * panelu: podesłany link z obcym adresem otwarty przez zalogowanego administratora nie może oddać
   * pliku, który kierowałby klucz API wklejony w Power Automate na cudzy serwer.
   */
  app.post<{ Body: { adres?: string | string[]; wroc?: string | string[] } }>('/integracje/power-automate/konektor', async (request, reply) => {
    const raw = request.body?.adres;
    const address = connectorAddress(typeof raw === 'string' ? raw : '');
    if (!address.ok) {
      render.flash(request, 'fail', address.error);
      return reply.redirect(backFromDownload(request.body?.wroc), 302);
    }
    reply.type('application/json; charset=utf-8');
    reply.header('content-disposition', 'attachment; filename="multiinfo-gate-power-automate.json"');
    return JSON.stringify(buildPowerAutomateConnector(address.url), null, 2);
  });

  /** Pola konfiguracji, które zmieniły się między dwiema wersjami - do dziennika audytu, bez wartości. */
  const changedFields = (before: IntegrationRow, after: IntegrationRow): string[] => {
    const out: string[] = [];
    const scalar: Array<keyof IntegrationRow> = ['name', 'serviceId', 'orig', 'enabled', 'storePayloads'];
    for (const k of scalar) if (before[k] !== after[k]) out.push(k);
    const a = before.config as Record<string, unknown>;
    const b = after.config as Record<string, unknown>;
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) if (JSON.stringify(a[k]) !== JSON.stringify(b[k])) out.push(k);
    return out;
  };

  const rowOr404 = (raw: string, reply: FastifyReply): IntegrationRow | null => {
    const row = deps.integrations.get(Number(raw));
    if (!row) {
      reply.callNotFound();
      return null;
    }
    return row;
  };

  /** Także integracja z konfiguracją, która nie przechodzi sprawdzenia: wyłączenie i usunięcie muszą działać i dla niej. */
  const anyOr404 = (raw: string, reply: FastifyReply): IntegrationRow | BrokenIntegration | null => {
    const id = Number(raw);
    const row = deps.integrations.get(id) ?? deps.integrations.getBroken(id);
    if (!row) {
      reply.callNotFound();
      return null;
    }
    return row;
  };

  app.get<{ Querystring: { rodzaj?: string; klucz?: string } }>('/integracje', async (request, reply) => {
    reply.type('text/html; charset=utf-8');
    const r = request.query.rodzaj;
    const kind = r === 'in' || r === 'out' || r === 'mail' || r === 'grupa' ? r : null;
    const keyId = Number.parseInt(request.query.klucz ?? '', 10) || null;
    return listBody(request, { kind, keyId });
  });

  app.get<{ Querystring: { rodzaj?: string; ustawienie?: string; tryb?: string } }>('/integracje/nowa', async (request, reply) => {
    const { rodzaj, ustawienie, tryb } = request.query;
    // Typ odpowiedzi dopiero po sprawdzeniu - domyślna odpowiedź 404 jest JSON-em, nie stroną.
    if (rodzaj === undefined) {
      reply.type('text/html; charset=utf-8');
      return render.page(request, { title: 'Nowa integracja', active: 'integracje', body: chooseKindPage() });
    }
    if (!isKind(rodzaj)) return reply.callNotFound();
    // Grupa ma jedno ustawienie: krok wyboru jest zbędny, kafelek prowadzi od razu do formularza.
    if (rodzaj === 'sms_group' && ustawienie === undefined) return reply.redirect('/integracje/nowa?rodzaj=sms_group&ustawienie=sms-grupa', 302);
    if (rodzaj === 'power_automate' && ustawienie === undefined) return reply.redirect('/integracje/nowa?rodzaj=power_automate&ustawienie=power-automate', 302);
    if (rodzaj === 'agent' && ustawienie === undefined) return reply.redirect('/integracje/nowa?rodzaj=agent&ustawienie=agent-ai', 302);
    if (ustawienie === undefined) {
      reply.type('text/html; charset=utf-8');
      return render.page(request, { title: 'Nowa integracja', active: 'integracje', body: choosePresetPage(rodzaj, catalogFor(rodzaj)) });
    }
    const preset = presetById(ustawienie);
    if (!preset || !preset.kinds.includes(rodzaj)) return reply.callNotFound();
    reply.type('text/html; charset=utf-8');
    if (rodzaj === 'mail_in') return mailPage(request, formContext('mail_in', preset), mailValuesOf(preset), { mode: mailModeOf(tryb, null).mode });
    if (rodzaj === 'sms_group') return groupPage(request, formContext('sms_group', preset), groupValuesOf(preset), { mode: groupModeOf(tryb, null).mode });
    if (rodzaj === 'power_automate') return paPage(request, formContext('power_automate', preset), paValuesOf(preset), { mode: paModeOf(tryb) });
    if (rodzaj === 'agent') return agentPage(request, formContext('agent', preset), agentValuesOf(preset), { mode: paModeOf(tryb) });
    const ctx = formContext(rodzaj, preset);
    const values = valuesFromPreset(rodzaj, preset);
    const mode = modeOf(tryb, preset, rodzaj, null);
    return mode.mode === 'prosty' ? simplePage(request, ctx, simpleDefaults(preset, values, true)) : advancedPage(request, ctx, values);
  });

  app.post<{ Body: Body }>('/integracje', async (request, reply) => {
    const body = request.body ?? {};
    const kind = String(body.kind ?? '');
    const preset = presetById(String(body.preset ?? ''));
    if (!isKind(kind) || !preset || !preset.kinds.includes(kind)) return reply.callNotFound();

    if (kind === 'mail_in') {
      return handleMailForm(request, reply, preset, undefined, ({ config, password, keyId, v }) => {
        const id = deps.integrations.insert({
          name: v.name, kind, apiKeyId: keyId, serviceId: v.serviceId || null, orig: v.orig || null, preset: preset.id,
          enabled: v.enabled ? 1 : 0, config, secrets: password === null ? {} : { [MAIL_IN_PASSWORD_REF]: password }, storePayloads: v.storePayloads ? 1 : 0, createdAt: now(),
        });
        afterMailSave(id, v, null, config);
        deps.audit.record({
          actor: actorOf(request.adminUserId), action: 'integracja.utworzenie', target: `integracja:${id}`,
          meta: { nazwa: v.name, rodzaj: kind, ustawienie: preset.id, klucz: keyId, wlaczona: v.enabled, sekrety: password === null ? [] : [MAIL_IN_PASSWORD_REF] },
          ip: request.ip,
        });
        render.flash(request, 'ok', `Skrzynka ${v.name} utworzona. Pierwsze sprawdzenie nastąpi w ciągu chwili.`);
        reply.redirect('/integracje', 302);
        return '';
      });
    }

    if (kind === 'sms_group') {
      return handleGroupForm(request, reply, preset, undefined, ({ config, keyId, accountId, v }) => {
        const id = deps.integrations.insert({
          name: v.name, kind, apiKeyId: keyId, serviceId: v.serviceId || null, orig: v.orig || null, preset: preset.id,
          enabled: v.enabled ? 1 : 0, config, secrets: {}, storePayloads: v.storePayloads ? 1 : 0, createdAt: now(),
        });
        // Grupa nasłuchuje odebranych - odbiornik uzgadnia pętle od razu, jak przy wychodzącej.
        deps.receiver?.refresh({ retryAccount: accountId });
        deps.audit.record({
          actor: actorOf(request.adminUserId), action: 'integracja.utworzenie', target: `integracja:${id}`,
          meta: { nazwa: v.name, rodzaj: kind, ustawienie: preset.id, klucz: keyId, wlaczona: v.enabled, sekrety: [], tryb: GROUP_MODE_LABELS[config.mode] },
          ip: request.ip,
        });
        render.flash(request, 'ok', `Grupa ${v.name} utworzona.`);
        reply.redirect(`/integracje/${id}`, 302);
        return '';
      });
    }

    if (kind === 'power_automate') {
      return handlePaForm(request, reply, preset, undefined, ({ config, keyId, v }) => {
        const id = deps.integrations.insert({
          name: v.name, kind, apiKeyId: keyId, serviceId: v.serviceId || null, orig: v.orig || null, preset: preset.id,
          enabled: v.enabled ? 1 : 0, config, secrets: {}, storePayloads: v.storePayloads ? 1 : 0, createdAt: now(),
        });
        deps.audit.record({
          actor: actorOf(request.adminUserId), action: 'integracja.utworzenie', target: `integracja:${id}`,
          meta: { nazwa: v.name, rodzaj: kind, ustawienie: preset.id, klucz: keyId, wlaczona: v.enabled, sekrety: [] },
          ip: request.ip,
        });
        render.flash(request, 'ok', `Integracja ${v.name} utworzona.`);
        reply.redirect(`/integracje/${id}`, 302);
        return '';
      });
    }

    if (kind === 'agent') {
      return handleAgentForm(request, reply, preset, undefined, ({ config, keyId, v, addedReadInbound, warning }) => {
        const id = deps.integrations.insert({
          name: v.name, kind, apiKeyId: keyId, serviceId: v.serviceId || null, orig: v.orig || null, preset: preset.id,
          enabled: v.enabled ? 1 : 0, config, secrets: {}, storePayloads: v.storePayloads ? 1 : 0, createdAt: now(),
        });
        deps.audit.record({
          actor: actorOf(request.adminUserId), action: 'integracja.utworzenie', target: `integracja:${id}`,
          meta: { nazwa: v.name, rodzaj: kind, ustawienie: preset.id, klucz: keyId, wlaczona: v.enabled, sekrety: [] },
          ip: request.ip,
        });
        if (warning) recordScopeWarning(request, id, v.name, config);
        render.flash(request, 'ok', `Integracja ${v.name} utworzona.${addedReadInbound ? READ_INBOUND_ADDED : ''}`);
        reply.redirect(`/integracje/${id}`, 302);
        return '';
      });
    }

    return handleForm(request, reply, kind, preset, undefined, ({ config, secrets, keyId, accountId, v }) => {
      const id = deps.integrations.insert({
        name: v.name, kind, apiKeyId: keyId, serviceId: v.serviceId || null, orig: v.orig || null, preset: preset.id,
        enabled: v.enabled ? 1 : 0, config, secrets, storePayloads: v.storePayloads ? 1 : 0, createdAt: now(),
      });
      // Wychodząca na message.received zapala odbiór usługi - odbiornik uzgadnia pętle od razu.
      deps.receiver?.refresh({ retryAccount: accountId });
      deps.audit.record({
        actor: actorOf(request.adminUserId), action: 'integracja.utworzenie', target: `integracja:${id}`,
        meta: { nazwa: v.name, rodzaj: kind, ustawienie: preset.id, klucz: keyId, wlaczona: v.enabled, sekrety: Object.keys(secrets) },
        ip: request.ip,
      });
      const row = deps.integrations.get(id)!;
      if (row.hookId !== null) {
        // Adres wejściowy pokazany raz, stroną - nie w adresie przekierowania - razem z instrukcją dla aplikacji.
        return listBody(request, { kind: null, keyId: null }, {
          name: row.name, hookId: row.hookId, guide: preset.guide, presetName: preset.name,
          ...(preset.simple?.inbound ? { appField: preset.simple.inbound.addressField } : {}),
        });
      }
      render.flash(request, 'ok', `Integracja ${v.name} utworzona.`);
      reply.redirect('/integracje', 302);
      return '';
    });
  });

  app.get<{ Params: { id: string } }>('/integracje/:id', async (request, reply) => {
    const broken = deps.integrations.getBroken(Number(request.params.id));
    if (broken) {
      reply.type('text/html; charset=utf-8');
      return render.page(request, {
        title: broken.name, active: 'integracje',
        body: brokenIntegrationPage(brokenViewOf(broken), deps.packages.pendingOfIntegration(broken.id).length,
          deps.integrationEvents.list(broken.id, BROKEN_LOG_LIMIT)),
      });
    }
    const row = rowOr404(request.params.id, reply);
    if (!row) return;
    reply.type('text/html; charset=utf-8');
    const since = new Date(now().getTime() - WINDOW_MS);
    const events = deps.integrationEvents.list(row.id, row.config.eventLogLimit).map((e) => ({
      row: e,
      // „Ponów” tylko przy dostawie, która wciąż jest nieudana - ponowiona już czeka w kolejce.
      retryable: e.deliveryId !== null && deps.deliveries.get(e.deliveryId)?.status === 'failed',
    }));
    return render.page(request, {
      title: row.name, active: 'integracje',
      body: integrationDetailPage({
        view: viewOf(row, since), events, apiUrl: deps.settings.apiUrl(),
        simple: simpleLabels(presetOf(row), row.kind, valuesOf(row, null)),
        ...(row.kind === 'agent' ? { connections: connectionItems(deps, row, now()) } : {}),
        pendingPackages: deps.packages.pendingOfIntegration(row.id).length,
      }),
    });
  });

  app.get<{ Params: { id: string }; Querystring: { probka?: string; tryb?: string } }>('/integracje/:id/edytuj', async (request, reply) => {
    const row = rowOr404(request.params.id, reply);
    if (!row) return;
    reply.type('text/html; charset=utf-8');
    const preset = presetOf(row);
    if (row.kind === 'mail_in') {
      const config = row.config as MailInConfig;
      // Próbka z dziennika: ładunek wpisu (nadawca, temat, treść) wchodzi w trzy pola próbki, tryb zaawansowany.
      const fromEvent = request.query.probka === undefined ? undefined : deps.integrationEvents.get(Number(request.query.probka));
      const sample = fromEvent && fromEvent.integrationId === row.id && fromEvent.payload !== null ? mailSampleOf(fromEvent.payload) : null;
      const mode = mailModeOf(sample === null ? request.query.tryb : 'zaawansowany', config);
      return mailPage(request, formContext('mail_in', preset, row), { ...mailValuesOf(preset, row), ...sample }, { ...mode, warnings: mailWarnings(config) });
    }
    if (row.kind === 'sms_group') {
      const config = row.config as SmsGroupConfig;
      const fromEvent = request.query.probka === undefined ? undefined : deps.integrationEvents.get(Number(request.query.probka));
      const sample = fromEvent && fromEvent.integrationId === row.id && fromEvent.payload !== null ? groupSampleOf(fromEvent.payload) : null;
      const mode = groupModeOf(sample === null ? request.query.tryb : 'zaawansowany', config);
      return groupPage(request, formContext('sms_group', preset, row), { ...groupValuesOf(preset, row), ...sample }, mode);
    }
    if (row.kind === 'power_automate') {
      return paPage(request, formContext('power_automate', preset, row), paValuesOf(preset, row), { mode: paModeOf(request.query.tryb) });
    }
    if (row.kind === 'agent') {
      return agentPage(request, formContext('agent', preset, row), agentValuesOf(preset, row), { mode: paModeOf(request.query.tryb) });
    }
    const values = valuesOf(row, null);
    const mode = modeOf(request.query.probka === undefined ? request.query.tryb : 'zaawansowany', preset, row.kind, values);
    if (mode.mode === 'prosty') return simplePage(request, formContext(row.kind, preset, row), simpleDefaults(preset, values));
    // Próbka: wskazany wpis dziennika, a bez niego ostatni przechowany ładunek.
    const fromEvent = request.query.probka === undefined ? undefined : deps.integrationEvents.get(Number(request.query.probka));
    const sample = fromEvent && fromEvent.integrationId === row.id && fromEvent.payload !== null
      ? fromEvent.payload : deps.integrationEvents.latestPayload(row.id);
    return advancedPage(request, formContext(row.kind, preset, row), valuesOf(row, prettySample(sample)), mode.note ? { note: mode.note } : {});
  });

  app.post<{ Params: { id: string }; Body: Body }>('/integracje/:id/edytuj', async (request, reply) => {
    const row = rowOr404(request.params.id, reply);
    if (!row) return;
    if (row.kind === 'mail_in') {
      return handleMailForm(request, reply, presetOf(row), row, ({ config, password, v }) => {
        deps.integrations.update(row.id, {
          name: v.name, serviceId: v.serviceId || null, orig: v.orig || null, preset: row.preset, enabled: v.enabled ? 1 : 0,
          config, storePayloads: v.storePayloads ? 1 : 0, ...(password !== null ? { secrets: { [MAIL_IN_PASSWORD_REF]: password } } : {}),
        }, now());
        afterMailSave(row.id, v, row.config as MailInConfig, config, row.enabled === 0 && v.enabled);
        const after = deps.integrations.get(row.id)!;
        const fields = changedFields(row, after);
        if (password !== null) fields.push('secrets');
        deps.audit.record({
          actor: actorOf(request.adminUserId), action: 'integracja.edycja', target: `integracja:${row.id}`,
          meta: { nazwa: v.name, pola: [...new Set(fields)] }, ip: request.ip,
        });
        render.flash(request, 'ok', `Skrzynka ${v.name} zapisana.`);
        reply.redirect(`/integracje/${row.id}`, 302);
        return '';
      });
    }
    if (row.kind === 'sms_group') {
      return handleGroupForm(request, reply, presetOf(row), row, ({ config, accountId, v }) => {
        deps.integrations.update(row.id, {
          name: v.name, serviceId: v.serviceId || null, orig: v.orig || null, preset: row.preset, enabled: v.enabled ? 1 : 0,
          config, storePayloads: v.storePayloads ? 1 : 0,
        }, now());
        deps.receiver?.refresh({ retryAccount: accountId });
        const after = deps.integrations.get(row.id)!;
        // Zmiana trybu zmienia, kto może pisać do grupy, dlatego wpis podaje oba tryby słowami, a nie tylko nazwę pola.
        const before = (row.config as SmsGroupConfig).mode;
        const modeChange = before === config.mode ? {} : { poprzedni_tryb: GROUP_MODE_LABELS[before], tryb: GROUP_MODE_LABELS[config.mode] };
        deps.audit.record({
          actor: actorOf(request.adminUserId), action: 'integracja.edycja', target: `integracja:${row.id}`,
          meta: { nazwa: v.name, pola: changedFields(row, after), ...modeChange }, ip: request.ip,
        });
        render.flash(request, 'ok', `Grupa ${v.name} zapisana.`);
        reply.redirect(`/integracje/${row.id}`, 302);
        return '';
      });
    }
    if (row.kind === 'power_automate') {
      return handlePaForm(request, reply, presetOf(row), row, ({ config, v }) => {
        deps.integrations.update(row.id, {
          name: v.name, serviceId: v.serviceId || null, orig: v.orig || null, preset: row.preset, enabled: v.enabled ? 1 : 0,
          config, storePayloads: v.storePayloads ? 1 : 0,
        }, now());
        const after = deps.integrations.get(row.id)!;
        deps.audit.record({
          actor: actorOf(request.adminUserId), action: 'integracja.edycja', target: `integracja:${row.id}`,
          meta: { nazwa: v.name, pola: changedFields(row, after) }, ip: request.ip,
        });
        render.flash(request, 'ok', `Integracja ${v.name} zapisana.`);
        reply.redirect(`/integracje/${row.id}`, 302);
        return '';
      });
    }
    if (row.kind === 'agent') {
      return handleAgentForm(request, reply, presetOf(row), row, ({ config, v, addedReadInbound, warning }) => {
        deps.integrations.update(row.id, {
          name: v.name, serviceId: v.serviceId || null, orig: v.orig || null, preset: row.preset, enabled: v.enabled ? 1 : 0,
          config, storePayloads: v.storePayloads ? 1 : 0,
        }, now());
        const after = deps.integrations.get(row.id)!;
        deps.audit.record({
          actor: actorOf(request.adminUserId), action: 'integracja.edycja', target: `integracja:${row.id}`,
          meta: { nazwa: v.name, pola: changedFields(row, after) }, ip: request.ip,
        });
        if (warning && !needsWarning((row.config as AgentConfig).scopes)) recordScopeWarning(request, row.id, v.name, config);
        render.flash(request, 'ok', `Integracja ${v.name} zapisana.${addedReadInbound ? READ_INBOUND_ADDED : ''}`);
        reply.redirect(`/integracje/${row.id}`, 302);
        return '';
      });
    }
    return handleForm(request, reply, row.kind, presetOf(row), row, ({ config, secrets, secretsChanged, accountId, v }) => {
      // Cały zestaw sekretów od nowa: nieużyte odniesienia kasujemy pustą wartością.
      const patch: Record<string, string> = Object.fromEntries(deps.integrations.secretNames(row.id).map((n) => [n, '']));
      Object.assign(patch, secrets);
      deps.integrations.update(row.id, {
        name: v.name, serviceId: v.serviceId || null, orig: v.orig || null, preset: row.preset, enabled: v.enabled ? 1 : 0,
        config, storePayloads: v.storePayloads ? 1 : 0, secrets: patch,
      }, now());
      deps.receiver?.refresh({ retryAccount: accountId });
      const after = deps.integrations.get(row.id)!;
      const fields = changedFields(row, after);
      if (secretsChanged) fields.push('secrets');
      deps.audit.record({
        actor: actorOf(request.adminUserId), action: 'integracja.edycja', target: `integracja:${row.id}`,
        meta: { nazwa: v.name, pola: [...new Set(fields)] }, ip: request.ip,
      });
      render.flash(request, 'ok', `Integracja ${v.name} zapisana.`);
      reply.redirect(`/integracje/${row.id}`, 302);
      return '';
    });
  });

  app.post<{ Params: { id: string } }>('/integracje/:id/nowy-adres', async (request, reply) => {
    const row = rowOr404(request.params.id, reply);
    if (!row) return;
    if (row.kind !== 'webhook_in') return reply.callNotFound();
    const hookId = deps.integrations.regenerateHook(row.id, now());
    deps.audit.record({
      actor: actorOf(request.adminUserId), action: 'integracja.nowy_adres', target: `integracja:${row.id}`,
      meta: { nazwa: row.name }, ip: request.ip,
    });
    reply.type('text/html; charset=utf-8');
    // Nowy adres widać raz, na stronie edycji - stary już nie działa.
    const fresh = deps.integrations.get(row.id)!;
    const preset = presetOf(fresh);
    const values = valuesOf(fresh, prettySample(deps.integrationEvents.latestPayload(fresh.id)));
    const created: CreatedHook = { name: fresh.name, hookId, ...(preset.simple?.inbound ? { appField: preset.simple.inbound.addressField } : {}) };
    if (modeOf(undefined, preset, fresh.kind, values).mode === 'prosty') {
      return simplePage(request, formContext(fresh.kind, preset, fresh), simpleDefaults(preset, values), { created });
    }
    return advancedPage(request, formContext(fresh.kind, preset, fresh), values, { created });
  });

  const setEnabled = async (request: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply, enabled: boolean) => {
    // Integrację z konfiguracją, która nie przechodzi sprawdzenia, można wyłączyć, ale nie włączyć.
    const row = enabled ? rowOr404(request.params.id, reply) : anyOr404(request.params.id, reply);
    if (!row) return;
    // Grupę z problemem prefiksu przywraca wyłącznie zapis formularza z poprawnym prefiksem (1.15).
    const prefixReason = enabled ? prefixReasonOf(row as IntegrationRow) : null;
    if (prefixReason !== null) {
      // Prefiks zwolniony: grupę przywraca sam zapis formularza, a zmiana prefiksu wymagałaby przestawienia nadawców.
      const action = prefixReason === PREFIX_RELEASED_REASON ? 'Zapisz grupę w formularzu. Dotychczasowy prefiks może pozostać bez zmian.' : 'Ustaw prefiks w formularzu grupy.';
      render.flash(request, 'fail', `Grupy ${row.name} nie można włączyć: ${prefixReason}. ${action}`);
      return reply.redirect(`/integracje/${row.id}`, 302);
    }
    deps.integrations.setEnabled(row.id, enabled, now());
    if (enabled && row.enabled === 0 && row.kind === 'mail_in') {
      // Spec 5.4: włączenie wyłączonej skrzynki to start „od teraz”, a odpytanie przy najbliższej turze.
      deps.mailIn?.ensureState(row.id, now());
      deps.mailIn?.setFloor(row.id, 0, 0);
      deps.mailIn?.pollNow(row.id, now());
    }
    const key = deps.apiKeys.get(row.apiKeyId);
    deps.receiver?.refresh(key ? { retryAccount: key.accountId } : {});
    deps.audit.record({
      actor: actorOf(request.adminUserId), action: enabled ? 'integracja.wlaczenie' : 'integracja.wylaczenie',
      target: `integracja:${row.id}`, meta: { nazwa: row.name }, ip: request.ip,
    });
    render.flash(request, 'ok', `Integracja ${row.name} ${enabled ? 'włączona' : 'wyłączona'}.`);
    return reply.redirect(`/integracje/${row.id}`, 302);
  };
  app.post<{ Params: { id: string } }>('/integracje/:id/wlacz', async (request, reply) => setEnabled(request, reply, true));
  app.post<{ Params: { id: string } }>('/integracje/:id/wylacz', async (request, reply) => setEnabled(request, reply, false));

  app.post<{ Params: { id: string } }>('/integracje/:id/sprawdz-teraz', async (request, reply) => {
    const row = rowOr404(request.params.id, reply);
    if (!row) return;
    if (row.kind !== 'mail_in') return reply.callNotFound();
    const at = now();
    deps.mailIn?.ensureState(row.id, at);
    deps.mailIn?.pollNow(row.id, at);
    render.flash(request, 'ok', `Skrzynka ${row.name}: sprawdzenie nastąpi w ciągu chwili.`);
    return reply.redirect(`/integracje/${row.id}`, 302);
  });

  /** Nazwa kopii wolna przy tym kluczu: „(kopia)”, potem „(kopia 2)”, „(kopia 3)”. */
  const copyName = (row: IntegrationRow): string => {
    const taken = new Set(deps.integrations.listForKey(row.apiKeyId).map((r) => r.name));
    let candidate = `${row.name} (kopia)`;
    for (let n = 2; taken.has(candidate); n += 1) candidate = `${row.name} (kopia ${n})`;
    return candidate;
  };

  app.post<{ Params: { id: string } }>('/integracje/:id/kopiuj', async (request, reply) => {
    const row = rowOr404(request.params.id, reply);
    if (!row) return;
    const at = now();
    const name = copyName(row);
    const copyId = deps.integrations.copy(row.id, name, at);
    if (row.kind === 'mail_in') deps.mailIn?.ensureState(copyId, at);
    deps.audit.record({
      actor: actorOf(request.adminUserId), action: 'integracja.kopia', target: `integracja:${copyId}`,
      meta: { z: row.id, nazwa: name }, ip: request.ip,
    });
    // Połączenia agenta należą do osób i nie przechodzą do kopii: kopia zaczyna bez połączeń.
    // Kopia grupy nie dostaje prefiksu, bo prefiks jest unikalny w bramce (`IntegrationsRepo.copy`).
    render.flash(request, 'ok', row.kind === 'agent'
      ? 'Kopia utworzona jako wyłączona, bez połączeń. Po uzupełnieniu ustawień należy ją włączyć i dodać połączenia.'
      : row.kind === 'sms_group'
        ? 'Kopia utworzona jako wyłączona i bez prefiksu. Prefiks musi być unikalny w bramce, dlatego przed włączeniem należy ustawić nowy.'
        : 'Kopia utworzona jako wyłączona. Po uzupełnieniu ustawień należy ją włączyć.');
    return reply.redirect(`/integracje/${copyId}/edytuj`, 302);
  });

  app.post<{ Params: { id: string } }>('/integracje/:id/usun', async (request, reply) => {
    const row = anyOr404(request.params.id, reply);
    if (!row) return;
    const key = deps.apiKeys.get(row.apiKeyId);
    const actor = actorOf(request.adminUserId);
    // Rozsyłki czekające na przekazanie anulujemy przed usunięciem: po nim tracą odniesienie do integracji
    // i bramka nie odróżniłaby ich od rozsyłek z API.
    let cancelled = 0;
    for (const pkg of deps.packages.pendingOfIntegration(row.id)) {
      try {
        cancelPackage(deps, pkg, now(), { actor, ip: request.ip, reason: 'Integracja zlecająca rozsyłkę została usunięta przed przekazaniem do Multiinfo' });
        cancelled += 1;
      } catch (e) {
        if (!(e instanceof ApiError)) throw e;
      }
    }
    // Dziennik i strażnicy znikają kaskadą; wiadomości i odebrane tracą tylko odniesienie.
    deps.integrations.remove(row.id);
    deps.receiver?.refresh(key ? { retryAccount: key.accountId } : {});
    deps.audit.record({
      actor, action: 'integracja.usuniecie', target: `integracja:${row.id}`,
      meta: { nazwa: row.name, rodzaj: row.kind, ustawienie: row.preset }, ip: request.ip,
    });
    render.flash(request, 'ok', cancelled === 0 ? `Integracja ${row.name} usunięta.`
      : `Integracja ${row.name} usunięta. Bramka anulowała ${plural(cancelled, 'rozsyłkę, która czekała', 'rozsyłki, które czekały', 'rozsyłek, które czekały')} na przekazanie do Multiinfo.`);
    return reply.redirect('/integracje', 302);
  });
}

/** Przechowany ładunek to zwarty JSON; w polu próbki czytelniej z wcięciami. */
function prettySample(raw: string | null): string | null {
  if (raw === null) return null;
  try {
    return JSON.stringify(JSON.parse(raw), null, 2);
  } catch {
    return raw;
  }
}
