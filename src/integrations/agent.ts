import { timingSafeEqual } from 'node:crypto';
import { generateSecret, hashSecret } from '../agents/codes.ts';
import type { ConnectionContext, ConnectionService } from '../agents/connections.ts';
import { AgentError } from '../agents/errors.ts';
import { instant } from '../agents/reads.ts';
import { SCOPE_LABELS } from '../agents/scopes.ts';
import { ApiError } from '../api/errors.ts';
import { MESSAGE_RECIPIENTS_MAX } from '../api/messages.ts';
import { keyOrigs, resolveOrig } from '../api/orig.ts';
import { PACKAGE_RECIPIENTS_MAX } from '../api/packages.ts';
import { checkStartAt, handoverAt } from '../api/schedule.ts';
import type { ApiDeps } from '../api/server.ts';
import { packageEncoding, submitPackage } from '../api/submit-package.ts';
import { submitMessages } from '../api/submit.ts';
import { findLinks } from '../links/detect.ts';
import { fitPrepared, onceSettings, prepareLinks, type LinkRequest, type PreparedText } from '../links/shortener.ts';
import type { AgentDraftsRepo } from '../store/agent-drafts.ts';
import type { LinkMode } from '../store/api-keys.ts';
import { visibleToKey } from '../store/inbound-messages.ts';
import { measureText, type EncodingRequest } from '../text/measure.ts';
import { InvalidPhoneError, normalizePhone, normalizeRecipient } from '../text/phone.ts';
import { segmentText } from '../text/segment.ts';
import { warsawShort, warsawStamp } from '../time/warsaw.ts';
import type { AgentScope, GroupMember, SmsGroupConfig } from './config.ts';
import { groupHasPrefixProblem } from './group/owner.ts';
import { foldText, prefixProblem, prefixProblemReason } from './group/prefix.ts';
import { buildAgentGroupContext, dispatch, renderGroupText, type Noter, type PipelineDeps, type SmsGroupIntegration } from './pipeline.ts';
import { payloadForLog } from './power-automate.ts';
import { TemplateError } from './templates.ts';

export { AgentError };

/**
 * Zależności potoku: wspólna droga wysyłki, rozsyłki, dziennik i powiadomienia, szkice oraz rozstrzyganie
 * połączenia. Wysyłka szkicu sprawdza połączenie ponownie, ponieważ widok mógł powstać przed zmianą uprawnień.
 */
export type AgentDeps = PipelineDeps & Pick<ApiDeps, 'packages' | 'log' | 'notifier'> & {
  drafts: AgentDraftsRepo;
  connections: Pick<ConnectionService, 'resolve'>;
};

export const DRAFT_TTL_MS = 30 * 60_000;
/** Najwięcej odpowiedzi przygotowanych w jednym wywołaniu. */
export const REPLIES_MAX = 50;
/** Przedrostek klucza potwierdzenia; bramka zapisuje wyłącznie skrót. */
const CONFIRM_PREFIX = 'mig_cf_';
const MIN = 60_000;

export interface SenderOption { value: string | null; label: string }
export interface ServiceOption { id: string; label: string }
/** Pozostałe wysyłki i odbiorcy w oknie ochrony przed burzą; `recipients` null, gdy integracja nie liczy odbiorców (grupa SMS). */
export interface GuardLeft { calls: number; recipients: number | null; resetsAt: string | null }

/** Termin wysyłki agenta: chwila rozpoczęcia rozsyłki i chwila jej przekazania do Multiinfo. */
export interface Schedule { startAt: string; handoverAt: string }

export interface PrepareSmsInput {
  to?: string[];
  campaignRecipients?: { campaign: string; segment: 'unopened' | 'opened' };
  text: string;
  serviceId?: string;
  orig?: string | null;
  encoding?: EncodingRequest;
  links?: LinkRequest;
  /** Termin rozpoczęcia w czasie polskim albo ze strefą; wysyłka z terminem jest zawsze rozsyłką. */
  startAt?: string;
}

export interface SmsPreview {
  draftId: string; expiresAt: string; recipients: number; duplicatesRemoved: number; route: 'messages' | 'package';
  text: string; parts: number; characters: number; encoding: 'gsm' | 'ucs2'; truncated: boolean;
  serviceId: string; services: ServiceOption[]; orig: string | null; senders: SenderOption[];
  links: { shortened: number; domain: string | null; domains: string[]; campaign: string | null; utm: boolean; mode: LinkMode; notice: string | null } | null;
  guard: GuardLeft;
  schedule: Schedule | null;
}

export interface ReplyItem { inboundId: string; group: string; text: string }
export interface ReplyDraft { draftId: string; inboundId: string; to: string; group: string; text: string; parts: number; characters: number; expiresAt: string }

export interface GroupPreview {
  draftId: string; expiresAt: string; group: { id: number; name: string }; groups: string[]; recipients: number;
  text: string; parts: number; characters: number; encoding: 'gsm' | 'ucs2'; truncated: boolean; guard: GuardLeft; groupGuard: GuardLeft;
  /** Nadawca wysyłki do grupy; null oznacza numer usługi `service`. */
  orig: string | null; service: ServiceOption;
  schedule: Schedule | null;
}

export type SendOutcome =
  | { kind: 'messages'; ids: string[]; repeated: boolean }
  | { kind: 'package'; id: string; recipients: number; repeated: boolean; schedule: Schedule | null }
  | { kind: 'group'; ids: string[]; group: string; repeated: boolean };

/** Wynik przygotowania: klucz potwierdzenia trafia wyłącznie do `_meta` wyniku narzędzia, nigdy do podglądu. */
export interface Prepared<T> { confirm: string | null; preview: T }
/** Odbiorca szkicu SMS-a po normalizacji, z identyfikatorem klienta z kampanii, jeżeli był podany przy wysyłce. */
export interface SmsRecipient { phone: string; clientId: string | null }

/** Szkic SMS-a: odbiorcy po normalizacji, treść przed skróceniem i wszystko, czego wymaga wysyłka. */
interface SmsDraftPayload {
  route: 'messages' | 'package'; to: string[]; text: string; links: LinkRequest; serviceId: string; orig: string | null; encoding: EncodingRequest;
  /** Identyfikatory klienta odbiorców kampanii, w kolejności `to`; bez kampanii pole nie występuje. */
  clientIds?: Array<string | null>;
  /** Treść z podglądu po skróceniu linków i limicie części; wysyłka z inną treścią odpada. */
  shown?: string;
  /** Termin rozsyłki w ISO; bez terminu pole nie występuje. */
  startAt?: string;
}
interface ReplyDraftPayload { inboundId: string; to: string; group: string; text: string; serviceId: string; orig: string | null; shown?: string }
/**
 * Szkic grupy: odbiorcy i treść po szablonie grupy w chwili przygotowania, tak jak widział je człowiek, wraz z nadawcą,
 * usługą i treścią po limicie części z podglądu.
 */
