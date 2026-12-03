import { OUTBOUND_EVENTS, defaultInboundConfig, defaultOutboundConfig, type InboundConfig, type IntegrationConfig, type IntegrationKind, type MailInConfig, type OutboundConfig, type GroupMember, type AgentConfig, type PowerAutomateConfig, type SmsGroupConfig } from '../../integrations/config.ts';
import { SYSTEM_CONFIRM_NOTE } from '../../integrations/group/confirm.ts';
import { RULE_OPS, ruleOpLabel, type RuleOp } from '../../integrations/conditions.ts';
import { safeUrl } from '../../integrations/enrich.ts';
import { plural } from '../../text/plural.ts';
import type { Preset } from '../../integrations/presets/index.ts';
import type { EventResult, IntegrationEventRow } from '../../store/integration-events.ts';
import type { BrokenIntegration, IntegrationRow } from '../../store/integrations.ts';
import type { MailInState } from '../../store/mail-in.ts';
import { problemUrl } from '../../docs-links.ts';
import { warsawStamp } from '../../time/warsaw.ts';
import { powerAutomatePanel } from './power-automate.ts';
import { gatewayAddressPanel, gatewayAddressWarning, scopesWords } from './agent.ts';
import { connectionsSection, type ConnectionListItem } from './agent-connections.ts';
import { esc } from './layout.ts';
import { apiAddressPanel, fullUrl } from './settings.ts';
import { PREFIX_RELEASED_REASON } from '../../integrations/group/prefix.ts';

export interface IntegrationView {
  row: IntegrationRow;
  keyName: string;
  accountName: string;
  presetName: string;
  counts: { sent: number; errors: number };
  /**
   * Błędy z ostatniej doby po ostatniej zmianie integracji w panelu (zapis, włączenie, wyłączenie). Wyznaczają stan
   * „błąd”: poprawa w formularzu zdejmuje go od razu, a licznik `counts.errors` nadal obejmuje całą dobę.
   */
  openErrors: number;
  lastEvent: IntegrationEventRow | null;
  /** Stan skrzynki pocztowej; null dla webhooków i skrzynki bez stanu. */
  mailbox: MailInState | null;
  /** Aktywne połączenia integracji agenta; null dla pozostałych rodzajów. */
  activeConnections: number | null;
  /** Grupa SMS z problemem prefiksu (1.15): przyczyna; brak albo null, gdy grupa działa albo to inny rodzaj. */
  prefixProblem?: string | null;
  /** Chwila rysowania: do słów „2 min temu”. */
  now: Date;
}

export interface IntegrationsFilter { kind: 'in' | 'out' | 'mail' | 'grupa' | null; keyId: number | null }

/** Klucz do wyboru w formularzu: czynne klucze z usługami i nadpisami, po których wybiera się usługę i nadawcę. */
export interface KeyOption { id: number; name: string; accountName: string; serviceIds: string[]; origs: string[] }

const KIND_LABEL: Record<IntegrationKind, string> = { webhook_in: 'do SMS', webhook_out: 'z SMS-a', mail_in: 'z poczty', sms_group: 'do grupy', power_automate: 'do SMS', agent: 'do SMS' };
export const kindLabel = (kind: IntegrationKind): string => KIND_LABEL[kind];

const RESULT_LABELS: Record<EventResult, string> = {
  sent: 'wysłano', skipped: 'pominięto', rejected: 'odrzucono', throttled: 'limit', error: 'błąd',
  delivered: 'dostarczono', undelivered: 'niedostarczone', duplicate: 'duplikat',
};
export const resultLabel = (result: EventResult): string => RESULT_LABELS[result];

export function resultTone(result: EventResult): 'ok' | 'wait' | 'fail' {
  if (result === 'sent' || result === 'delivered') return 'ok';
  if (result === 'skipped' || result === 'duplicate') return 'wait';
  return 'fail';
}

export const resultBadge = (result: EventResult): string =>
  `<span class="st"><span class="dot dot-${resultTone(result)}"></span>${esc(resultLabel(result))}</span>`;

/** Ścieżka adresu wejściowego; host to adres API bramki, którego panel nie zna. */
export const hookPath = (hookId: string): string => `/hooks/${hookId}`;

const EVENT_LABELS: Record<(typeof OUTBOUND_EVENTS)[number], string> = {
  'message.received': 'odebrany SMS', 'message.sent': 'przyjęty do wysyłki', 'message.delivered': 'doręczony', 'message.failed': 'niedoręczony',
  'link.opened': 'link otwarty',
};

/** „12 s temu”, „3 min temu”, „2 h temu”, „3 dni temu”. */
export function agoWords(iso: string, now: Date): string {
  const s = Math.max(0, Math.round((now.getTime() - Date.parse(iso)) / 1000));
  if (s < 60) return `${s} s temu`;
  if (s < 3600) return `${Math.round(s / 60)} min temu`;
  if (s < 86_400) return `${Math.round(s / 3600)} h temu`;
  return `${Math.round(s / 86_400)} dni temu`;
}

const MAILBOX_ERROR_WORDS = {
  auth: 'logowanie odrzucone', network: 'serwer nie odpowiada', folder: 'folder niedostępny', other: 'błąd odpytania',
  account: 'konto Microsoft 365 wymaga logowania',
} as const;

/** Stan skrzynki słowami: wyłączona, błąd od godziny, sprawdzono N temu, czeka na pierwsze sprawdzenie. */
function mailboxStateCell(v: IntegrationView): string {
  if (v.row.enabled === 0) return '<span class="st"><span class="dot dot-dim"></span>wyłączona</span>';
  const m = v.mailbox;
  if (m && m.error !== null) return `<span class="st"><span class="dot dot-fail"></span>błąd od ${esc(warsawStamp(m.errorSince ?? m.lastPollAt ?? v.now.toISOString()).slice(11, 16))}</span>`;
  if (m && m.lastOkAt !== null) return `<span class="st"><span class="dot dot-ok"></span>sprawdzono ${esc(agoWords(m.lastOkAt, v.now))}</span>`;
  return '<span class="st"><span class="dot dot-wait"></span>czeka na pierwsze sprawdzenie</span>';
}

/**
 * Przyczyna problemu prefiksu pod stanem na liście. Stan „błąd konfiguracji” ma też grupa wyłączona, dlatego dopisek
 * odróżnia ją od włączonej grupy, która po aktualizacji przestała działać i wymaga pilnej poprawy.
 */
const prefixProblemNote = (v: IntegrationView): string => `${v.prefixProblem}${v.row.enabled === 0 ? ', grupa wyłączona' : ''}`;

function stateCell(v: IntegrationView): string {
  if (v.prefixProblem) return BROKEN_STATE;
  if (v.row.kind === 'mail_in') return mailboxStateCell(v);
  if (v.row.enabled === 0) return '<span class="st"><span class="dot dot-dim"></span>wyłączona</span>';
  if (v.openErrors > 0) return '<span class="st"><span class="dot dot-fail"></span>błąd</span>';
  return '<span class="st"><span class="dot dot-ok"></span>włączona</span>';
}

function filterLink(f: IntegrationsFilter, patch: Partial<IntegrationsFilter>): string {
  const kind = patch.kind === undefined ? f.kind : patch.kind;
  const keyId = patch.keyId === undefined ? f.keyId : patch.keyId;
  const p = new URLSearchParams();
  if (kind !== null) p.set('rodzaj', kind);
  if (keyId !== null) p.set('klucz', String(keyId));
  const q = p.toString();
  return q === '' ? '/integracje' : `/integracje?${q}`;
}

/** Ramka z adresem wejściowym pokazywana po utworzeniu albo wymianie adresu; z instrukcją, gdy to nowa integracja. */
export interface CreatedHook { name: string; hookId: string; appField?: string; guide?: string; presetName?: string }

export function hookReveal(created: CreatedHook, apiUrl: string | null, appField = created.appField): string {
  const where = appField ? `Adres należy wkleić ${esc(appField)}.` : 'Adres należy wkleić w aplikacji jako cel żądań POST.';
  const guide = created.guide === undefined || created.guide === '' ? '' : `<div style="padding: 0 16px 16px;">
        <div class="lab" style="margin-bottom: 6px;">Krok po kroku: ${esc(created.presetName ?? 'aplikacja')}</div>
        <div class="guide" style="font-size: 12.5px; line-height: 1.55;">${guideHtml(created.guide)}</div>
      </div>`;
  const note = apiUrl === null
    ? `Wyświetlana jest sama ścieżka, ponieważ adres bramki nie został jeszcze podany. Po jego wpisaniu w panelu „Adres bramki dla aplikacji” (ekran Klucze API) w tym miejscu pojawi się pełny adres.
        Do tego czasu ścieżkę należy dopisać do adresu, pod którym aplikacja widzi API bramki, np. https://sms.firma.pl${esc(hookPath(created.hookId))}.`
    : where;
  return `<div class="reveal">
      <div class="reveal-h"><div class="lab" style="color: var(--signal);">Adres wejściowy - „${esc(created.name)}”</div></div>
      <div class="keyline">
        <div class="keybox" id="hook-path">${esc(fullUrl(apiUrl, hookPath(created.hookId)))}</div>
        <button class="btn btn-s" type="button" data-copy="#hook-path">Kopiuj</button>
      </div>
      <div style="padding: 0 16px 16px; font-size: 12.5px; line-height: 1.5;">${note} Wygenerowanie nowego adresu unieważnia ten natychmiast.</div>
      ${guide}
    </div>`;
}

/** Integracja z konfiguracją, która nie przechodzi sprawdzenia, w liście i w szczegółach. */
export interface BrokenView {
  broken: BrokenIntegration;
  keyName: string;
  accountName: string;
  presetName: string;
  lastEvent: IntegrationEventRow | null;
}

export const BROKEN_WARNING = 'Konfiguracja tej integracji nie przechodzi sprawdzenia, dlatego bramka jej nie uruchamia. '
  + 'Taka konfiguracja powstaje po zmianie bazy poza panelem albo po powrocie z nowszej wersji bramki. Integrację można wyłączyć albo usunąć.';

/** Komórka „Ostatnie zdarzenie” listy integracji: czas i wynik albo „brak zdarzeń”. */
const lastEventCell = (e: IntegrationEventRow | null): string => e === null ? '<span class="dim">brak zdarzeń</span>'
  : `<span class="m dim">${esc(warsawStamp(e.at))}</span> ${resultBadge(e.result)}`;

const BROKEN_STATE = '<span class="st"><span class="dot dot-fail"></span>błąd konfiguracji</span>';

/**
 * Ostrzeżenie na stronie grupy z problemem prefiksu (1.15), z przyczyną. Formularz zostawia wyłączoną grupę wyłączoną,
 * dlatego ostrzeżenie wyłączonej grupy nie obiecuje działania po samym zapisie. Przy prefiksie zwolnionym wystarczy
 * zapis formularza z dotychczasowym prefiksem.
 */