interface GroupDraftPayload {
  groupId: number; group: string; to: string[]; text: string; orig?: string | null; serviceId?: string; shown?: string;
  /** Termin rozsyłki do grupy w ISO; bez terminu pole nie występuje. */
  startAt?: string;
}
type StoredOutcome =
  | { kind: 'messages'; ids: string[] } | { kind: 'package'; id: string; recipients: number; schedule?: Schedule | null } | { kind: 'group'; ids: string[]; group: string };

/** Zapisany wynik szkicu jako wynik wysyłki; rozsyłka sprzed 1.13 nie zapisywała terminu. */
const asOutcome = (o: StoredOutcome, repeated: boolean): SendOutcome =>
  (o.kind === 'package' ? { ...o, schedule: o.schedule ?? null, repeated } : { ...o, repeated });

const LOCAL_MINUTE = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::\d{2})?$/;

/**
 * Termin wysyłki agenta: data z godziną w czasie polskim albo chwila ze strefą, najwyżej 30 dni naprzód. Sam dzień
 * nie wystarcza, a godzina, której w Polsce nie ma przy zmianie czasu, nie przechodzi sprawdzenia powrotem do czasu
 * polskiego. Odmowy granic terminu mają kody API (`start_at_in_past`, `start_at_too_far`).
 */
export function scheduleOf(raw: string | undefined, now: Date): Schedule | null {
  if (raw === undefined) return null;
  const value = raw.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new AgentError('invalid', 'Termin rozsyłki musi zawierać datę i godzinę, na przykład 2026-11-20 08:00 w czasie polskim.');
  }
  let at: string;
  try {
    at = instant('startAt', value);
  } catch (e) {
    // Ogólny przykład odczytu („2026-11-14”) podaje sam dzień, którego termin nie przyjmuje.
    if (e instanceof AgentError) throw new AgentError('invalid', 'Pole startAt musi być datą z godziną, na przykład 2026-11-20 08:00 w czasie polskim.');
    throw e;
  }
  const local = LOCAL_MINUTE.exec(value);
  if (local) {
    const [, y, mo, d, h, mi] = local as unknown as [string, string, string, string, string, string];
    if (warsawStamp(at).slice(0, 16) !== `${y}-${mo}-${d} ${h}:${mi}`) {
      throw new AgentError('invalid', `Godzina ${h}:${mi} w dniu ${d}.${mo}.${y} nie istnieje w czasie polskim z powodu zmiany czasu. Podaj inną godzinę.`);
    }
  }
  try {
    checkStartAt(new Date(at), now);
  } catch (e) {
    if (e instanceof ApiError) throw new AgentError(e.code, e.message);
    throw e;
  }
  return { startAt: at, handoverAt: handoverAt(at, now.toISOString()) };
}

const recipientsWord = (n: number): string => `${n} ${n === 1 ? 'odbiorca' : 'odbiorców'}`;
/** Liczba odbiorców w dopełniaczu: „do 1 odbiorcy”, „do 2 odbiorców”. */
const recipientsOf = (n: number): string => `${n} ${n === 1 ? 'odbiorcy' : 'odbiorców'}`;
/** Liczba odpowiedzi w bierniku: „jedną odpowiedź”, „2 odpowiedzi”. */
const repliesWord = (n: number): string => (n === 1 ? 'jedną odpowiedź' : `${n} odpowiedzi`);
const serviceLabel = (s: ServiceOption): string => (s.label === s.id ? s.id : `${s.label} (${s.id})`);

/**
 * Usługi klucza z nazwami z konta oraz nadawcy z `keyOrigs`. Wartością domyślną nadawcy jest nadpis integracji,
 * potem klucza, potem konta. Numer usługi jest pozycją listy tylko wtedy, gdy żaden z nich nie istnieje.
 */
export function senderOptions(deps: AgentDeps, ctx: ConnectionContext): { senders: SenderOption[]; orig: string | null; services: ServiceOption[]; serviceId: string } {
  const labels = new Map(deps.accounts.services(ctx.account.id).map((s) => [s.id, s.label]));
  const services = ctx.auth.allowedServiceIds.map((id) => ({ id, label: labels.get(id) ?? id }));
  const serviceId = ctx.integration.serviceId ?? ctx.auth.defaultServiceId ?? services[0]?.id ?? '';
  const { allowed, fallback } = keyOrigs(ctx.auth, ctx.account, deps.accounts);
  const orig = ctx.integration.orig ?? fallback;
  const values = new Set(allowed);
  if (ctx.integration.orig) values.add(ctx.integration.orig);
  const senders: SenderOption[] = [...values].sort().map((value) => ({ value, label: value }));
  if (orig === null) {
    const service = services.find((s) => s.id === serviceId) ?? { id: serviceId, label: serviceId };
    senders.unshift({ value: null, label: `numer usługi ${serviceLabel(service)}` });
  }
  return { senders, orig, services, serviceId };
}

/** Stan okna ochrony przed burzą bez zapisu; limit odbiorców tylko dla integracji, która go ma. */
function windowLeft(deps: AgentDeps, integrationId: number, throttle: { limit: number; windowMinutes: number; recipients?: number }, now: Date): GuardLeft {
  const window = deps.guards.peek(integrationId, throttle.windowMinutes, now);
  return {
    calls: Math.max(0, throttle.limit - window.count),
    recipients: throttle.recipients === undefined ? null : Math.max(0, throttle.recipients - window.recipients),
    resetsAt: window.windowStart === null ? null : new Date(Date.parse(window.windowStart) + throttle.windowMinutes * MIN).toISOString(),
  };
}

/** Ile wysyłek i odbiorców zostało w bieżącym oknie ochrony przed burzą integracji agenta. */
export function guardLeft(deps: AgentDeps, ctx: ConnectionContext, now: Date): GuardLeft {
  return windowLeft(deps, ctx.integration.id, ctx.integration.config.throttle, now);
}

/** Sekundy do końca okna ochrony, najmniej jedna. */
const secondsUntil = (iso: string, now: Date): number => Math.max(1, Math.ceil((Date.parse(iso) - now.getTime()) / 1000));

/** Odmowa ochrony przed burzą dla `n` odbiorców: według limitu wywołań albo odbiorców, z czasem do końca okna. */
function throttledError(
  ctx: ConnectionContext, by: 'calls' | 'recipients', n: number, resetsAt: string | null, now: Date, calls: { asked: number; left: number } = { asked: 1, left: 0 },
): AgentError {
  const { limit, windowMinutes, recipients } = ctx.integration.config.throttle;
  const name = ctx.integration.name;
  const retry = resetsAt === null ? undefined : secondsUntil(resetsAt, now);
  // Przygotowanie wielu odpowiedzi naraz: każda odpowiedź jest osobną wysyłką w oknie ochrony.
  if (by === 'calls' && calls.asked > 1) {
    if (calls.asked > limit) {
      return new AgentError('throttled',
        `Przygotowanie ${calls.asked} odpowiedzi przekracza limit integracji ${name}, który wynosi ${limit} wysyłek na ${windowMinutes} min. Przygotuj najwyżej ${repliesWord(limit)} naraz.`);
    }
    return new AgentError('throttled',
      `Przygotowanie ${calls.asked} odpowiedzi przekroczyłoby limit integracji ${name}, który wynosi ${limit} wysyłek na ${windowMinutes} min. W bieżącym oknie można przygotować jeszcze ${repliesWord(calls.left)}.`, retry);
  }
  if (by === 'calls') {
    return new AgentError('throttled', `Integracja ${name} wykorzystała limit ${limit} wysyłek na ${windowMinutes} min.`,
      resetsAt === null ? undefined : secondsUntil(resetsAt, now));
  }
  // Wysyłka większa niż cały limit odbiorców nie zmieści się w żadnym oknie, dlatego bez czasu ponowienia.
  if (n > recipients) {
    return new AgentError('throttled',
      `Wysyłka do ${recipientsOf(n)} przekracza limit integracji ${name}, który wynosi ${recipients} odbiorców na ${windowMinutes} min. Limit zmienia administrator bramki.`);
  }
  return new AgentError('throttled', `Wysyłka do ${recipientsOf(n)} przekroczyłaby limit integracji ${name}, który wynosi ${recipients} odbiorców na ${windowMinutes} min.`,
    resetsAt === null ? undefined : secondsUntil(resetsAt, now));
}

/** Powód odmowy ochrony przed burzą integracji agenta w dzienniku. */
function throttleReason(ctx: ConnectionContext, by: 'calls' | 'recipients'): string {
  const { limit, windowMinutes, recipients } = ctx.integration.config.throttle;
  return by === 'calls' ? `ponad ${limit} w ${windowMinutes} min` : `ponad ${recipients} odbiorców w ${windowMinutes} min`;
}

/** Zgłoszenie burzy integracji agenta administratorowi, wysyłane raz w oknie. */
function notifyThrottled(deps: AgentDeps, ctx: ConnectionContext, by: 'calls' | 'recipients', now: Date): void {
  const { limit, windowMinutes, recipients } = ctx.integration.config.throttle;
  deps.notifier?.notify('integration_throttled', `integration:${ctx.integration.id}`,
    `${ctx.integration.name}: przekroczony limit ${by === 'calls' ? `${limit}` : `${recipients} odbiorców`} w ${windowMinutes} min`, now);
}

/**
 * Szkic, który przekroczyłby okno ochrony, odpada już przy przygotowaniu. Odmowa zapisuje wpis w dzienniku
 * i zgłasza burzę jak odmowa przy wysyłce, ale nie zużywa limitu (spec 4.5).
 */
function checkWindow(deps: AgentDeps, ctx: ConnectionContext, n: number, now: Date, calls = 1): GuardLeft {
  const left = guardLeft(deps, ctx, now);
  const by = left.calls < calls ? 'calls' : left.recipients !== null && left.recipients < n ? 'recipients' : null;
  if (by === null) return left;
  const integration = ctx.integration;
  deps.integrationEvents.record({
    integrationId: integration.id, at: now, result: 'throttled', reason: `podgląd: ${throttleReason(ctx, by)}`,
    sourceIp: `MCP · ${ctx.connection.name}`, payload: null, logLimit: integration.config.eventLogLimit,
  });
  if (deps.guards.refuse(integration.id, integration.config.throttle.windowMinutes, now).notify) notifyThrottled(deps, ctx, by, now);
  throw throttledError(ctx, by, n, left.resetsAt, now, { asked: calls, left: left.calls });
}

/**
 * Podgląd do grupy z wyczerpanym limitem: wpisy w dziennikach grupy i agenta oraz zgłoszenie burzy grupy raz
 * w oknie, bez zużycia limitów, tak jak przy odmowie szkicu agenta.
 */
function refuseGroup(deps: AgentDeps, ctx: ConnectionContext, group: SmsGroupIntegration, resetsAt: string | null, now: Date): never {
  const { limit, windowMinutes } = group.config.throttle;
  const reason = `ponad ${limit} w ${windowMinutes} min`;
  deps.integrationEvents.record({
    integrationId: group.id, at: now, result: 'throttled', reason: `podgląd: ${reason}`,
    sourceIp: `agent ${ctx.integration.name} · ${ctx.connection.name}`, payload: null, logLimit: group.config.eventLogLimit,
  });
  deps.integrationEvents.record({
    integrationId: ctx.integration.id, at: now, result: 'throttled', reason: `podgląd: ochrona grupy ${group.name}: ${reason}`,
    sourceIp: `MCP · ${ctx.connection.name}`, payload: null, logLimit: ctx.integration.config.eventLogLimit,
  });
  if (deps.guards.refuse(group.id, windowMinutes, now).notify) {
    deps.notifier?.notify('integration_throttled', `integration:${group.id}`, `${group.name}: przekroczony limit ${limit} w ${windowMinutes} min`, now);
  }
  throw groupThrottledError(group, resetsAt, now);
}

/** Odmowa ochrony przed burzą grupy SMS, która liczy wyłącznie wysyłki. */
function groupThrottledError(group: SmsGroupIntegration, resetsAt: string | null, now: Date): AgentError {
  const { limit, windowMinutes } = group.config.throttle;
  return new AgentError('throttled', `Grupa ${group.name} wykorzystała limit ${limit} wysyłek na ${windowMinutes} min.`,
    resetsAt === null ? undefined : secondsUntil(resetsAt, now));
}

/** Limit części i zachowanie przy nadmiarze; `whose` nazywa właściciela limitu w komunikacie. */
export interface PartsLimit { maxParts: number; overflow: 'truncate' | 'reject'; whose: string }

/** Limit części wysyłki agenta: limit integracji, ale nigdy więcej niż limit klucza. */
export function agentLimit(ctx: ConnectionContext): PartsLimit {
  const { maxParts, overflow } = ctx.integration.config;
  return { maxParts: Math.min(maxParts, ctx.key.maxParts), overflow, whose: maxParts <= ctx.key.maxParts ? 'integracji' : 'klucza API' };
}

/** Wysyłka do grupy stosuje limit części grupy i jej zachowanie przy zbyt długiej treści, nigdy ponad limit klucza. */
function groupLimit(ctx: ConnectionContext, group: SmsGroupIntegration): PartsLimit {
  const { maxParts, overflow } = group.config;
  return { maxParts: Math.min(maxParts, ctx.key.maxParts), overflow, whose: maxParts <= ctx.key.maxParts ? `grupy ${group.name}` : 'klucza API' };
}

interface Shaped { template: PreparedText; prepared: PreparedText; parts: number; characters: number; encoding: 'gsm' | 'ucs2'; truncated: boolean }

/**
 * Treść tak, jak ją wyśle bramka: skracanie linków według klucza, kodowanie (rozsyłka ma jedno kodowanie),
 * limit części z zachowaniem przy nadmiarze. Rzuca `ApiError` skracacza i `AgentError` limitu części.
 */