export function prefixWarning(reason: string, enabled: boolean): string {
  if (reason === PREFIX_RELEASED_REASON) {
    return `Bramka nie uruchamia tej grupy do chwili jej ponownego zapisu. Przyczyną jest „${reason}”. `
      + 'Ten prefiks zachowała wcześniej inna grupa, która została usunięta albo zmieniła prefiks. '
      + (enabled ? 'Grupa zacznie działać po zapisie w formularzu grupy' : 'Po zapisie w formularzu grupę można włączyć')
      + ', a dotychczasowy prefiks może pozostać bez zmian.';
  }
  return `Bramka nie uruchamia tej grupy do chwili poprawienia prefiksu. Przyczyną jest „${reason}”. `
    + 'Od wersji 1.15 prefiks jest obowiązkowy i musi być unikalny w bramce. '
    + (enabled ? 'Grupa zacznie działać po zapisie poprawnego prefiksu w formularzu grupy.' : 'Po zapisie poprawnego prefiksu w formularzu grupę można włączyć.');
}

function brokenRow(v: BrokenView): string {
  const b = v.broken;
  return `<tr>
      <td>
        <strong><a href="/integracje/${esc(b.id)}">${esc(b.name)}</a></strong>
        <div class="dim" style="font-size: 11.5px; margin-top: 2px;">${esc(v.presetName)}</div>
      </td>
      <td><span class="tag">${esc(kindLabel(b.kind))}</span></td>
      <td>${esc(v.keyName)} <span class="dim">· ${esc(v.accountName)}</span></td>
      <td>${BROKEN_STATE}</td>
      <td class="nw">${lastEventCell(v.lastEvent)}</td>
      <td class="m dim">-</td>
      <td class="row-actions"><a href="/integracje/${esc(b.id)}">Otwórz</a></td>
    </tr>`;
}

/** Szczegóły integracji, której konfiguracja nie przechodzi sprawdzenia: wyjaśnienie, wyłączenie i usunięcie, bez edycji. */
export function brokenIntegrationPage(v: BrokenView, pendingPackages: number, events: IntegrationEventRow[]): string {
  const b = v.broken;
  const toggle = b.enabled === 1
    ? `<form method="post" action="/integracje/${esc(b.id)}/wylacz" style="display: inline;"><button class="btn btn-s" type="submit">Wyłącz</button></form>`
    : '';
  return `<div class="head">
    <div>
      <div class="crumb"><a href="/integracje">Integracje</a> / szczegóły</div>
      <h1 class="h1">${esc(b.name)}</h1>
      <p class="sub"><span class="tag">${esc(kindLabel(b.kind))}</span> ${esc(v.presetName)} · klucz ${esc(v.keyName)} · ${BROKEN_STATE}</p>
    </div>
    <div class="bar">
      ${toggle}
      <form method="post" action="/integracje/${esc(b.id)}/usun" style="display: inline;"
        data-confirm="Usunąć integrację „${esc(b.name)}”? Dziennik zostanie usunięty razem z nią.${pendingNotice(pendingPackages)}" data-confirm-ok="Usuń">
        <button class="btn btn-s" type="submit">Usuń</button></form>
    </div>
  </div>
  <div class="scroll">
    <div class="warn">${esc(BROKEN_WARNING)} <a href="${esc(problemUrl('blad-konfiguracji-integracji'))}" target="_blank" rel="noopener noreferrer">Opis w dokumentacji</a></div>
    ${logPanel(b, events.map((row) => ({ row, retryable: false })), '', false)}
  </div>`;
}

export function integrationsPage(views: IntegrationView[], filter: IntegrationsFilter, keys: Array<{ id: number; name: string }>,
                                 created: CreatedHook | null = null, apiUrl: string | null = null, broken: BrokenView[] = []): string {
  const kinds: Array<{ key: IntegrationsFilter['kind']; label: string }> = [
    { key: null, label: 'Wszystkie' }, { key: 'in', label: 'Do SMS' }, { key: 'out', label: 'Z SMS-a' }, { key: 'mail', label: 'Z poczty' }, { key: 'grupa', label: 'Do grupy' },
  ];
  const tabs = kinds.map((k) => `<a href="${filterLink(filter, { kind: k.key })}"${k.key === filter.kind ? ' class="on"' : ''}>${esc(k.label)}</a>`).join('');
  const keyOptions = ['<option value="">wszystkie klucze</option>', ...keys.map((k) =>
    `<option value="${esc(k.id)}"${filter.keyId === k.id ? ' selected' : ''}>${esc(k.name)}</option>`)].join('');

  const rows = views.length + broken.length === 0
    ? '<tr><td class="dim" colspan="7">Brak integracji pasujących do filtrów.</td></tr>'
    : broken.map(brokenRow).join('') + views.map((v) => `<tr${v.row.enabled === 0 ? ' class="revoked"' : ''}>
      <td>
        <strong><a href="/integracje/${esc(v.row.id)}">${esc(v.row.name)}</a></strong>
        <div class="dim" style="font-size: 11.5px; margin-top: 2px;">${esc(v.presetName)}</div>
        ${v.activeConnections === null ? '' : `<div style="margin-top: 4px;"><span class="tag" style="white-space: nowrap;">${esc(countForms(v.activeConnections, 'aktywne połączenie', 'aktywne połączenia', 'aktywnych połączeń'))}</span></div>`}
      </td>
      <td><span class="tag">${esc(kindLabel(v.row.kind))}</span></td>
      <td>${esc(v.keyName)} <span class="dim">· ${esc(v.accountName)}</span></td>
      <td>${stateCell(v)}${v.prefixProblem ? `<div class="dim" style="font-size: 11.5px; margin-top: 2px;">${esc(prefixProblemNote(v))}</div>` : ''}</td>
      <td class="nw">${lastEventCell(v.lastEvent)}</td>
      <td class="m">${esc(v.counts.sent)} / <span class="${v.counts.errors > 0 ? 'fail' : 'dim'}">${esc(v.counts.errors)}</span></td>
      <td class="row-actions"><a href="/integracje/${esc(v.row.id)}">Otwórz</a> <a href="/integracje/${esc(v.row.id)}/edytuj">Edytuj</a></td>
    </tr>`).join('');

  return `<div class="head">
    <div>
      <h1 class="h1">Integracje</h1>
      <p class="sub">Aplikacje i skrzynki pocztowe, z których pochodzą SMS-y, oraz aplikacje, do których trafiają odebrane SMS-y i statusy</p>
    </div>
    <a class="btn btn-p" href="/integracje/nowa">Dodaj integrację</a>
  </div>
  <div class="scroll">
    ${created === null ? '' : hookReveal(created, apiUrl)}
    ${apiUrl === null && views.length > 0 ? apiAddressPanel(null, filterLink(filter, {})) : ''}
    <form method="get" action="/integracje" class="bar" style="gap: 8px; margin-bottom: 12px;">
      <div class="seg">${tabs}</div>
      ${filter.kind === null ? '' : `<input type="hidden" name="rodzaj" value="${esc(filter.kind)}">`}
      <select class="inp" name="klucz">${keyOptions}</select>
      <button class="btn btn-s" type="submit">Filtruj</button>
    </form>
    <div class="panel">
      <div class="panel-h">
        <div class="lab">Integracje</div>
        <div class="m dim">${esc(views.length + broken.length)}</div>
      </div>
      <table>
        <tr>
          <th style="width: 220px;">Nazwa</th>
          <th style="width: 90px;">Kierunek</th>
          <th style="width: 200px;">Klucz · konto</th>
          <th style="width: 110px;">Stan</th>
          <th style="width: 260px;">Ostatnie zdarzenie</th>
          <th style="width: 120px;">24 h: wysłane / błędy</th>
          <th></th>
        </tr>
        ${rows}
      </table>
    </div>
  </div>`;
}

/** Krok pierwszy: kierunek. Bez niego nie wiadomo, które ustawienia pokazać. */
export function chooseKindPage(): string {
  return `<div class="head">
    <div>
      <div class="crumb"><a href="/integracje">Integracje</a> / nowa</div>
      <h1 class="h1">Nowa integracja</h1>
      <p class="sub">Kierunek przepływu wiadomości</p>
    </div>
  </div>
  <div class="scroll">
    <div class="tiles" style="grid-template-columns: repeat(2, minmax(0, 1fr)); max-width: 980px;">
      <a class="tile" href="/integracje/nowa?rodzaj=webhook_in">
        <div class="lab">Do SMS</div>
        <div style="font-size: 15px; font-weight: 600; margin-top: 6px;">Aplikacja wysyła SMS</div>
        <div class="d">Aplikacja wywołuje adres wejściowy bramki we własnym formacie, np. Uptime Kuma, Grafana, Zabbix, helpdesk, automat</div>
      </a>
      <a class="tile" href="/integracje/nowa?rodzaj=webhook_out">
        <div class="lab">Z SMS-a</div>
        <div style="font-size: 15px; font-weight: 600; margin-top: 6px;">SMS albo status trafia do aplikacji</div>
        <div class="d">Odebrany SMS albo status wysyłki jest przekazywany do aplikacji w jej formacie, np. helpdesk, ntfy, własny skrypt</div>
      </a>
      <a class="tile" href="/integracje/nowa?rodzaj=mail_in">
        <div class="lab">Z poczty</div>
        <div style="font-size: 15px; font-weight: 600; margin-top: 6px;">Mail trafia na telefon jako SMS</div>
        <div class="d">Bramka odczytuje skrzynkę IMAP i wysyła SMS-y na podstawie wiadomości od dozwolonych nadawców: alarm z UPS-a, raport z NAS-a, wiadomość pracownika</div>
      </a>
      <a class="tile" href="/integracje/nowa?rodzaj=sms_group">
        <div class="lab">Do grupy</div>
        <div style="font-size: 15px; font-weight: 600; margin-top: 6px;">SMS do grupy</div>
        <div class="d">Uprawniony numer wysyła SMS na numer bramki, a bramka rozsyła treść do stałej listy numerów: ekipa serwisowa, brygada, zespół handlowy</div>
      </a>
    </div>
  </div>`;
}

/** Krok drugi: gotowe ustawienie; „Własne” ma być ostatnie - lista `presetsFor` już tak je układa. */
export function choosePresetPage(kind: IntegrationKind, presets: Preset[]): string {
  // Kafelek innego rodzaju (Power Automate w katalogu „do SMS”) prowadzi do formularza swojego rodzaju.
  const tiles = presets.map((p) => `<a class="tile" href="/integracje/nowa?rodzaj=${esc(p.kinds.includes(kind) ? kind : p.kinds[0]!)}&amp;ustawienie=${esc(p.id)}">
        <div style="font-size: 15px; font-weight: 600;">${esc(p.name)}</div>
        <div class="d">${esc(p.blurb)}</div>
      </a>`).join('');
  const mail = kind === 'mail_in';
  return `<div class="head">
    <div>
      <div class="crumb"><a href="/integracje">Integracje</a> / <a href="/integracje/nowa">nowa</a> / ${esc(kindLabel(kind))}</div>
      <h1 class="h1">${mail ? 'Gdzie znajduje się skrzynka?' : 'Z jaką aplikacją?'}</h1>
      <p class="sub">${mail ? 'Ustawienie uzupełnia serwer i port. Dane logowania i listę nadawców podaje się w formularzu' : 'Ustawienie wypełnia formularz. Każdą wartość można później zmienić'}</p>
    </div>
  </div>
  <div class="scroll">
    <div class="tiles" style="grid-template-columns: repeat(2, minmax(0, 1fr)); max-width: 980px;">${tiles}</div>
  </div>`;
}