function shape(
  deps: AgentDeps, ctx: ConnectionContext, text: string, links: LinkRequest, encoding: EncodingRequest, route: 'messages' | 'package',
  limits: PartsLimit = agentLimit(ctx),
): Shaped {
  if (text.trim() === '') throw new AgentError('empty_text', 'Treść SMS-a jest pusta.');
  const template = prepareLinks(onceSettings(deps), ctx.key.id, text, links, {});
  const enc: EncodingRequest = route === 'package' ? packageEncoding([template.text], encoding) : encoding;
  const limit = limits.maxParts;
  const fitted = fitPrepared(template, limit, enc);
  if (fitted.over && limits.overflow === 'reject') {
    const needed = segmentText(template.text, measureText(template.text, enc), Number.MAX_SAFE_INTEGER).parts;
    throw new AgentError('too_many_parts', `Treść wymaga ${needed} części, a limit ${limits.whose} wynosi ${limit}. Skróć treść.`);
  }
  const measured = measureText(fitted.prepared.text, enc);
  return { template, prepared: fitted.prepared, parts: fitted.parts, characters: measured.characters, encoding: measured.encoding, truncated: fitted.over };
}

function normalize(raw: string, countryCode: string): string {
  try {
    // Zapis z przedrostkiem 00 i z wiodącym zerem, jak w integracjach: agent przepisuje numery z arkuszy i CRM-ów.
    return normalizeRecipient(raw, countryCode);
  } catch (e) {
    if (e instanceof InvalidPhoneError) throw new AgentError('invalid_phone', `${e.message}.`);
    throw e;
  }
}

export function checkService(ctx: ConnectionContext, serviceId: string): void {
  if (!ctx.auth.allowedServiceIds.includes(serviceId)) {
    throw new AgentError('service_not_allowed',
      `Klucz integracji nie obejmuje usługi ${serviceId}. Dostępne usługi: ${ctx.auth.allowedServiceIds.join(', ')}.`);
  }
}

/** Nadawca szkicu: pominięty to wartość domyślna, null to numer usługi, tekst to nadpis z listy klucza. */
export function pickOrig(deps: AgentDeps, ctx: ConnectionContext, input: string | null | undefined, fallback: string | null): string | null {
  if (input === undefined) return fallback;
  if (input === null) {
    if (fallback !== null) {
      throw new AgentError('orig_not_allowed', `Wysyłka z numeru usługi nie jest dostępna, ponieważ integracja wysyła z nadpisem ${fallback}.`);
    }
    return null;
  }
  resolveOrig(input, ctx.auth, ctx.account, deps.accounts);
  return input;
}

export const newConfirm = (apps: boolean | undefined) => (apps ? generateSecret(CONFIRM_PREFIX) : null);

export const scopeError = (scope: AgentScope): AgentError =>
  new AgentError('scope', `Zakresy integracji nie obejmują uprawnienia „${SCOPE_LABELS[scope]}”. Uprawnienia nadaje administrator bramki w integracji Agent AI.`);

/**
 * Numery odbiorców kampanii klucza według otwarcia linku (zakresy `campaigns` i `send`). Agent otrzymuje tylko
 * ich liczbę, a szkic przechowuje numery. Po usunięciu szczegółów kampanii listy nie można odtworzyć.
 */
function campaignRecipients(
  deps: AgentDeps, ctx: ConnectionContext, ref: NonNullable<PrepareSmsInput['campaignRecipients']>,
): Array<{ dest: string; clientId: string | null }> {
  if (!ctx.scopes.has('campaigns')) throw scopeError('campaigns');
  const campaign = deps.campaigns.byName(ctx.key.id, ref.campaign);
  if (!campaign) throw new AgentError('campaign_unknown', `Kampania „${ref.campaign}” nie istnieje w kluczu integracji.`);
  if (campaign.detailsPurgedAt !== null) {
    throw new AgentError('campaign_purged', 'Szczegóły kampanii zostały usunięte po okresie przechowywania, dlatego listy odbiorców nie można odtworzyć.');
  }
  const list = deps.shortLinks.recipients(campaign.id, ref.segment);
  if (list.length === 0) {
    throw new AgentError('no_recipient', ref.segment === 'unopened'
      ? `Wszyscy odbiorcy kampanii ${campaign.name} otworzyli link.`
      : `Żaden odbiorca kampanii ${campaign.name} nie otworzył linku.`);
  }
  return list;
}

/** Włączone grupy SMS klucza integracji agenta, w kolejności nazw. */
function agentGroups(deps: AgentDeps, ctx: ConnectionContext): SmsGroupIntegration[] {
  return deps.integrations.listForKey(ctx.key.id).filter((i) => i.kind === 'sms_group' && i.enabled === 1) as SmsGroupIntegration[];
}

/** Grupa po nazwie, a gdy żadna nazwa nie pasuje, po prefiksie; bez rozróżniania wielkości liter i polskich znaków. */
function findGroup(deps: AgentDeps, ctx: ConnectionContext, query: string): { group: SmsGroupIntegration; names: string[] } {
  const groups = agentGroups(deps, ctx);
  const names = groups.map((g) => g.name);
  const wanted = foldText(query.trim());
  const byName = groups.filter((g) => foldText(g.name) === wanted);
  // W trybie „Nadawca z systemu” prefiks jest jedynym sekretem grupy, dlatego taką grupę agent znajduje wyłącznie po nazwie.
  // Prefiks należy do grupy, która go zachowała, dlatego najpierw pasują grupy bez problemu prefiksu i duplikat w tym samym
  // kluczu nie daje niejednoznaczności. Gdy pasuje wyłącznie jedna grupa z problemem, agent otrzymuje odmowę z przyczyną.
  const byPrefix = groups.filter((g) => g.config.mode !== 'system' && g.config.prefix !== '' && foldText(g.config.prefix) === wanted);
  const working = byPrefix.filter((g) => !groupHasPrefixProblem(g));
  const found = byName.length > 0 ? byName : working.length > 0 || byPrefix.length > 1 ? working : byPrefix;
  if (found.length === 1) return { group: found[0]!, names };
  if (found.length > 1) {
    throw new AgentError('group_ambiguous', `Nazwa „${query}” pasuje do kilku grup: ${found.map((g) => g.name).join(', ')}. Podaj pełną nazwę grupy.`);
  }
  throw new AgentError('group_unknown', groups.length === 0
    ? 'Klucz integracji nie obejmuje żadnej włączonej grupy SMS. Grupy zakłada administrator bramki.'
    : `Grupa „${query}” nie istnieje albo jest wyłączona. Dostępne grupy: ${names.join(', ')}.`);
}

/**
 * Grupa z problemem prefiksu (1.15) nie działa w całości, dlatego agent nie przygotuje ani nie wyśle przez nią SMS-a
 * i otrzymuje przyczynę. Prefiks jest unikalny w całej bramce, dlatego nazwę grupy, która go zachowała, agent otrzymuje
 * tylko wtedy, gdy ta grupa należy do jego klucza.
 */
function refuseBrokenGroup(deps: AgentDeps, ctx: ConnectionContext, group: SmsGroupIntegration, now: Date): void {
  const problem = prefixProblem(group.config, group.prefixDuplicate === 1);
  if (problem === null) return;
  const taken = problem === 'duplicate' ? deps.integrations.prefixTaken(group.config.prefix, group.id, now) : null;
  const holder = taken === null ? null : { name: deps.integrations.get(taken.id)?.apiKeyId === ctx.key.id ? taken.name : null };
  throw new AgentError('group_unknown', `Grupa ${group.name} nie działa: ${prefixProblemReason(problem, holder)}. Prefiks grupy ustawia administrator bramki.`);
}