// --- formularz ---------------------------------------------------------------------------

export interface RuleValues { path: string; op: string; value: string }
export interface HeaderValues { name: string; value: string; secret: boolean }
export interface FormFieldValues { name: string; template: string }

/** Pola formularza w postaci tekstowej - tak przychodzą z przeglądarki i tak wracają po błędzie. */
export interface IntegrationFormValues {
  name: string; apiKeyId: string; serviceId: string; orig: string; enabled: boolean; preset: string;
  storePayloads: boolean; throttleLimit: string; throttleWindow: string; eventLogLimit: string;
  conditionMode: 'builder' | 'liquid'; rules: RuleValues[]; conditionExpr: string;
  authHeaderName: string; authHeaderValue: string; authBasicUser: string; authBasicPass: string;
  authPayloadPath: string; authPayloadValue: string; sources: string;
  enrichUrl: string; enrichToken: string; enrichOnError: 'error' | 'skip';
  toPath: string; toFallback: string; invalidRecipient: 'error' | 'skip'; ticketRefPath: string; eventIdPath: string;
  textMode: 'path' | 'liquid'; textPath: string; textTemplate: string; maxParts: string; overflow: 'truncate' | 'reject';
  events: string[]; url: string; method: string; headers: HeaderValues[]; bodyMode: 'json' | 'form' | 'text';
  bodyTemplate: string; formFields: FormFieldValues[]; responseRefPath: string; sign: boolean;
  /** Próbka ładunku do „Sprawdź szablon” (JSON). */
  sample: string;
}

/** Nazwy sekretów integracji przychodzącej - stałe, bo formularz ma po jednym polu na każdy. */
export const INBOUND_TOKEN_REF = 'token';
export const INBOUND_BASIC_REF = 'basicPass';
export const INBOUND_PAYLOAD_REF = 'payloadToken';
/** Kod autoryzacyjny API aplikacji, którą bramka dopytuje o brakujące pole. */
export const INBOUND_ENRICH_REF = 'enrichToken';

/** Przykładowe zdarzenie wychodzące - próbka dla integracji z SMS-a, gdy nie ma przechowanego ładunku. */
export const OUTBOUND_SAMPLE = {
  event: 'message.received', id: 'in_01J8Z3M9K2QW4E7R', serviceId: '24138', from: '48601000001', to: '7968', kind: 'text',
  text: 'Pomocy, nie działa', receivedAt: '2026-09-02T10:00:00.000Z', relatedMessageId: null,
};

export function configToValues(kind: IntegrationKind, config: IntegrationConfig, base: Pick<IntegrationFormValues, 'name' | 'apiKeyId' | 'serviceId' | 'orig' | 'enabled' | 'preset' | 'storePayloads' | 'sample'>): IntegrationFormValues {
  const inbound = kind === 'webhook_in' ? config as InboundConfig : defaultInboundConfig();
  const outbound = kind === 'webhook_out' ? config as OutboundConfig : defaultOutboundConfig();
  const condition = 'condition' in config ? config.condition : inbound.condition;
  return {
    ...base,
    throttleLimit: String(config.throttle.limit), throttleWindow: String(config.throttle.windowMinutes), eventLogLimit: String(config.eventLogLimit),
    conditionMode: condition.mode,
    rules: condition.mode === 'builder' ? condition.rules.map((r) => ({ path: r.path, op: r.op, value: r.value })) : [],
    conditionExpr: condition.mode === 'liquid' ? condition.expr : '',
    authHeaderName: inbound.auth.header?.name ?? '', authHeaderValue: '', authBasicUser: inbound.auth.basic?.user ?? '', authBasicPass: '',
    authPayloadPath: inbound.auth.payload?.path ?? '', authPayloadValue: '',
    sources: inbound.auth.sources.join('\n'),
    enrichUrl: inbound.enrich?.url ?? '', enrichToken: '', enrichOnError: inbound.enrich?.onError ?? 'error',
    toPath: inbound.to.path ?? '', toFallback: inbound.to.fallback.join('\n'), invalidRecipient: inbound.invalidRecipient,
    ticketRefPath: inbound.ticketRefPath ?? '', eventIdPath: inbound.eventIdPath ?? '',
    textMode: inbound.text.mode, textPath: inbound.text.mode === 'path' ? inbound.text.path : '',
    textTemplate: inbound.text.mode === 'liquid' ? inbound.text.template : '', maxParts: String(inbound.maxParts), overflow: inbound.overflow,
    events: [...outbound.events], url: outbound.url, method: outbound.method,
    headers: outbound.headers.map((h) => ({ name: h.name, value: h.valueRef === undefined ? h.value ?? '' : '', secret: h.valueRef !== undefined })),
    bodyMode: outbound.body.mode, bodyTemplate: outbound.body.mode === 'form' ? '' : outbound.body.template,
    formFields: outbound.body.mode === 'form' ? outbound.body.fields.map((f) => ({ name: f.name, template: f.template })) : [],
    responseRefPath: outbound.responseRefPath ?? '', sign: outbound.sign,
  };
}

export const prettyJson = (value: unknown): string => JSON.stringify(value, null, 2);

/** Wartości początkowe z ustawienia: domyślna konfiguracja rodzaju przykryta polami ustawienia. */
export function valuesFromPreset(kind: IntegrationKind, preset: Preset): IntegrationFormValues {
  const config: IntegrationConfig = kind === 'webhook_in'
    ? { ...defaultInboundConfig(), ...preset.inbound }
    : { ...defaultOutboundConfig(), ...preset.outbound };
  // Adres gotowego ustawienia bywa niepełny: Slack, Teamsy oraz Bitrix24 mają w nim wielokropek
  // w miejscu klucza webhooka. Taki adres zostawiamy pusty, żeby administrator zobaczył
  // podpowiedź z przykładem zamiast wartości, której i tak nie da się zapisać.
  if (kind === 'webhook_out' && 'url' in config && config.url.includes('…')) config.url = '';
  const sample = kind === 'webhook_in' ? preset.sample ?? {} : OUTBOUND_SAMPLE;
  return configToValues(kind, config, {
    name: preset.id === 'custom' ? '' : preset.name, apiKeyId: '', serviceId: '', orig: '', enabled: true, preset: preset.id,
    storePayloads: false, sample: prettyJson(sample),
  });
}

export function valuesOf(row: IntegrationRow, sample: string | null): IntegrationFormValues {
  return configToValues(row.kind, row.config, {
    name: row.name, apiKeyId: String(row.apiKeyId), serviceId: row.serviceId ?? '', orig: row.orig ?? '', enabled: row.enabled === 1,
    preset: row.preset, storePayloads: row.storePayloads === 1,
    sample: sample ?? prettyJson(row.kind === 'webhook_in' ? {} : OUTBOUND_SAMPLE),
  });
}

/** Wynik „Sprawdź szablon”: przychodząca ma odbiorców i treść, wychodząca nagłówki i body. */
export interface FormPreview {
  matches: boolean; error: string | null;
  recipients?: string[]; text?: string; parts?: number;
  /** Odbiorca wyjdzie z wątku: nadawca odebranego SMS-a dopasowanego po identyfikatorze zgłoszenia. */
  threadRecipient?: boolean;
  /** Podgląd użył przykładowej odpowiedzi zapytania uzupełniającego, bo aplikacji nie pyta. */
  enriched?: 'z-probka' | 'bez-probki';
  headers?: Record<string, string>; body?: string;
}

export interface FormContext {
  kind: IntegrationKind;
  preset: Preset;
  keys: KeyOption[];
  /** Sekrety już zapisane - przy nich pole może zostać puste. */
  secretNames: string[];
  /** Edycja: istniejący wiersz (adres wejściowy, klucz na stałe). */
  row?: IntegrationRow;
  /** Adres bramki widziany przez aplikacje; bez niego adresy wejściowe to same ścieżki. */
  apiUrl: string | null;
}

const MAX_RULE_ROWS = 20;
const MAX_HEADER_ROWS = 20;
const MAX_FORM_FIELD_ROWS = 30;
const SPARE_ROWS = 3;

export const textarea = (name: string, value: string, rows: number, extra = '') =>
  `<textarea id="${esc(name)}" name="${esc(name)}" rows="${rows}"${extra}>${esc(value)}</textarea>`;

export const checkbox = (name: string, checked: boolean, label: string, value = '1') =>
  `<label class="choice"><input type="checkbox" name="${esc(name)}" value="${esc(value)}"${checked ? ' checked' : ''}> ${esc(label)}</label>`;

export const radio = (name: string, value: string, current: string, label: string) =>
  `<label class="choice"><input type="radio" name="${esc(name)}" value="${esc(value)}"${current === value ? ' checked' : ''}> ${esc(label)}</label>`;

/** Wiersze do edycji list: istniejące plus kilka pustych, nigdy ponad limit schematu. */
function withSpare<T>(items: T[], empty: T, max: number): T[] {
  const count = Math.min(max, items.length + SPARE_ROWS);
  return Array.from({ length: count }, (_, i) => items[i] ?? empty);
}

/** Skromny Markdown z instrukcji ustawienia: pogrubienie, kod, listy i akapity - reszta jako tekst. */
/** Akapity, listy „- ”, bloki w płotkach ``` (dosłownie, bez formatowania), pogrubienie i kod w linii. */
export function guideHtml(markdown: string): string {
  const inline = (line: string) => esc(line)
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/`([^`]+)`/g, '<code>$1</code>');
  const paragraph = (lines: string[]): string => {
    if (lines.length === 0) return '';
    if (lines.every((l) => l.startsWith('- '))) return `<ul>${lines.map((l) => `<li>${inline(l.slice(2))}</li>`).join('')}</ul>`;
    return `<p>${lines.map(inline).join('<br>')}</p>`;
  };
  const out: string[] = [];
  let pending: string[] = [];
  let code: string[] | null = null;
  for (const line of markdown.split('\n')) {
    if (code !== null) {
      if (line.startsWith('```')) {
        out.push(`<pre class="m" style="white-space: pre-wrap; margin: 8px 0;">${esc(code.join('\n'))}</pre>`);
        code = null;
      } else {
        code.push(line);
      }
      continue;
    }
    if (line.startsWith('```')) {
      out.push(paragraph(pending));
      pending = [];
      code = [];
    } else if (line.trim() === '') {
      out.push(paragraph(pending));
      pending = [];
    } else {
      pending.push(line);
    }
  }
  if (code !== null) out.push(`<pre class="m" style="white-space: pre-wrap; margin: 8px 0;">${esc(code.join('\n'))}</pre>`);
  out.push(paragraph(pending));
  return out.join('');
}