/** Odbiorcy jak w `runSmsGroup`: lista odbiorców w trybie dwóch list, wszyscy członkowie w trybie wspólnej listy. */
function groupMembers(config: SmsGroupConfig): GroupMember[] {
  const seen = new Set<string>();
  return (config.mode === 'closed' ? config.members : config.recipients).filter((m) => !seen.has(m.phone) && seen.add(m.phone));
}

/**
 * Nadawca i usługa wysyłki do grupy, tak jak ustala je `dispatch`: nadpis i usługa grupy, a bez nich ustawienia
 * klucza i konta. Bez żadnego nadpisu SMS wychodzi z numeru usługi.
 */
function groupSender(deps: AgentDeps, ctx: ConnectionContext, group: SmsGroupIntegration): { orig: string | null; service: ServiceOption } {
  const serviceId = group.serviceId ? group.serviceId : ctx.auth.defaultServiceId ?? '';
  const label = deps.accounts.services(ctx.account.id).find((s) => s.id === serviceId)?.label ?? serviceId;
  return { orig: group.orig ? group.orig : keyOrigs(ctx.auth, ctx.account, deps.accounts).fallback, service: { id: serviceId, label } };
}

/**
 * SMS do grupy: odbiorcy i treść według ustawień grupy, bez warunku grupy, który dotyczy odebranego SMS-a.
 * Agent otrzymuje liczbę odbiorców, a numery i nazwy trafiają wyłącznie do widoku przez `recipients`.
 * Podgląd sprawdza okna ochrony integracji agenta i grupy.
 */
export function prepareGroup(
  deps: AgentDeps, ctx: ConnectionContext, input: { group: string; text: string; startAt?: string }, now: Date, opts: { apps?: boolean } = {},
): { preview: GroupPreview; recipients: GroupMember[]; confirm: string | null } {
  const schedule = scheduleOf(input.startAt, now);
  const { group, names } = findGroup(deps, ctx, input.group);
  refuseBrokenGroup(deps, ctx, group, now);
  const members = groupMembers(group.config);
  if (members.length === 0) {
    throw new AgentError('group_empty', `Grupa ${group.name} nie zawiera odbiorców. Listę uzupełnia administrator w panelu bramki.`);
  }
  const body = input.text.trim();
  if (body === '') throw new AgentError('empty_text', 'Treść SMS-a jest pusta.');
  const phones = members.map((m) => m.phone);
  let text: string;
  try {
    text = renderGroupText(deps.engine, group.config, buildAgentGroupContext(body, ctx.connection.name, phones, group.config, group, now));
  } catch (e) {
    if (e instanceof TemplateError) throw new AgentError('template', `Szablon treści grupy ${group.name} zawiera błąd: ${e.message}`);
    throw e;
  }
  if (text === '') throw new AgentError('empty_text', `Szablon treści grupy ${group.name} nie tworzy żadnego tekstu.`);
  const shaped = shape(deps, ctx, text, {}, 'auto', 'messages', groupLimit(ctx, group));
  const guard = checkWindow(deps, ctx, members.length, now);
  const groupGuard = windowLeft(deps, group.id, group.config.throttle, now);
  if (groupGuard.calls < 1) refuseGroup(deps, ctx, group, groupGuard.resetsAt, now);

  const confirm = newConfirm(opts.apps);
  const expiresAt = new Date(now.getTime() + DRAFT_TTL_MS);
  const sender = groupSender(deps, ctx, group);
  const payload: GroupDraftPayload = {
    groupId: group.id, group: group.name, to: phones, text, orig: sender.orig, serviceId: sender.service.id, shown: shaped.prepared.text,
    ...(schedule === null ? {} : { startAt: schedule.startAt }),
  };
  const draftId = deps.drafts.insert({ connectionId: ctx.connection.id, kind: 'group', payload, createdAt: now, expiresAt, confirmHash: confirm?.hash ?? null });
  return {
    confirm: confirm?.value ?? null,
    recipients: members,
    preview: {
      draftId, expiresAt: expiresAt.toISOString(), group: { id: group.id, name: group.name }, groups: names, recipients: members.length,
      text: shaped.prepared.text, parts: shaped.parts, characters: shaped.characters, encoding: shaped.encoding, truncated: shaped.truncated,
      guard, groupGuard, ...sender, schedule,
    },
  };
}

/**
 * Przygotowanie SMS-a: sprawdza wszystko, co sprawdziłaby wysyłka, i zapisuje szkic ważny 30 minut. Niczego
 * nie wysyła. W sesji z widokami szkic otrzymuje jednorazowy klucz potwierdzenia. Podgląd zawiera liczbę
 * odbiorców, a numery po normalizacji wynik zwraca osobno w `recipients`, dla widoku.
 */
export function prepareSms(
  deps: AgentDeps, ctx: ConnectionContext, input: PrepareSmsInput, now: Date, opts: { apps?: boolean } = {},
): Prepared<SmsPreview> & { recipients: SmsRecipient[] } {
  if (input.campaignRecipients !== undefined && (input.to?.length ?? 0) > 0) {
    throw new AgentError('invalid', 'Podaj numery odbiorców albo odbiorców kampanii, a nie oba rodzaje naraz.');
  }
  const raw = input.campaignRecipients === undefined
    ? (input.to ?? []).map((dest) => ({ dest, clientId: null }))
    : campaignRecipients(deps, ctx, input.campaignRecipients);
  if (raw.length === 0) throw new AgentError('no_recipient', 'Podaj co najmniej jeden numer odbiorcy.');
  const schedule = scheduleOf(input.startAt, now);
  const clients = new Map<string, string | null>();
  for (const r of raw) {
    const phone = normalize(r.dest, ctx.account.defaultCountryCode);
    if (!clients.has(phone)) clients.set(phone, r.clientId);
  }
  const to = [...clients.keys()];
  if (to.length > PACKAGE_RECIPIENTS_MAX) {
    throw new AgentError('too_many_recipients',
      `Wysyłka może objąć najwyżej ${PACKAGE_RECIPIENTS_MAX} odbiorców, a lista bez powtórzeń zawiera ${to.length} numerów.`);
  }
  // Wysyłka z terminem jest zawsze rozsyłką: bramka przechowuje ją do przekazania, a podgląd doręczeń na żywo nie ma sensu.
  const route = schedule === null && to.length <= MESSAGE_RECIPIENTS_MAX ? 'messages' : 'package';
  const options = senderOptions(deps, ctx);
  const serviceId = input.serviceId ?? options.serviceId;
  checkService(ctx, serviceId);
  const orig = pickOrig(deps, ctx, input.orig, options.orig);
  const encoding = input.encoding ?? 'auto';
  const links = input.links ?? {};
  const shaped = shape(deps, ctx, input.text, links, encoding, route);
  const guard = checkWindow(deps, ctx, to.length, now);

  const settings = deps.apiKeys.linkSettings(ctx.key.id);
  const domains = settings.domainIds.map((id) => deps.linkDomains.get(id)).filter((d) => d?.enabled === 1).map((d) => d!.domain);
  const info = shaped.template.info;
  const confirm = newConfirm(opts.apps);
  const expiresAt = new Date(now.getTime() + DRAFT_TTL_MS);
  const clientIds = to.map((phone) => clients.get(phone) ?? null);
  const payload: SmsDraftPayload = {
    route, to, text: input.text, links, serviceId, orig, encoding, shown: shaped.prepared.text,
    ...(clientIds.some((c) => c !== null) ? { clientIds } : {}),
    ...(schedule === null ? {} : { startAt: schedule.startAt }),
  };
  const draftId = deps.drafts.insert({ connectionId: ctx.connection.id, kind: 'sms', payload, createdAt: now, expiresAt, confirmHash: confirm?.hash ?? null });
  return {
    confirm: confirm?.value ?? null,
    recipients: to.map((phone, i) => ({ phone, clientId: clientIds[i]! })),
    preview: {
      draftId, expiresAt: expiresAt.toISOString(), recipients: to.length, duplicatesRemoved: raw.length - to.length, route,
      text: shaped.prepared.text, parts: shaped.parts, characters: shaped.characters, encoding: shaped.encoding, truncated: shaped.truncated,
      serviceId, services: options.services, orig, senders: options.senders,
      links: findLinks(input.text).length === 0 ? null : {
        shortened: shaped.prepared.slots.length, domain: info?.domain ?? null, domains,
        campaign: info === null ? null : info.campaign ?? ctx.integration.name, utm: settings.utm, mode: settings.mode, notice: shaped.template.notice,
      },
      guard,
      schedule,
    },
  };
}