export function sectionBasics(
  ctx: FormContext, v: Pick<IntegrationFormValues, 'name' | 'apiKeyId' | 'serviceId' | 'orig' | 'enabled'>,
  opts: { nameHint?: string; serviceHint?: string; origHint?: string } = {},
): string {
  const services = [...new Set(ctx.keys.flatMap((k) => k.serviceIds))];
  const origs = [...new Set(ctx.keys.flatMap((k) => k.origs))];
  const keyField = ctx.row
    ? `<div class="field">
      <label>Klucz API</label>
      <div class="box">${esc(ctx.keys.find((k) => k.id === ctx.row!.apiKeyId)?.name ?? `klucz ${ctx.row.apiKeyId}`)}</div>
      <div class="hint">Klucz jest przypisany na stałe. Integracja pod innym kluczem wymaga utworzenia nowej.</div>
    </div>`
    : `<div class="field">
      <label for="apiKeyId">Klucz API</label>
      <select id="apiKeyId" name="apiKeyId">
        ${ctx.keys.map((k) => `<option value="${esc(k.id)}"${v.apiKeyId === String(k.id) ? ' selected' : ''}>${esc(k.name)} · ${esc(k.accountName)}</option>`).join('')}
      </select>
      <div class="hint">Integracja działa w imieniu klucza: konto, usługi, nadpisy i limity klucza obowiązują tak samo jak w API</div>
    </div>`;
  return `<details open>
    <summary>Podstawy</summary>
    <div class="field">
      <label for="name">Nazwa</label>
      <input id="name" name="name" value="${esc(v.name)}" required>
      ${opts.nameHint ? `<div class="hint">${esc(opts.nameHint)}</div>` : ''}
    </div>
    ${keyField}
    <div class="field">
      <label for="serviceId">ID usługi</label>
      <select id="serviceId" name="serviceId">
        <option value="">domyślne klucza</option>
        ${services.map((s) => `<option value="${esc(s)}"${v.serviceId === s ? ' selected' : ''}>${esc(s)}</option>`).join('')}
      </select>
      <div class="hint">${esc(opts.serviceHint ?? 'Musi być jedną z usług wybranego klucza')}</div>
    </div>
    <div class="field">
      <label for="orig">Nadpis nadawcy</label>
      <select id="orig" name="orig">
        <option value="">domyślny klucza</option>
        ${origs.map((o) => `<option value="${esc(o)}"${v.orig === o ? ' selected' : ''}>${esc(o)}</option>`).join('')}
      </select>
      ${opts.origHint ? `<div class="hint">${esc(opts.origHint)}</div>` : ''}
    </div>
    <div class="field">${checkbox('enabled', v.enabled, 'Włączona')}</div>
  </details>`;
}

function sectionInput(ctx: FormContext, v: IntegrationFormValues): string {
  const secretHint = (ref: string, what: string) => ctx.secretNames.includes(ref)
    ? `${what} jest zapisany. Puste pole zachowuje dotychczasowy.`
    : `${what} jest przechowywany w postaci zaszyfrowanej i nie można go odczytać w panelu.`;
  return `<details open>
    <summary>Wejście</summary>
    ${ctx.row ? '' : '<div class="field"><label>Adres wejściowy</label><div class="box ph">pojawi się po zapisie</div></div>'}
    <div class="field">
      <label for="authHeaderName">Nagłówek z tokenem</label>
      <div class="inline">
        <input id="authHeaderName" name="authHeaderName" value="${esc(v.authHeaderName)}" placeholder="nazwa, np. Authorization" style="width: 40%;">
        <input id="authHeaderValue" name="authHeaderValue" type="password" autocomplete="off" placeholder="wartość, np. Bearer …" style="flex: 1;">
      </div>
      <div class="hint">Opcjonalny. ${esc(secretHint(INBOUND_TOKEN_REF, 'Token'))} Pusta nazwa nagłówka wyłącza tę warstwę i usuwa token.</div>
    </div>
    <div class="field">
      <label for="authPayloadPath">Pole ładunku z tokenem</label>
      <div class="inline">
        <input id="authPayloadPath" name="authPayloadPath" value="${esc(v.authPayloadPath)}" placeholder="ścieżka, np. api_token" style="width: 40%;">
        <input id="authPayloadValue" name="authPayloadValue" type="password" autocomplete="off" placeholder="wartość tokenu" style="flex: 1;">
      </div>
      <div class="hint">Opcjonalne. Dla aplikacji, które wysyłają token w treści żądania, nie w nagłówku. ${esc(secretHint(INBOUND_PAYLOAD_REF, 'Token z ładunku'))} Pusta ścieżka wyłącza tę warstwę i usuwa token.</div>
    </div>
    <div class="field">
      <label for="authBasicUser">Basic auth</label>
      <div class="inline">
        <input id="authBasicUser" name="authBasicUser" value="${esc(v.authBasicUser)}" placeholder="login" style="width: 40%;">
        <input id="authBasicPass" name="authBasicPass" type="password" autocomplete="off" placeholder="hasło" style="flex: 1;">
      </div>
      <div class="hint">Opcjonalny. ${esc(secretHint(INBOUND_BASIC_REF, 'Hasło'))} Pusty login wyłącza tę warstwę i usuwa hasło.</div>
    </div>
    <div class="field">
      <label for="sources">Dozwolone źródła</label>
      ${textarea('sources', v.sources, 3, ' placeholder="203.0.113.7&#10;203.0.113.0/24&#10;nas.firma.example"')}
      <div class="hint">Jedna pozycja w wierszu: adres IP, zakres CIDR albo nazwa (rozwiązywana przy żądaniu). Pusta lista dopuszcza każdy adres.</div>
    </div>
  </details>`;
}

function sectionOutput(ctx: FormContext, v: IntegrationFormValues): string {
  const headers = withSpare(v.headers, { name: '', value: '', secret: false }, MAX_HEADER_ROWS);
  const headerRows = headers.map((h, i) => `<div class="inline" style="margin-bottom: 6px;">
        <input name="headerName" value="${esc(h.name)}" placeholder="nazwa" style="width: 32%;">
        <input name="headerValue" value="${esc(h.secret ? '' : h.value)}" type="${h.secret ? 'password' : 'text'}" autocomplete="off"
          placeholder="${h.secret && ctx.secretNames.includes(`h${i}`) ? 'zapisany, puste zachowuje' : 'wartość albo szablon'}" style="flex: 1;">
        <select name="headerSecret" style="width: 110px;">
          <option value="0"${h.secret ? '' : ' selected'}>jawny</option>
          <option value="1"${h.secret ? ' selected' : ''}>sekret</option>
        </select>
      </div>`).join('');
  const events = OUTBOUND_EVENTS.map((e) => checkbox('events', v.events.includes(e), `${e} (${EVENT_LABELS[e]})`, e)).join('');
  return `<details open>
    <summary>Wyjście</summary>
    <div class="field">
      <label for="url">Adres</label>
      <input id="url" name="url" type="url" value="${esc(v.url)}" placeholder="https://…" required>
      <div class="hint">Adresy w sieci wewnętrznej wymagają MIG_WEBHOOK_ALLOW_PRIVATE=1 w środowisku bramki</div>
    </div>
    <div class="field">
      <label for="method">Metoda</label>
      <select id="method" name="method">
        ${['POST', 'PUT', 'PATCH'].map((m) => `<option${v.method === m ? ' selected' : ''}>${m}</option>`).join('')}
      </select>
    </div>
    <div class="field">
      <label>Nagłówki</label>
      ${headerRows}
      <div class="hint">Wartość jawna może być szablonem Liquid. Sekret jest przechowywany w postaci zaszyfrowanej i podstawiany poza szablonem. Pusta nazwa usuwa wiersz.</div>
    </div>
    <div class="field">
      <label>Zdarzenia</label>
      <div class="choices" style="flex-direction: column; gap: 6px;">${events}</div>
    </div>
    <div class="field">
      ${checkbox('sign', v.sign, 'Podpisuj żądania nagłówkiem X-MIG-Signature (sekret webhooka klucza)')}
      <div class="hint">Dla własnej aplikacji sprawdzającej podpis. Gotowe aplikacje nie obsługują tego nagłówka.</div>
    </div>
  </details>`;
}

/** Wiersze reguł konstruktora warunku: istniejące plus kilka pustych. */
export function ruleRows(rules: RuleValues[], placeholder = 'ścieżka, np. heartbeat.status'): string {
  return withSpare(rules, { path: '', op: 'eq', value: '' }, MAX_RULE_ROWS).map((r) => `<div class="inline" style="margin-bottom: 6px;">
        <input name="rulePath" value="${esc(r.path)}" placeholder="${esc(placeholder)}" style="width: 38%;">
        <select name="ruleOp" style="width: 170px;">
          ${RULE_OPS.map((op) => `<option value="${op}"${r.op === op ? ' selected' : ''}>${esc(ruleOpLabel(op as RuleOp))}</option>`).join('')}
        </select>
        <input name="ruleValue" value="${esc(r.value)}" placeholder="wartość" style="flex: 1;">
      </div>`).join('');
}

function sectionCondition(v: IntegrationFormValues): string {
  const rows = ruleRows(v.rules);
  return `<details${v.conditionMode === 'liquid' || v.rules.length > 0 ? ' open' : ''}>
    <summary>Warunek</summary>
    <div class="field">
      <div class="choices">${radio('conditionMode', 'builder', v.conditionMode, 'Reguły')}${radio('conditionMode', 'liquid', v.conditionMode, 'Wyrażenie Liquid')}</div>
      <div class="hint">Bez reguł każde zdarzenie jest przetwarzane. Wszystkie reguły muszą być spełnione. Wiersz z pustą ścieżką jest pomijany.</div>
    </div>
    <div class="field">
      <label>Reguły</label>
      ${rows}
    </div>
    <div class="field">
      <label for="conditionExpr">Wyrażenie</label>
      ${textarea('conditionExpr', v.conditionExpr, 2, ' placeholder="{% if p.heartbeat.status == 0 %}tak{% endif %}"')}
      <div class="hint">Pusty wynik, false albo 0 oznacza „nie wysyłaj”</div>
    </div>
  </details>`;
}

function sectionEnrich(ctx: FormContext, v: IntegrationFormValues): string {
  const zapisany = ctx.secretNames.includes(INBOUND_ENRICH_REF);
  return `<details${v.enrichUrl === '' ? '' : ' open'}>
    <summary>Zapytanie uzupełniające</summary>
    <div class="hint" style="margin: 0 0 10px;">Bramka odpytuje aplikację o dane, których nie ma w ładunku, na przykład o numer telefonu klienta.
      Pola z odpowiedzi wstawia się tak samo jak pola ładunku, z przedrostkiem <code>e</code> zamiast <code>p</code>:
      numer komórki z kartoteki to <code>{{ e.mobile_phone }}</code>, a nazwa klienta to <code>{{ e.name }}</code>.</div>
    <div class="field">
      <label for="enrichUrl">Adres zapytania</label>
      <input id="enrichUrl" name="enrichUrl" value="${esc(v.enrichUrl)}" placeholder="https://firma.aplikacja.pl/clients/{{ p.client_id | url_encode }}.json">
      <div class="hint">Szablon Liquid, tak jak treść. Wartość z ładunku należy wstawiać przez <code>{{ p.pole | url_encode }}</code>,
        aby ukośnik albo znak zapytania w wartości nie zmienił adresu docelowego. Puste pole wyłącza zapytanie.</div>
    </div>
    <div class="field">
      <label for="enrichToken">Kod autoryzacyjny API</label>
      <input id="enrichToken" name="enrichToken" type="password" autocomplete="off" placeholder="${zapisany ? 'zapisany, puste zachowuje dotychczasowy' : 'wartość z aplikacji'}">
      <div class="hint">Bramka dodaje go do adresu jako parametr <code>api_token</code>. Jest przechowywany w postaci zaszyfrowanej i nie trafia do szablonu ani do dziennika.</div>
    </div>
    <div class="field">
      <label for="enrichOnError">Gdy aplikacja nie odpowie</label>
      <select id="enrichOnError" name="enrichOnError">
        <option value="error"${v.enrichOnError === 'error' ? ' selected' : ''}>zgłoś błąd</option>
        <option value="skip"${v.enrichOnError === 'skip' ? ' selected' : ''}>pomiń wiadomość</option>
      </select>
      <div class="hint">Pominięcie chroni webhook przed wyłączeniem przez aplikację zliczającą błędy dostarczenia</div>
    </div>
  </details>`;
}

function sectionRecipient(v: IntegrationFormValues): string {
  return `<details open>
    <summary>Odbiorca</summary>
    <div class="field">
      <label for="toPath">Ścieżka numeru w ładunku</label>
      <input id="toPath" name="toPath" value="${esc(v.toPath)}" placeholder="np. customer.phones[0].value">
      <div class="hint">Pole z numerem albo listą numerów. Gdy ładunek nie zawiera numeru, bramka używa nadawcy odebranego SMS-a dopasowanego po identyfikatorze zgłoszenia, a w ostateczności listy zapasowej.</div>
    </div>
    <div class="field">
      <label for="toFallback">Lista zapasowa</label>
      ${textarea('toFallback', v.toFallback, 3, ' placeholder="601000001&#10;+48 602 000 002"')}
      <div class="hint">Jeden numer w wierszu. Numer dziewięciocyfrowy otrzymuje kod kraju konta.</div>
    </div>
    <div class="field">
      <label for="invalidRecipient">Numer z ładunku nieprawidłowy albo nieobecny</label>
      <select id="invalidRecipient" name="invalidRecipient">
        <option value="error"${v.invalidRecipient === 'error' ? ' selected' : ''}>zgłoś błąd aplikacji źródłowej</option>
        <option value="skip"${v.invalidRecipient === 'skip' ? ' selected' : ''}>pomiń zdarzenie</option>
      </select>
      <div class="hint">Błąd oznacza odpowiedź 422 i mail do administratora. Pominięcie oznacza odpowiedź 200 i wpis w dzienniku. Przeznaczone dla sklepów, które po kilku kolejnych błędach wyłączają webhook.</div>
    </div>
    <div class="field">
      <label for="ticketRefPath">Ścieżka identyfikatora zgłoszenia</label>
      <input id="ticketRefPath" name="ticketRefPath" value="${esc(v.ticketRefPath)}" placeholder="np. id">
      <div class="hint">Gdy identyfikator pasuje do odebranego SMS-a, odpowiedź jest wysyłana w jego wątku</div>
    </div>
    <div class="field">
      <label for="eventIdPath">Ścieżka identyfikatora zdarzenia</label>
      <input id="eventIdPath" name="eventIdPath" value="${esc(v.eventIdPath)}" placeholder="np. alert.id">
      <div class="hint">To samo zdarzenie jest przetwarzane raz na dobę. Powtórzenie otrzymuje odpowiedź „duplikat” bez wysyłki SMS-a.</div>
    </div>
  </details>`;
}

function fieldsHint(preset: Preset): string {
  if (preset.fields.length === 0) return '<div class="hint">Ładunek jest dostępny pod <code>p</code>, np. <code>{{ p.message }}</code>. Dodatkowo <code>now</code> i <code>integration.name</code>.</div>';
  // Pola z zapytania uzupełniającego mają własny przedrostek, więc przedrostek ładunku by tu mylił.
  const zDopytania = preset.inbound?.enrich === undefined ? null : `${preset.inbound.enrich.as}.`;
  const items = preset.fields.map((f) => {
    const wyrazenie = zDopytania !== null && f.path.startsWith(zDopytania) ? f.path : `p.${f.path}`;
    return `<code>{{ ${esc(wyrazenie)} }}</code> <span class="dim">${esc(f.label)}</span>`;
  }).join('<br>');
  return `<div class="hint">Pola z ustawienia:<br>${items}</div>`;
}

function sectionTextInbound(ctx: FormContext, v: IntegrationFormValues): string {
  return `<details open>
    <summary>Treść</summary>
    <div class="field">
      <div class="choices">${radio('textMode', 'liquid', v.textMode, 'Szablon Liquid')}${radio('textMode', 'path', v.textMode, 'Pole z ładunku')}</div>
    </div>
    <div class="field">
      <label for="textTemplate">Szablon</label>
      ${textarea('textTemplate', v.textTemplate, 4)}
      ${fieldsHint(ctx.preset)}
      <div class="hint">Filtry bramki: <code>gsm</code> (bez polskich znaków), <code>sms_truncate: 100</code>, <code>phone</code>, <code>date_pl</code>, <code>html_text</code> (HTML na tekst)</div>
    </div>
    <div class="field">
      <label for="textPath">Ścieżka pola z treścią</label>
      <input id="textPath" name="textPath" value="${esc(v.textPath)}" placeholder="np. msg">
    </div>
    <div class="field">
      <label for="maxParts">Limit części (1-9)</label>
      <input id="maxParts" name="maxParts" type="number" min="1" max="9" value="${esc(v.maxParts)}" required>
    </div>
    <div class="field">
      <label for="overflow">Gdy treść nie mieści się w limicie</label>
      <select id="overflow" name="overflow">
        <option value="truncate"${v.overflow === 'truncate' ? ' selected' : ''}>skróć z wielokropkiem</option>
        <option value="reject"${v.overflow === 'reject' ? ' selected' : ''}>odrzuć zdarzenie</option>
      </select>
    </div>
  </details>`;
}

function sectionBodyOutbound(v: IntegrationFormValues): string {
  const fields = withSpare(v.formFields, { name: '', template: '' }, MAX_FORM_FIELD_ROWS);
  const rows = fields.map((f) => `<div class="inline" style="margin-bottom: 6px;">
        <input name="formFieldName" value="${esc(f.name)}" placeholder="pole" style="width: 32%;">
        <input name="formFieldTemplate" value="${esc(f.template)}" placeholder="szablon, np. {{ text }}" style="flex: 1;">
      </div>`).join('');
  return `<details open>
    <summary>Żądanie</summary>
    <div class="field">
      <label for="bodyMode">Body</label>
      <select id="bodyMode" name="bodyMode">
        <option value="json"${v.bodyMode === 'json' ? ' selected' : ''}>JSON z szablonu</option>
        <option value="form"${v.bodyMode === 'form' ? ' selected' : ''}>formularz (pola)</option>
        <option value="text"${v.bodyMode === 'text' ? ' selected' : ''}>surowy tekst z szablonu</option>
      </select>
    </div>
    <div class="field">
      <label for="bodyTemplate">Szablon body</label>
      ${textarea('bodyTemplate', v.bodyTemplate, 6)}
      <div class="hint">Zmienne: <code>from</code>, <code>to</code>, <code>text</code>, <code>receivedAt</code>, <code>serviceId</code>, <code>id</code>, <code>event</code>.
        Przy statusach dodatkowo <code>status</code>, <code>error</code>, <code>miStatus</code>. W JSON-ie pola tekstowe należy przepuszczać przez filtr <code>json</code>, np. <code>{{ text | json }}</code>.</div>
    </div>
    <div class="field">
      <label>Pola formularza</label>
      ${rows}
    </div>
    <div class="field">
      <label for="responseRefPath">Ścieżka identyfikatora w odpowiedzi</label>
      <input id="responseRefPath" name="responseRefPath" value="${esc(v.responseRefPath)}" placeholder="np. id">
      <div class="hint">Identyfikator zgłoszenia z odpowiedzi aplikacji jest zapisywany przy odebranym SMS-ie. Odpowiedź agenta trafia wówczas do tego samego wątku.</div>
    </div>
  </details>`;
}

/**
 * Słowa sekcji ochrony zależne od rodzaju: integracja z Power Automate liczy wywołania zamiast zdarzeń,
 * nie ma próbki i wprowadza pole limitu odbiorców (`extraField`).
 */
export interface GuardWords { unit: string; throttleHint: string; payloadHint: string; extraField?: string }

export const GUARD_WORDS: GuardWords = {
  unit: 'zdarzeń',
  throttleHint: 'Zdarzenia ponad limit w oknie otrzymują wpis „limit” bez SMS-a. Pierwsze przekroczenie w oknie jest zgłaszane mailem do administratora.',
  payloadHint: 'Przydatne podczas uruchamiania: ładunek z dziennika można użyć jako próbki. Ładunki mogą zawierać dane wrażliwe, dlatego opcję zaleca się włączać tylko na czas konfiguracji.',
};

export function sectionGuard(v: Pick<IntegrationFormValues, 'throttleLimit' | 'throttleWindow' | 'eventLogLimit' | 'storePayloads'>, words: GuardWords = GUARD_WORDS): string {
  return `<details>
    <summary>Ochrona i dziennik</summary>
    <div class="field">
      <label>Limit burzy</label>
      <div class="inline">
        <input name="throttleLimit" type="number" min="1" max="1000" value="${esc(v.throttleLimit)}" style="width: 110px;"> <span class="dim">${esc(words.unit)} na</span>
        <input name="throttleWindow" type="number" min="1" max="1440" value="${esc(v.throttleWindow)}" style="width: 110px;"> <span class="dim">minut</span>
      </div>
      <div class="hint">${esc(words.throttleHint)}</div>
    </div>
    ${words.extraField ?? ''}
    <div class="field">
      <label for="eventLogLimit">Wpisów w dzienniku</label>
      <input id="eventLogLimit" name="eventLogLimit" type="number" min="20" max="2000" value="${esc(v.eventLogLimit)}">
    </div>
    <div class="field">
      ${checkbox('storePayloads', v.storePayloads, 'Przechowuj ładunki w dzienniku (7 dni, zaszyfrowane)')}
      <div class="hint">${esc(words.payloadHint)}</div>
    </div>
  </details>`;
}