/**
 * Odpowiedzi na odebrane SMS-y: odbiorcą jest zawsze nadawca odebranego SMS-a, jeden szkic na pozycję.
 * Wszystkie pozycje przechodzą sprawdzenie, zanim powstanie którykolwiek szkic.
 */
export function prepareReplies(deps: AgentDeps, ctx: ConnectionContext, items: ReplyItem[], now: Date, opts: { apps?: boolean } = {}): { confirm: string | null; drafts: ReplyDraft[] } {
  if (items.length === 0 || items.length > REPLIES_MAX) {
    throw new AgentError('invalid', `Jedno wywołanie przygotowuje od 1 do ${REPLIES_MAX} odpowiedzi.`);
  }
  // Każda odpowiedź jest osobną wysyłką, dlatego okno musi pomieścić wszystkie przygotowane szkice (spec 4.5).
  checkWindow(deps, ctx, items.length, now, items.length);
  const orig = senderOptions(deps, ctx).orig;
  const checked = items.map((item) => {
    const original = deps.inbound.get(item.inboundId);
    // SMS powiadomień bramki, SMS spoza usług klucza i SMS grupy innego klucza są dla agenta niewidoczne, tak jak w API.
    if (!original || original.system === 1 || original.accountId !== ctx.account.id || !ctx.auth.allowedServiceIds.includes(original.serviceId)
      || !visibleToKey(original, ctx.key.id)) {
      throw new AgentError('inbound_unknown', `Odebrany SMS ${item.inboundId} nie istnieje albo nie należy do usług klucza integracji.`);
    }
    try {
      normalizePhone(original.sender, ctx.account.defaultCountryCode);
    } catch {
      throw new AgentError('invalid_phone', `Na SMS ${item.inboundId} nie można odpowiedzieć, ponieważ nadawca ${original.sender} nie jest numerem telefonu.`);
    }
    return { item, original, shaped: shape(deps, ctx, item.text, {}, 'auto', 'messages') };
  });
  const confirm = newConfirm(opts.apps);
  const expiresAt = new Date(now.getTime() + DRAFT_TTL_MS);
  return {
    confirm: confirm?.value ?? null,
    drafts: checked.map(({ item, original, shaped }) => {
      const payload: ReplyDraftPayload = {
        inboundId: original.id, to: original.sender, group: item.group, text: item.text, serviceId: original.serviceId, orig, shown: shaped.prepared.text,
      };
      const draftId = deps.drafts.insert({ connectionId: ctx.connection.id, kind: 'reply', payload, createdAt: now, expiresAt, confirmHash: confirm?.hash ?? null });
      return {
        draftId, inboundId: original.id, to: original.sender, group: item.group, text: shaped.prepared.text, parts: shaped.parts, characters: shaped.characters,
        expiresAt: expiresAt.toISOString(),
      };
    }),
  };
}

/**
 * Ochrona przed burzą integracji agenta: wywołania i odbiorcy w oknie. Odmowa zapisuje wpis w dzienniku,
 * pierwsza w oknie zgłasza `integration_throttled`, a agent otrzymuje czas do ponowienia.
 */
export function throttleAgent(deps: AgentDeps, ctx: ConnectionContext, count: number, note: Noter, now: Date): void {
  const integration = ctx.integration;
  const { limit, windowMinutes, recipients } = integration.config.throttle;
  const gate = deps.guards.throttle(integration.id, limit, windowMinutes, now, { count, limit: recipients });
  if (gate.allowed) return;
  const by = gate.by ?? 'calls';
  note('throttled', { reason: throttleReason(ctx, by) });
  if (gate.notify) notifyThrottled(deps, ctx, by, now);
  throw throttledError(ctx, by, count, guardLeft(deps, ctx, now).resetsAt, now);
}

/**
 * Wysyłka szkicu grupy: integracja agenta i integracja grupy liczą własne limity i zapisują własne wpisy. Grupa
 * wyczerpana nie zużywa okna agenta, dlatego okno agenta jest sprawdzane przed grupą, a zużywane po niej.
 * Wysyłka idzie przez `dispatch` z usługą i nadpisem grupy, bez potwierdzenia SMS-em zwrotnym.
 */