function previewPanel(kind: IntegrationKind, p: FormPreview): string {
  const rows: string[] = [];
  rows.push(`<div>Warunek</div><div>${p.matches ? '<span class="st"><span class="dot dot-ok"></span>spełniony</span>' : '<span class="st"><span class="dot dot-wait"></span>niespełniony, zdarzenie zostałoby pominięte</span>'}</div>`);
  if (kind === 'webhook_in') {
    const recipients = p.recipients ?? [];
    rows.push(`<div>Odbiorcy</div><div class="m">${recipients.length > 0 ? esc(recipients.join(', '))
      : p.threadRecipient ? '<span class="dim">nadawca odebranego SMS-a, do którego pasuje identyfikator zgłoszenia</span>' : '<span class="fail">brak</span>'}</div>`);
    rows.push(`<div>Treść</div><div>${p.text ? `<div class="ruler" style="padding: 0 0 4px;">${esc(p.text)}</div>` : '<span class="dim">pusta</span>'}</div>`);
    rows.push(`<div>Części</div><div class="m">${esc(p.parts ?? 0)}</div>`);
    if (p.enriched === 'z-probka') {
      rows.push('<div>Dopytanie</div><div class="dim">Pola spod <code>e</code> pochodzą z przykładowej odpowiedzi tej aplikacji. Podgląd o nic jej nie pyta.</div>');
    } else if (p.enriched === 'bez-probki') {
      rows.push('<div>Dopytanie</div><div class="dim">To ustawienie nie zawiera przykładowej odpowiedzi, więc pola spod <code>e</code> są w podglądzie puste. Podgląd o nic aplikacji nie pyta.</div>');
    }
  } else {
    const headers = Object.entries(p.headers ?? {}).map(([k, val]) => `${esc(k)}: ${esc(val)}`).join('<br>');
    rows.push(`<div>Nagłówki</div><div class="m">${headers || '<span class="dim">brak</span>'}</div>`);
    rows.push(`<div>Body</div><div><pre class="m" style="white-space: pre-wrap; margin: 0;">${esc(p.body ?? '')}</pre></div>`);
  }
  return `<div class="panel" style="max-width: 760px;">
    <div class="panel-h"><div class="lab">Podgląd z próbki</div><div class="m dim">bez zapisu i bez wysyłki</div></div>
    ${p.error === null ? '' : `<div class="warn">${esc(p.error)}</div>`}
    <div class="kv">${rows.join('')}</div>
  </div>`;
}

export interface FormPageOptions {
  error?: string | null; preview?: FormPreview | null; created?: CreatedHook | null;
  /** Przełącznik trybu (HTML), gdy ustawienie ma tryb prosty. */
  modeSwitch?: string;
  /** Dlaczego formularz otworzył się zaawansowany, choć proszono o prosty. */
  note?: string;
}

export function integrationFormPage(ctx: FormContext, v: IntegrationFormValues, opts: FormPageOptions = {}): string {
  const edit = ctx.row !== undefined;
  const action = edit ? `/integracje/${ctx.row!.id}/edytuj` : '/integracje';
  const inbound = ctx.kind === 'webhook_in';
  const sections = inbound
    ? [sectionBasics(ctx, v), sectionInput(ctx, v), sectionCondition(v), sectionEnrich(ctx, v), sectionRecipient(v), sectionTextInbound(ctx, v), sectionGuard(v)]
    : [sectionBasics(ctx, v), sectionOutput(ctx, v), sectionCondition(v), sectionBodyOutbound(v), sectionGuard(v)];

  const address = edit && inbound && ctx.row!.hookId !== null && !opts.created ? `<div class="panel" style="max-width: 760px;">
      <div class="panel-h"><div class="lab">Adres wejściowy</div>
        <form method="post" action="/integracje/${esc(ctx.row!.id)}/nowy-adres" data-confirm="Wygenerować nowy adres? Dotychczasowy przestanie działać natychmiast i wymaga zastąpienia w aplikacji." data-confirm-ok="Wygeneruj">
          <button class="btn btn-s" type="submit">Wygeneruj nowy</button>
        </form>
      </div>
      <div class="keyline">
        <div class="keybox" id="hook-path">${esc(fullUrl(ctx.apiUrl, hookPath(ctx.row!.hookId)))}</div>
        <button class="btn btn-s" type="button" data-copy="#hook-path">Kopiuj</button>
      </div>
    </div>` : '';

  const guide = ctx.preset.guide === '' ? '' : `<details class="panel" style="max-width: 760px; padding: 0;">
      <summary style="padding: 12px 16px;">Co ustawić w aplikacji: ${esc(ctx.preset.name)}</summary>
      <div class="guide" style="padding: 0 16px 12px; font-size: 12.5px; line-height: 1.55;">${guideHtml(ctx.preset.guide)}</div>
    </details>`;

  const crumbTail = edit ? 'edycja' : `<a href="/integracje/nowa">nowa</a> / ${esc(kindLabel(ctx.kind))} / ${esc(ctx.preset.name)}`;
  return `<div class="head">
    <div>
      <div class="crumb"><a href="/integracje">Integracje</a> / ${crumbTail}</div>
      <h1 class="h1">${edit ? esc(ctx.row!.name) : 'Nowa integracja'}</h1>
      <p class="sub">${esc(kindLabel(ctx.kind))} · ustawienie ${esc(ctx.preset.name)}</p>
    </div>
  </div>
  <div class="scroll">
    ${opts.modeSwitch ?? ''}
    ${opts.note ? `<div class="warn">${esc(opts.note)}</div>` : ''}
    ${opts.error ? `<div class="warn">${esc(opts.error)}</div>` : ''}
    ${opts.created ? hookReveal(opts.created, ctx.apiUrl) : ''}
    ${address}
    ${guide}
    ${opts.preview ? previewPanel(ctx.kind, opts.preview) : ''}
    <div class="panel" style="max-width: 760px;">
      <form class="form" method="post" action="${action}">
        <input type="hidden" name="kind" value="${esc(ctx.kind)}">
        <input type="hidden" name="preset" value="${esc(ctx.preset.id)}">
        ${sections.join('')}
        <details open>
          <summary>Próbka do sprawdzenia</summary>
          <div class="field">
            <label for="sample">Przykładowy ładunek (JSON)</label>
            ${textarea('sample', v.sample, 8)}
            <div class="hint">${inbound
              ? 'Ładunek, który aplikacja wysyła na adres wejściowy. Przy włączonym przechowywaniu ładunków rzeczywisty ładunek można pobrać z dziennika.'
              : 'Zdarzenie bramki w takiej postaci, w jakiej trafia do szablonu.'}</div>
          </div>
        </details>
        ${ctx.preset.warning ? `<div class="notice">${esc(ctx.preset.warning)}</div>` : ''}
        <div class="bar">
          <button class="btn btn-s" type="submit" name="action" value="sprawdz">Sprawdź szablon</button>
          <button class="btn btn-p" type="submit" name="action" value="zapisz">${edit ? 'Zapisz integrację' : 'Utwórz integrację'}</button>
        </div>
      </form>
    </div>
  </div>`;
}

// --- szczegóły ---------------------------------------------------------------------------

export interface DetailEvent { row: IntegrationEventRow; /** Dostawa nieudana, którą da się ponowić. */ retryable: boolean }

export interface IntegrationDetail {
  view: IntegrationView; events: DetailEvent[]; apiUrl: string | null;
  /** Wybrane warianty trybu prostego w słowach; null, gdy konfiguracja jest spoza list. */
  simple?: { when: string; text: string } | null;
  /** Połączenia integracji agenta ze stanem; brak dla pozostałych rodzajów. */
  connections?: ConnectionListItem[];
  /** Rozsyłki integracji, które czekają na przekazanie do Multiinfo; usunięcie integracji je anuluje. */
  pendingPackages?: number;
}

/** Warunek w słowach: „heartbeat.status równe 0; monitor.name zawiera prod” albo wyrażenie Liquid. */
export function conditionWords(condition: InboundConfig['condition']): string {
  if (condition.mode === 'liquid') return `Liquid: ${condition.expr}`;
  if (condition.rules.length === 0) return 'brak, każde zdarzenie jest przetwarzane';
  return condition.rules.map((r) => {
    const op = ruleOpLabel(r.op as RuleOp);
    return r.op === 'exists' || r.op === 'missing' ? `${r.path} ${op}` : `${r.path} ${op} ${r.value}`;
  }).join('; ');
}

/** Częstotliwość odpytywania słowami: „30 s”, „1 min”, „60 min”. */
export const intervalWords = (sec: number): string => (sec < 60 ? `${sec} s` : `${Math.round(sec / 60)} min`);

const kvRow = (label: string, value: string, mono = false) => `<div>${esc(label)}</div><div${mono ? ' class="m"' : ''}>${value}</div>`;
const dimOr = (value: string | undefined | null, fallback = 'brak') => (value ? esc(value) : `<span class="dim">${esc(fallback)}</span>`);

/** Liczba z rzeczownikiem: „1 nadawca”, „2 nadawców” - od dwóch w górę dopełniacz liczby mnogiej. */
const count = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** Rzeczownik nieosobowy w trzech formach: „1 numer”, „3 numery”, „5 numerów”, „12 numerów”, „22 numery”. */
export function countForms(n: number, one: string, few: string, many: string): string {
  if (n === 1) return `1 ${one}`;
  const last = n % 10;
  const tens = n % 100;
  return `${n} ${last >= 2 && last <= 4 && (tens < 12 || tens > 14) ? few : many}`;
}

/** Spec 6.7: ostrzeżenie nad szczegółami grupy w trybie „Nadawca z systemu”. */
const SYSTEM_GROUP_WARNING = 'Nadpis nie potwierdza tożsamości nadawcy. Dostęp do grupy chroni prefiks, dlatego nie należy go przekazywać osobom, które nie zarządzają bramką ani aplikacją wysyłającą.';

/** Do dziesięciu pozycji listy w szczegółach, dalej „i N więcej”; nazwa przed numerem w nawiasie. */
function memberWords(members: GroupMember[]): string {
  if (members.length === 0) return '<span class="fail">pusta lista</span>';
  const shown = members.slice(0, 10).map((m) => (m.name ? `${m.name} (${m.phone})` : m.phone));
  const more = members.length - shown.length;
  return esc(shown.join(', ')) + (more > 0 ? ` <span class="dim">i ${esc(more)} więcej</span>` : '');
}