function sendGroup(deps: AgentDeps, ctx: ConnectionContext, draftId: string, payload: GroupDraftPayload, note: Noter, now: Date): SendOutcome {
  const row = deps.integrations.get(payload.groupId);
  if (!row || row.kind !== 'sms_group' || row.enabled !== 1 || row.apiKeyId !== ctx.key.id) {
    throw new AgentError('group_unknown', `Grupa ${payload.group} nie istnieje albo jest wyłączona. Przygotuj wysyłkę ponownie.`);
  }
  const group = row as SmsGroupIntegration;
  // Grupa mogła zostać oznaczona jako duplikat albo zmieniona w bazie od chwili podglądu.
  refuseBrokenGroup(deps, ctx, group, now);
  const count = payload.to.length;
  const label = `Wyślij SMS do grupy ${group.name}`;
  const groupNote: Noter = (result, extra = {}) => {
    deps.integrationEvents.record({
      integrationId: group.id, at: now, result, sourceIp: `agent ${ctx.integration.name} · ${ctx.connection.name}`,
      payload: group.storePayloads === 1 ? payloadForLog(payload) : null, logLimit: group.config.eventLogLimit, ...extra,
    });
  };

  // Wychodzi dokładnie to, co człowiek widział: inna lista, nadawca, usługa albo treść po limicie części grupy daje odmowę.
  const members = groupMembers(group.config).map((m) => m.phone);
  const sender = groupSender(deps, ctx, group);
  let changed = members.length !== count || members.some((phone, i) => phone !== payload.to[i]);
  if (payload.orig !== undefined && (payload.orig !== sender.orig || payload.serviceId !== sender.service.id)) changed = true;
  if (!changed && payload.shown !== undefined) changed = shape(deps, ctx, payload.text, {}, 'auto', 'messages', groupLimit(ctx, group)).prepared.text !== payload.shown;
  if (changed) {
    note('error', { reason: `${label}: lista odbiorców albo ustawienia grupy zmieniły się od podglądu` });
    throw new AgentError('draft_stale', `Lista odbiorców albo ustawienia grupy ${group.name} zmieniły się od chwili podglądu. Przygotuj SMS do grupy ponownie.`);
  }
  if (payload.startAt !== undefined && Date.parse(payload.startAt) <= now.getTime()) {
    note('error', { reason: `${label}: termin rozsyłki minął od podglądu` });
    throw new AgentError('draft_stale', 'Termin rozsyłki minął od chwili podglądu. Przygotuj SMS do grupy ponownie z nowym terminem.');
  }

  const left = guardLeft(deps, ctx, now);
  if (left.calls < 1 || (left.recipients !== null && left.recipients < count)) throttleAgent(deps, ctx, count, note, now);
  const { limit, windowMinutes } = group.config.throttle;
  const gate = deps.guards.throttle(group.id, limit, windowMinutes, now);
  if (!gate.allowed) {
    groupNote('throttled', { reason: `ponad ${limit} w ${windowMinutes} min` });
    note('throttled', { reason: `ochrona grupy ${group.name}: ponad ${limit} w ${windowMinutes} min` });
    if (gate.notify) {
      deps.notifier?.notify('integration_throttled', `integration:${group.id}`, `${group.name}: przekroczony limit ${limit} w ${windowMinutes} min`, now);
    }
    throw groupThrottledError(group, windowLeft(deps, group.id, group.config.throttle, now).resetsAt, now);
  }
  throttleAgent(deps, ctx, count, note, now);

  // Wysyłka, która nie wyszła, zwraca miejsce w oknach agenta i grupy.
  const refund = (): void => {
    deps.guards.refund(ctx.integration.id, count);
    deps.guards.refund(group.id, 0);
  };
  let outcome: StoredOutcome | { kind: 'error'; code: string; detail: string };
  try {
    outcome = deps.messages.transaction(() => {
      // Z terminem: jedna rozsyłka z odbiorcami i treścią z podglądu. Późniejsza zmiana składu grupy jej nie dotyczy.
      if (payload.startAt !== undefined) {
        const shaped = shape(deps, ctx, payload.text, {}, 'auto', 'messages', groupLimit(ctx, group));
        const pkg = submitPackage(deps, ctx.auth, {
          recipients: payload.to.map((to) => ({ to })), defaultText: payload.text, deliveryReport: true, encoding: 'auto', links: {},
          prepared: { defaultText: shaped.prepared, recipients: [] }, serviceId: sender.service.id, ...(group.orig ? { orig: group.orig } : {}),
          startAt: payload.startAt, maxParts: groupLimit(ctx, group).maxParts, integrationId: group.id, agentConnectionId: ctx.connection.id,
          requestedBy: ctx.connection.name, idempotencyKey: draftId, campaignFallback: group.name,
        }, now);
        const result: StoredOutcome = { kind: 'package', id: pkg.id, recipients: pkg.recipients, schedule: scheduleOfAccepted(pkg) };
        deps.drafts.markSent(draftId, result, now);
        return result;
      }
      const sent = dispatch(deps, group, ctx.key, payload.text, payload.to, groupLimit(ctx, group), groupNote, now, {
        agentConnectionId: ctx.connection.id, requestedBy: ctx.connection.name, idempotencyKey: draftId,
      });
      if (sent.kind === 'error') return sent;
      const result: StoredOutcome = { kind: 'group', ids: sent.messageIds, group: group.name };
      deps.drafts.markSent(draftId, result, now);
      return result;
    });
  } catch (e) {
    refund();
    throw e;
  }
  if (outcome.kind === 'error') {
    refund();
    note('error', { reason: `${label}: ${outcome.detail}` });
    const summary = outcome.code === 'invalid_phone' ? 'nieprawidłowy numer odbiorcy' : outcome.detail;
    deps.notifier?.notify('integration_error', `integration:${ctx.integration.id}`, `${ctx.integration.name}: ${label}: ${summary}`, now);
    throw new AgentError(outcome.code, outcome.detail);
  }
  // Wysyłka jest już w kolejce, dlatego błąd zapisu wpisu nie może zamienić wyniku w błąd.
  try {
    if (outcome.kind === 'package') {
      const reason = `Rozsyłka z terminem ${warsawShort(payload.startAt!)}, ${recipientsWord(count)}`;
      groupNote('sent', { reason, packageId: outcome.id });
      note('sent', { reason: `${label}, ${recipientsWord(count)}, termin ${warsawShort(payload.startAt!)}`, packageId: outcome.id });
    } else {
      note('sent', { reason: `${label}, ${recipientsWord(count)}`, ...(outcome.kind === 'group' ? { messageId: outcome.ids[0]! } : {}) });
    }
  } catch (error) {
    deps.log?.error('integracja.dziennik_blad', { integrationId: ctx.integration.id, error });
  }
  return asOutcome(outcome, false);
}

/** Porównanie klucza potwierdzenia ze skrótem w stałym czasie. */
export function confirmMatches(hash: string, confirm: string | undefined): boolean {
  if (confirm === undefined) return false;
  const given = Buffer.from(hashSecret(confirm), 'hex');
  const stored = Buffer.from(hash, 'hex');
  return given.length === stored.length && timingSafeEqual(given, stored);
}

/**
 * Wysyłka szkicu: wychodzi dokładnie to, co człowiek widział w podglądzie. Szkic wysłany zwraca zapisany wynik
 * bez ochrony przed burzą i bez ponownej wysyłki. Każda wysyłka przechodzi przez potok integracji agenta:
 * połączenie i zakres sprawdzone ponownie, ochrona przed burzą, limit części, dziennik z nazwą połączenia.
 */