function configRows(row: IntegrationRow, apiUrl: string | null, simple: IntegrationDetail['simple'] = null): string {
  const rows: string[] = [];
  const c = row.config;
  if (row.kind === 'webhook_in') {
    const cfg = c as InboundConfig;
    rows.push(kvRow('Adres wejściowy', row.hookId === null ? '<span class="dim">brak</span>' : `<div class="inline"><span class="m" id="hook-path">${esc(fullUrl(apiUrl, hookPath(row.hookId)))}</span>
      <button class="btn btn-s" type="button" data-copy="#hook-path" style="padding: 3px 9px; font-size: 12px;">Kopiuj</button></div>`));
    const auth: string[] = [];
    if (cfg.auth.header) auth.push(`nagłówek ${cfg.auth.header.name} (sekret)`);
    if (cfg.auth.payload) auth.push(`token w polu ${cfg.auth.payload.path} (sekret)`);
    if (cfg.auth.basic) auth.push(`basic auth, login ${cfg.auth.basic.user}`);
    if (cfg.auth.sources.length > 0) auth.push(`źródła: ${cfg.auth.sources.join(', ')}`);
    rows.push(kvRow('Uwierzytelnianie', auth.length === 0 ? '<span class="dim">tylko sekret w adresie</span>' : esc(auth.join(' · '))));
    const to = cfg.to.path ? `ścieżka ${cfg.to.path}` : '';
    const fallback = cfg.to.fallback.length > 0 ? `lista zapasowa: ${cfg.to.fallback.join(', ')}` : '';
    // Wiersz tylko przy „pomiń”: to odstępstwo od zwykłego zachowania i ma być widoczne.
    const zlyNumer = cfg.invalidRecipient === 'skip' ? 'numer nieprawidłowy: pominięcie' : '';
    rows.push(kvRow('Odbiorcy', dimOr([to, fallback, zlyNumer].filter((x) => x !== '').join(' · '))));
    // Dopytanie widać na ekranie szczegółu, bo to jedyne miejsce, z którego bramka sama dzwoni po dane.
    if (cfg.enrich) {
      const gdy = cfg.enrich.onError === 'skip' ? 'bez odpowiedzi: pominięcie' : 'bez odpowiedzi: błąd';
      rows.push(kvRow('Zapytanie uzupełniające', `${esc(safeUrl(cfg.enrich.url))} · pola odpowiedzi w szablonie jako ${esc(cfg.enrich.as)}.nazwa · ${esc(gdy)}`, true));
    }
    rows.push(kvRow('Treść', simple ? esc(simple.text) : cfg.text.mode === 'path' ? `pole ${esc(cfg.text.path)}` : `szablon Liquid · do ${esc(cfg.maxParts)} części, nadmiar: ${cfg.overflow === 'truncate' ? 'przycięcie' : 'odrzucenie'}`));
    if (cfg.ticketRefPath) rows.push(kvRow('Identyfikator zgłoszenia', esc(cfg.ticketRefPath), true));
    if (cfg.eventIdPath) rows.push(kvRow('Identyfikator zdarzenia', esc(cfg.eventIdPath), true));
  } else if (row.kind === 'mail_in') {
    const cfg = c as MailInConfig;
    const sec = cfg.imap.security === 'tls' ? 'TLS' : cfg.imap.security === 'starttls' ? 'STARTTLS' : 'bez szyfrowania';
    rows.push(kvRow('Skrzynka', `${esc(cfg.imap.user)} · ${esc(cfg.imap.host)}:${esc(cfg.imap.port)} ${esc(sec)}${cfg.imap.verifyCert ? '' : ' · bez sprawdzania certyfikatu'} · folder ${esc(cfg.folder)} · co ${esc(intervalWords(cfg.intervalSec))}`, true));
    rows.push(kvRow('Nadawcy', cfg.senders.length === 0 ? '<span class="fail">pusta lista: żadna wiadomość nie zostanie przetworzona</span>' : esc(cfg.senders.map((s) => s.pattern).join(', ')) + (cfg.requireAuthResults ? (cfg.authservId === '' ? ' · wymagane SPF/DKIM' : ` · wymagane SPF/DKIM od ${esc(cfg.authservId)}`) : '')));
    const levels = [cfg.recipientsFromMail.enabled ? `numery z wiadomości (${cfg.recipientsFromMail.where === 'subject' ? 'temat' : 'pierwsza linia'})` : '', cfg.senders.some((s) => s.recipients.length > 0) ? 'numery nadawców' : '', cfg.to.fallback.length > 0 ? `stała lista: ${cfg.to.fallback.join(', ')}` : ''];
    rows.push(kvRow('Odbiorcy', dimOr(levels.filter((x) => x !== '').join(' · '))));
    const text = cfg.text.mode === 'liquid' ? 'szablon Liquid' : cfg.text.variant === 'subject_text' ? 'temat i treść' : cfg.text.variant === 'subject' ? 'tylko temat' : 'tylko treść';
    rows.push(kvRow('Treść', `${esc(text)} · do ${esc(cfg.maxParts)} części, nadmiar: ${cfg.overflow === 'truncate' ? 'przycięcie' : 'odrzucenie'}${cfg.fields.length > 0 ? ` · wycinki: ${esc(cfg.fields.map((f) => f.name).join(', '))}` : ''}`));
    const after = cfg.after.action === 'keep' ? 'pozostaje w skrzynce, oznaczona jako przeczytana' : cfg.after.action === 'delete' ? 'usunięcie' : `przeniesienie do folderu ${cfg.after.folder}`;
    rows.push(kvRow('Po przetworzeniu', `${esc(after)}${cfg.reply.enabled ? ' · odpowiedź e-mail do nadawcy' : ''}`));
  } else if (row.kind === 'sms_group') {
    const cfg = c as SmsGroupConfig;
    const mode = cfg.mode === 'lists'
      ? `osobne listy: ${count(cfg.senders.length, 'nadawca', 'nadawców')}, ${count(cfg.recipients.length, 'odbiorca', 'odbiorców')}`
      : cfg.mode === 'system'
        ? `nadawca z systemu: ${countForms(cfg.origs.length, 'nadpis', 'nadpisy', 'nadpisów')}, ${count(cfg.recipients.length, 'odbiorca', 'odbiorców')}`
        : `grupa zamknięta: ${count(cfg.members.length, 'członek', 'członków')}`;
    rows.push(kvRow('Tryb', esc(mode)));
    rows.push(kvRow('Prefiks', cfg.prefix === '' ? '<span class="dim">brak, grupa nie działa do chwili ustawienia prefiksu</span>' : `<span class="m">${esc(cfg.prefix)}</span>`));
    if (cfg.mode === 'lists') {
      rows.push(kvRow('Nadawcy', memberWords(cfg.senders), true));
      rows.push(kvRow('Odbiorcy', memberWords(cfg.recipients), true));
    } else if (cfg.mode === 'system') {
      rows.push(kvRow('Nadpisy', cfg.origs.length === 0 ? '<span class="fail">pusta lista</span>' : esc(cfg.origs.join(', ')), true));
      rows.push(kvRow('Odbiorcy', memberWords(cfg.recipients), true));
    } else {
      rows.push(kvRow('Członkowie', memberWords(cfg.members), true));
    }
    const text = cfg.text.mode === 'body' ? 'sama treść' : cfg.text.mode === 'sender_body' ? 'nadawca i treść' : 'szablon Liquid';
    rows.push(kvRow('Treść', `${esc(text)} · do ${esc(cfg.maxParts)} części, nadmiar: ${cfg.overflow === 'truncate' ? 'przycięcie' : 'odrzucenie'}`));
    rows.push(kvRow('Potwierdzenie do nadawcy', cfg.mode === 'system' ? `<span class="dim">${esc(SYSTEM_CONFIRM_NOTE)}</span>` : cfg.confirm.enabled ? 'tak' : 'nie'));
  } else if (row.kind === 'power_automate') {
    const cfg = c as PowerAutomateConfig;
    rows.push(kvRow('Usługa', row.serviceId === null ? '<span class="dim">domyślna klucza</span>' : esc(row.serviceId), row.serviceId !== null));
    rows.push(kvRow('Nadpis nadawcy', row.orig === null ? '<span class="dim">domyślny klucza</span>' : esc(row.orig), row.orig !== null));
    rows.push(kvRow('Odbiorcy grupy', cfg.recipients.length === 0
      ? '<span class="dim">pusta lista: akcja „Wyślij SMS do grupy” kończy się błędem</span>'
      : `${countForms(cfg.recipients.length, 'numer', 'numery', 'numerów')}: ${memberWords(cfg.recipients)}`, true));
    rows.push(kvRow('Treść', `do ${esc(cfg.maxParts)} części, nadmiar: ${cfg.overflow === 'truncate' ? 'przycięcie' : 'odrzucenie'}`));
  } else if (row.kind === 'agent') {
    const cfg = c as AgentConfig;
    rows.push(kvRow('Usługa', row.serviceId === null ? '<span class="dim">domyślna klucza</span>' : esc(row.serviceId), row.serviceId !== null));
    rows.push(kvRow('Nadpis nadawcy', row.orig === null ? '<span class="dim">domyślny klucza</span>' : esc(row.orig), row.orig !== null));
    rows.push(kvRow('Zakresy', esc(scopesWords(cfg.scopes))));
    rows.push(kvRow('Treść', `do ${esc(cfg.maxParts)} części, nadmiar: ${cfg.overflow === 'truncate' ? 'przycięcie' : 'odrzucenie'}`));
  } else if (row.kind === 'webhook_out') {
    const cfg = c as OutboundConfig;
    rows.push(kvRow('Adres docelowy', `${esc(cfg.method)} ${esc(cfg.url)}`, true));
    rows.push(kvRow('Zdarzenia', esc(cfg.events.join(', ')), true));
    const headers = cfg.headers.map((h) => (h.valueRef !== undefined ? `${h.name}: (sekret)` : `${h.name}: ${h.value ?? ''}`));
    rows.push(kvRow('Nagłówki', headers.length === 0 ? '<span class="dim">brak</span>' : headers.map(esc).join('<br>'), true));
    rows.push(kvRow('Body', cfg.body.mode === 'json' ? 'JSON z szablonu' : cfg.body.mode === 'form' ? `formularz (${esc(cfg.body.fields.map((f) => f.name).join(', '))})` : 'surowy tekst'));
    if (cfg.responseRefPath) rows.push(kvRow('Identyfikator z odpowiedzi', esc(cfg.responseRefPath), true));
    rows.push(kvRow('Podpis X-MIG-Signature', cfg.sign ? 'tak' : 'nie'));
  }
  // Integracja z Power Automate nie ma warunku: warunki buduje się w przepływie.
  if ('condition' in c) rows.push(kvRow(simple ? 'Warunek wysyłki' : 'Warunek', esc(simple ? simple.when : conditionWords(c.condition))));
  const perWindow = `na ${countForms(c.throttle.windowMinutes, 'minutę', 'minuty', 'minut')}`;
  const recipients = (n: number) => countForms(n, 'odbiorca', 'odbiorców', 'odbiorców');
  rows.push(kvRow('Limit burzy', row.kind === 'power_automate'
    ? `${countForms(c.throttle.limit, 'wywołanie', 'wywołania', 'wywołań')} i ${recipients((c as PowerAutomateConfig).throttle.recipients)} ${perWindow}`
    : row.kind === 'agent'
      ? `${countForms(c.throttle.limit, 'wysyłka', 'wysyłki', 'wysyłek')} i ${recipients((c as AgentConfig).throttle.recipients)} ${perWindow}`
      : `${esc(c.throttle.limit)} zdarzeń ${perWindow}`));
  rows.push(kvRow('Ładunki', row.storePayloads === 1 ? 'przechowywane 7 dni, zaszyfrowane' : 'nieprzechowywane'));
  rows.push(kvRow('Dziennik', `do ${esc(c.eventLogLimit)} wpisów`));
  return rows.join('');
}

function relatedCell(e: IntegrationEventRow): string {
  const links: string[] = [];
  if (e.messageId !== null) links.push(`<a href="/wiadomosci/${esc(e.messageId)}">${esc(e.messageId)}</a>`);
  if (e.inboundId !== null) links.push(`<a href="/odebrane/${esc(e.inboundId)}">${esc(e.inboundId)}</a>`);
  if (e.packageId !== null) links.push(`<a href="/rozsylki/${esc(e.packageId)}">${esc(e.packageId)}</a>`);
  return links.length === 0 ? '<span class="dim">-</span>' : links.join('<br>');
}

/** Integracja, do której należy dziennik: zwykła albo taka, której konfiguracja nie przechodzi sprawdzenia. */
type LogOwner = Pick<IntegrationRow, 'id' | 'kind'>;

function eventRow(row: LogOwner, d: DetailEvent, withSample: boolean): string {
  const e = d.row;
  // Integracje z Power Automate i agenta nie korzystają z próbki: treść buduje przepływ albo agent, a nie szablon bramki.
  const sample = !withSample || row.kind === 'power_automate' || row.kind === 'agent' ? '' : `<a href="/integracje/${esc(row.id)}/edytuj?probka=${esc(e.id)}">Użyj jako próbki</a>`;
  const payload = e.payload === null ? '' : `<details style="margin-top: 4px;">
        <summary class="dim" style="cursor: pointer; font-size: 11.5px;">ładunek${e.response === null ? '' : ' i odpowiedź'}</summary>
        <pre class="m" style="white-space: pre-wrap; margin: 6px 0; font-size: 11.5px;">${esc(e.payload)}</pre>
        ${e.response === null ? '' : `<pre class="m dim" style="white-space: pre-wrap; margin: 0 0 6px; font-size: 11.5px;">${esc(e.response)}</pre>`}
        ${sample}
      </details>`;
  const retry = d.retryable && e.deliveryId !== null
    ? `<form method="post" action="/dostawy/${esc(e.deliveryId)}/ponow"><button class="btn btn-s" type="submit" style="padding: 4px 9px; font-size: 12px;">Ponów</button></form>` : '';
  return `<tr>
      <td class="m dim nw">${esc(warsawStamp(e.at))}</td>
      <td class="nw">${resultBadge(e.result)}</td>
      <td class="txt">${dimOr(e.reason, '')}${payload}</td>
      <td class="m">${relatedCell(e)}</td>
      <td class="m dim">${esc(e.sourceIp ?? '')}</td>
      <td>${retry}</td>
    </tr>`;
}

/** Stan skrzynki w szczegółach: ostatnie sprawdzenie, ostatnie udane, nieprzeczytane, błąd słowami, przycisk „Sprawdź teraz”. */
function mailboxPanel(v: IntegrationView): string {
  const m = v.mailbox;
  const rows: string[] = [];
  if (!m) {
    rows.push(kvRow('Stan', '<span class="dim">czeka na pierwsze sprawdzenie</span>'));
  } else {
    rows.push(kvRow('Ostatnie sprawdzenie', m.lastPollAt ? `${esc(warsawStamp(m.lastPollAt))} <span class="dim">(${esc(agoWords(m.lastPollAt, v.now))})</span>` : '<span class="dim">brak</span>'));
    rows.push(kvRow('Ostatnie udane', m.lastOkAt ? `${esc(warsawStamp(m.lastOkAt))} <span class="dim">(${esc(agoWords(m.lastOkAt, v.now))})</span>` : '<span class="dim">brak</span>'));
    rows.push(kvRow('Nieprzeczytanych', m.unseen === null ? '<span class="dim">nieznane</span>' : esc(m.unseen)));
    rows.push(kvRow('Następne sprawdzenie', esc(warsawStamp(m.nextPollAt))));
    if (m.error !== null) {
      // Konto Microsoft 365 wymagające logowania naprawia się na ekranie konta, nie w ustawieniach skrzynki.
      const imapAuth = (v.row.config as Partial<MailInConfig>).imap?.auth;
      const accountLink = m.errorKind === 'account' && imapAuth?.mode === 'm365'
        ? `<div><a href="/microsoft-365/${esc(imapAuth.accountId)}">Przejdź do konta Microsoft 365</a></div>` : '';
      rows.push(kvRow('Błąd', `<span class="fail">${esc(MAILBOX_ERROR_WORDS[m.errorKind ?? 'other'])}</span> od ${esc(warsawStamp(m.errorSince ?? m.lastPollAt ?? v.now.toISOString()))}, nieudanych prób: ${esc(m.failures)}<div class="m dim">${esc(m.error)}</div>${accountLink}`));
    }
  }
  return `<div class="panel">
    <div class="panel-h"><div class="lab">Skrzynka</div>
      <form method="post" action="/integracje/${esc(v.row.id)}/sprawdz-teraz"><button class="btn btn-s" type="submit">Sprawdź teraz</button></form>
    </div>
    <div class="kv">${rows.join('')}</div>
  </div>`;
}

/** Zdanie okna potwierdzenia usunięcia o rozsyłkach, które bramka anuluje; puste, gdy takich nie ma. */
function pendingNotice(n: number): string {
  if (n === 0) return '';
  return ` Bramka anuluje też ${plural(n, 'rozsyłkę tej integracji, która czeka', 'rozsyłki tej integracji, które czekają', 'rozsyłek tej integracji, które czekają')} na przekazanie do Multiinfo.`;
}

/** Panel dziennika integracji; `withSample` dodaje do ładunku odnośnik „Użyj jako próbki”, który prowadzi do edycji. */
function logPanel(row: LogOwner, events: DetailEvent[], note: string, withSample: boolean): string {
  const rows = events.length === 0
    ? `<tr><td class="dim" colspan="6">${row.kind === 'agent' ? 'Dziennik jest pusty. Agent nie wykonał jeszcze żadnej wysyłki.'
      : `Dziennik jest pusty. Integracja nie otrzymała jeszcze żadnego ${row.kind === 'power_automate' ? 'wywołania' : 'zdarzenia'}.`}</td></tr>`
    : events.map((e) => eventRow(row, e, withSample)).join('');
  return `<div class="panel">
      <div class="panel-h"><div class="lab">Dziennik</div>${note === '' ? '' : `
        <div class="m dim">${esc(note)}</div>`}</div>
      <table style="table-layout: fixed;">
        <tr>
          <th class="nw" style="width: 134px;">Czas</th>
          <th style="width: 120px;">Wynik</th>
          <th>Powód</th>
          <th style="width: 180px;">Powiązanie</th>
          <th style="width: 130px;">${row.kind === 'mail_in' || row.kind === 'sms_group' || row.kind === 'power_automate' || row.kind === 'agent' ? 'Nadawca' : 'Adres źródłowy'}</th>
          <th style="width: 76px;"></th>
        </tr>
        ${rows}
      </table>
    </div>`;
}

export function integrationDetailPage(d: IntegrationDetail): string {
  const { row } = d.view;
  const toggle = row.enabled === 1
    ? `<form method="post" action="/integracje/${esc(row.id)}/wylacz" style="display: inline;"><button class="btn btn-s" type="submit">Wyłącz</button></form>`
    : `<form method="post" action="/integracje/${esc(row.id)}/wlacz" style="display: inline;"><button class="btn btn-s" type="submit">Włącz</button></form>`;
  const remove = `<form method="post" action="/integracje/${esc(row.id)}/usun" style="display: inline;"
      data-confirm="Usunąć integrację „${esc(row.name)}”? ${row.kind === 'agent'
    ? 'Dziennik i wszystkie połączenia pracowników zostaną usunięte razem z nią, a aplikacje AI utracą dostęp do bramki.'
    : 'Dziennik zostanie usunięty razem z nią, a adres wejściowy przestanie działać.'}${pendingNotice(d.pendingPackages ?? 0)}" data-confirm-ok="Usuń">
      <button class="btn btn-s" type="submit">Usuń</button></form>`;
  const copy = `<form method="post" action="/integracje/${esc(row.id)}/kopiuj" style="display: inline;"><button class="btn btn-s" type="submit">Utwórz kopię</button></form>`;
  const mailbox = row.kind === 'mail_in' ? mailboxPanel(d.view) : '';
  return `<div class="head">
    <div>
      <div class="crumb"><a href="/integracje">Integracje</a> / szczegóły</div>
      <h1 class="h1">${esc(row.name)}</h1>
      <p class="sub"><span class="tag">${esc(kindLabel(row.kind))}</span> ${esc(d.view.presetName)} · klucz ${esc(d.view.keyName)} · ${stateCell(d.view)}</p>
    </div>
    <div class="bar">
      <a class="btn btn-s" href="/integracje/${esc(row.id)}/edytuj">Edytuj</a>
      ${copy}
      ${toggle}
      ${remove}
    </div>
  </div>
  <div class="scroll">
    ${d.view.prefixProblem ? `<div class="warn">${esc(prefixWarning(d.view.prefixProblem, row.enabled === 1))} <a href="${esc(problemUrl('grupa-prefiks'))}" target="_blank" rel="noopener noreferrer">Opis w dokumentacji</a></div>` : ''}
    ${row.kind === 'agent' ? gatewayAddressWarning(d.apiUrl, 'na dole strony') : ''}
    ${mailbox}
    <div class="panel">
      <div class="panel-h"><div class="lab">Konfiguracja</div><div class="m dim">24 h: ${esc(d.view.counts.sent)} wysłane · ${countForms(d.view.counts.errors, 'błąd', 'błędy', 'błędów')}</div></div>
      ${row.kind === 'sms_group' && (row.config as SmsGroupConfig).mode === 'system' ? `<div class="warn">${esc(SYSTEM_GROUP_WARNING)}</div>` : ''}
      <div class="kv">${configRows(row, d.apiUrl, d.simple ?? null)}</div>
    </div>
    ${row.kind === 'power_automate' ? powerAutomatePanel(d.apiUrl, `/integracje/${row.id}`) : ''}
    ${row.kind === 'agent' ? connectionsSection(d.connections ?? [], row, d.view.now) : ''}
    ${logPanel(row, d.events, row.storePayloads === 1 ? 'ładunki przechowywane 7 dni' : 'Ładunki nieprzechowywane. Przechowywanie można włączyć w edycji na czas konfiguracji.', true)}
    ${row.kind === 'agent' ? gatewayAddressPanel(d.apiUrl, `/integracje/${row.id}`) : ''}
  </div>`;
}