export function sendDraft(deps: AgentDeps, ctx: ConnectionContext, draftId: string, now: Date, confirm?: string): SendOutcome {
  const draft = deps.drafts.get(draftId, ctx.connection.id);
  if (!draft) throw new AgentError('draft_unknown', 'Szkic nie istnieje albo należy do innego połączenia. Przygotuj wysyłkę ponownie.');
  if (draft.confirmHash !== null && !confirmMatches(draft.confirmHash, confirm)) {
    throw new AgentError('confirm_required', 'Wysyłkę zatwierdza przycisk w widoku bramki.');
  }
  // Wysyłkę z pliku zatwierdza wyłącznie przycisk w widoku przez send_file_sms.
  if (draft.kind === 'file') throw new AgentError('draft_kind', 'Szkic jest wysyłką z pliku, którą zatwierdza przycisk w widoku bramki.');
  if (draft.sentAt !== null) return asOutcome(draft.result as StoredOutcome, true);
  if (Date.parse(draft.expiresAt) <= now.getTime()) {
    throw new AgentError('draft_expired', `Podgląd wygasł po 30 minutach. Przygotuj ${draft.kind === 'reply' ? 'odpowiedź' : 'SMS'} ponownie.`);
  }

  const resolved = deps.connections.resolve(ctx.connection.id, now);
  if (!resolved.ok) {
    throw new AgentError('unavailable', `Połączenie jest chwilowo niedostępne: ${resolved.reason}. Dostęp przywraca administrator bramki.`);
  }
  const fresh = resolved.ctx;
  const scope: AgentScope = draft.kind === 'reply' ? 'reply' : draft.kind === 'group' ? 'send_group' : 'send';
  if (!fresh.scopes.has(scope)) throw scopeError(scope);

  const integration = fresh.integration;
  const config = integration.config;
  const stored = integration.storePayloads === 1 ? payloadForLog(draft.payload) : null;
  const note: Noter = (result, extra = {}) => {
    deps.integrationEvents.record({
      integrationId: integration.id, at: now, result, sourceIp: `MCP · ${fresh.connection.name}`, payload: stored, logLimit: config.eventLogLimit, ...extra,
    });
  };
  if (draft.kind === 'group') return sendGroup(deps, fresh, draft.id, draft.payload as GroupDraftPayload, note, now);

  const sms = draft.kind === 'sms' ? draft.payload as SmsDraftPayload : null;
  const reply = draft.kind === 'reply' ? draft.payload as ReplyDraftPayload : null;
  const count = sms ? sms.to.length : 1;
  const label = sms ? 'Wyślij SMS' : `Odpowiedź na ${reply!.inboundId}`;
  const subject = `integration:${integration.id}`;
  const fail: (e: unknown) => never = (e) => {
    if (e instanceof ApiError || e instanceof AgentError) {
      note('error', { reason: `${label}: ${e.message}` });
      // Numer odbiorcy jest daną osobową, dlatego mail do administratora go nie zawiera. Zmiana ustawień od podglądu
      // nie jest awarią, ponieważ wynika z działania administratora.
      const summary = e.code === 'invalid_phone' ? 'nieprawidłowy numer odbiorcy' : e.message;
      if (e.code !== 'draft_stale') deps.notifier?.notify('integration_error', subject, `${integration.name}: ${label}: ${summary}`, now);
    }
    throw e;
  };

  // Wychodzi dokładnie to, co człowiek widział: treść po skróceniu i limicie części oraz numer usługi bez nadpisu.
  let shaped: Shaped;
  try {
    shaped = sms ? shape(deps, fresh, sms.text, sms.links, sms.encoding, sms.route) : shape(deps, fresh, reply!.text, {}, 'auto', 'messages');
    const shown = sms ? sms.shown : reply!.shown;
    const orig = sms ? sms.orig : reply!.orig;
    if ((shown !== undefined && shaped.prepared.text !== shown) || (orig === null && senderOptions(deps, fresh).orig !== null)) {
      throw new AgentError('draft_stale', `Ustawienia wysyłki zmieniły się od chwili podglądu. Przygotuj ${sms ? 'SMS' : 'odpowiedź'} ponownie.`);
    }
    if (sms?.startAt !== undefined && Date.parse(sms.startAt) <= now.getTime()) {
      throw new AgentError('draft_stale', 'Termin rozsyłki minął od chwili podglądu. Przygotuj SMS ponownie z nowym terminem.');
    }
  } catch (e) {
    fail(e);
  }
  throttleAgent(deps, fresh, count, note, now);

  const via = {
    integrationId: integration.id, agentConnectionId: fresh.connection.id, requestedBy: fresh.connection.name,
    campaignFallback: integration.name, idempotencyKey: draft.id, maxParts: agentLimit(fresh).maxParts,
  };
  const truncated = shaped.truncated;
  let outcome: StoredOutcome;
  try {
    // Wysyłka i oznaczenie szkicu w jednej transakcji: szkic bez wyniku nigdy nie zostaje po przyjętej wysyłce.
    outcome = deps.messages.transaction((): StoredOutcome => {
      let result: StoredOutcome;
      if (sms) {
        const orig = sms.orig === null ? {} : { orig: sms.orig };
        if (sms.route === 'package') {
          const pkg = submitPackage(deps, fresh.auth, {
            recipients: sms.to.map((to, i) => ({ to, ...(sms.clientIds?.[i] ? { clientId: sms.clientIds[i] } : {}) })),
            defaultText: sms.text, deliveryReport: true, encoding: sms.encoding, links: sms.links,
            prepared: { defaultText: shaped.prepared, recipients: [] }, serviceId: sms.serviceId, ...orig, ...via,
            ...(sms.startAt === undefined ? {} : { startAt: sms.startAt }),
          }, now);
          result = { kind: 'package', id: pkg.id, recipients: pkg.recipients, schedule: scheduleOfAccepted(pkg) };
        } else {
          const sent = submitMessages(deps, fresh.auth, {
            to: sms.to, text: sms.text, prepared: shaped.prepared, links: sms.links, encoding: sms.encoding, serviceId: sms.serviceId, ...orig, ...via,
          }, now);
          result = { kind: 'messages', ids: sent.map((m) => m.id) };
        }
      } else {
        const r = reply!;
        const sent = submitMessages(deps, fresh.auth, {
          to: [r.to], text: r.text, prepared: shaped.prepared, links: {}, serviceId: r.serviceId, inReplyTo: r.inboundId,
          ...(r.orig === null ? {} : { orig: r.orig }), ...via,
        }, now);
        result = { kind: 'messages', ids: sent.map((m) => m.id) };
      }
      deps.drafts.markSent(draft.id, result, now);
      return result;
    });
  } catch (e) {
    // Wysyłka, która nie wyszła, zwraca miejsce w oknie ochrony.
    deps.guards.refund(integration.id, count);
    fail(e);
  }

  // Wysyłka jest już w kolejce, dlatego błąd zapisu wpisu nie może zamienić wyniku w błąd.
  try {
    const term = sms?.startAt === undefined ? '' : `, termin ${warsawShort(sms.startAt)}`;
    const reason = sms ? `${label}, ${recipientsWord(count)}${term}` : label;
    note('sent', {
      reason: truncated ? `${reason}; skrócono do ${agentLimit(fresh).maxParts} części` : reason,
      ...(outcome.kind === 'package' ? { packageId: outcome.id } : { messageId: outcome.ids[0]! }),
    });
  } catch (error) {
    deps.log?.error('integracja.dziennik_blad', { integrationId: integration.id, error });
  }
  return asOutcome(outcome, false);
}

/** Termin przyjętej rozsyłki z odpowiedzi `submitPackage`; chwila przekazania istnieje wyłącznie w stanie `scheduled`. */
export function scheduleOfAccepted(pkg: { startAt?: string; handoverAt?: string }): Schedule | null {
  return pkg.startAt !== undefined && pkg.handoverAt !== undefined ? { startAt: pkg.startAt, handoverAt: pkg.handoverAt } : null;
}
