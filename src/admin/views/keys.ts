import type { AccountRow } from '../../store/accounts.ts';
import { LINKS_DOCS_URL } from '../../docs-links.ts';
import type { ApiKeyRow, KeyLinkSettings } from '../../store/api-keys.ts';
import type { LinkDomainRow } from '../../store/link-domains.ts';
import type { IntegrationRow } from '../../store/integrations.ts';
import { lastValidDay, warsawStamp } from '../../time/warsaw.ts';
import { kindLabel } from './integrations.ts';
import { esc } from './layout.ts';
import { apiAddressPanel, fullUrl } from './settings.ts';

export interface KeyView {
  row: ApiKeyRow;
  accountName: string;
}

/** Ramka pokazywana raz: nowy klucz, nowy sekret webhooka albo oba naraz. */
export interface CreatedKey {
  name: string;
  key: string | null;
  webhookSecret: string | null;
  /** Klucz „Tylko integracje”: przykład nie może wysyłać przez /v1/messages, bo kończy się błędem 403. */
  integrationsOnly?: boolean;
}

export interface AccountChoice {
  row: AccountRow;
  serviceIds: string[];
  origs: string[];
}

/** Pola formularza klucza w postaci tekstowej - tak, jak przychodzą z przeglądarki i wracają do niej po błędzie. */
export interface KeyFormValues {
  name: string; serviceIds: string[]; defaultServiceId: string; origs: string[]; defaultOrig: string;
  maxParts: string; ratePerMin: string; webhookUrl: string; expiresOn: string; noExpiry: boolean;
  inboundSubscribed: boolean; integrationsOnly: boolean;
}

/** Sekcja „Skracanie linków” w postaci tekstowej, jak pola formularza klucza. */
export interface LinkFormValues {
  mode: string; domainIds: string[]; defaultDomainId: string; targets: string; validityDays: string; utm: boolean;
}

/** Domeny do wyboru: aktywne oraz już przypisane do klucza, także wyłączone, żeby zapis ich nie gubił. */
export interface LinkSection { values: LinkFormValues; domains: LinkDomainRow[] }

export function linkValuesOf(s: KeyLinkSettings): LinkFormValues {
  return {
    mode: s.mode, domainIds: s.domainIds.map(String), defaultDomainId: s.defaultDomainId === null ? '' : String(s.defaultDomainId),
    targets: s.targets.join('\n'), validityDays: String(s.validityDays), utm: s.utm,
  };
}

export const NEW_LINK_VALUES: LinkFormValues = { mode: 'off', domainIds: [], defaultDomainId: '', targets: '', validityDays: '90', utm: true };

const LINK_MODES: Array<[string, string]> = [['off', 'Wyłączone'], ['sender', 'Decyduje wysyłający'], ['always', 'Zawsze']];

/** Sekcja „Skracanie linków” (spec 5.1). Pola poza trybem ukrywa panel.js, gdy tryb to „Wyłączone”. */
function linkFields(section: LinkSection): string {
  const v = section.values;
  const modes = LINK_MODES.map(([value, label]) =>
    `<option value="${value}"${v.mode === value ? ' selected' : ''}>${esc(label)}</option>`).join('');
  const domainChoices = section.domains.length === 0
    ? '<div class="hint">Brak domen skracacza. Domenę dodaje się w elemencie <a href="/skracacz">Skracacz linków</a>.</div>'
    : section.domains.map((d) => `<label class="choice">
        <input type="checkbox" name="linkDomainIds" value="${esc(d.id)}"${v.domainIds.includes(String(d.id)) ? ' checked' : ''}> <span class="m">${esc(d.domain)}</span>${d.enabled === 1 ? '' : ' <span class="dim">wyłączona</span>'}
      </label>`).join('');
  const defaultOptions = section.domains.map((d) =>
    `<option value="${esc(d.id)}"${v.defaultDomainId === String(d.id) ? ' selected' : ''}>${esc(d.domain)}</option>`).join('');

  return `<div class="field">
      <div class="lab" style="margin-top: 6px;">Skracanie linków</div>
      <div class="hint">Bramka zamienia linki w SMS-ach wysyłanych tym kluczem na krótkie linki własnej domeny i liczy ich otwarcia.
        Ustawienie obejmuje także integracje i konektor Power Automate korzystające z tego klucza.</div>
    </div>
    <div class="field">
      <label for="linkMode">Tryb</label>
      <select id="linkMode" name="linkMode">${modes}</select>
      <div class="hint">„Decyduje wysyłający” skraca linki, chyba że wysyłka wyłącza skracanie w API albo w akcji Power Automate. „Zawsze” skraca niezależnie od wyboru wysyłającego.</div>
    </div>
    <div data-show="linkMode!=off">
      <div class="field">
        <label>Domeny</label>
        <div class="choices">${domainChoices}</div>
        <div class="hint">Domeny skracacza, których ten klucz może używać</div>
      </div>
      <div class="field">
        <label for="linkDefaultDomainId">Domena domyślna</label>
        <select id="linkDefaultDomainId" name="linkDefaultDomainId">
          <option value="">pierwsza zaznaczona</option>
          ${defaultOptions}
        </select>
        <div class="hint">Używana, gdy wysyłka nie wskazuje domeny skracacza w API albo w akcji Power Automate. Musi być jedną z zaznaczonych.</div>
      </div>
      <div class="field">
        <label for="linkTargets">Dozwolone domeny docelowe</label>
        <textarea id="linkTargets" name="linkTargets" rows="4" placeholder="firma.pl">${esc(v.targets)}</textarea>
        <div class="hint">Jedna domena w wierszu, na przykład firma.pl. Wpis obejmuje także subdomeny, a linki do innych domen
          zostają wysłane bez zmian. Powód, dla którego lista jest obowiązkowa, wyjaśnia <a href="${LINKS_DOCS_URL}#obowiazkowa-lista-domen-docelowych" target="_blank" rel="noopener noreferrer">dokumentacja skracacza</a>.</div>
      </div>
      <div class="field">
        <label for="linkValidityDays">Ważność linków w dniach (1-365)</label>
        <input id="linkValidityDays" name="linkValidityDays" type="number" min="1" max="365" value="${esc(v.validityDays)}" required>
        <div class="hint">Po tym czasie link prowadzi do strony „Link wygasł”. Wysyłka może podać inną ważność w API albo w akcji Power Automate.</div>
      </div>
      <div class="field">
        <label class="choice"><input type="checkbox" name="linkUtm" value="1"${v.utm ? ' checked' : ''}> Dopisuj parametry UTM</label>
        <div class="hint">Bramka dopisuje do adresu docelowego utm_source=sms, utm_medium=sms i utm_campaign z nazwą kampanii,
          chyba że adres zawiera już parametr utm_</div>
      </div>
    </div>`;
}

export const NEW_KEY_VALUES = (choice: AccountChoice): KeyFormValues => ({
  name: '', serviceIds: choice.serviceIds, defaultServiceId: choice.serviceIds[0] ?? '', origs: [],
  defaultOrig: '', maxParts: '5', ratePerMin: '60', webhookUrl: '', expiresOn: '', noExpiry: false,
  inboundSubscribed: false, integrationsOnly: false,
});

export function valuesOf(row: ApiKeyRow): KeyFormValues {
  return {
    name: row.name, serviceIds: row.allowedServiceIds, defaultServiceId: row.defaultServiceId ?? '',
    origs: row.allowedOrigs, defaultOrig: row.defaultOrig ?? '', maxParts: String(row.maxParts),
    ratePerMin: String(row.ratePerMin), webhookUrl: row.webhookUrl ?? '',
    expiresOn: row.expiresAt === null ? '' : lastValidDay(row.expiresAt), noExpiry: row.expiresAt === null,
    inboundSubscribed: row.inboundSubscribed === 1,
    integrationsOnly: row.integrationsOnly === 1,
  };
}

const POWER_AUTOMATE_KEY =
  'Klucz dla Power Automate wybiera się w formularzu integracji z Power Automate: Integracje, Dodaj integrację, Aplikacja ' +
  'wysyła SMS, Power Automate. Ten sam klucz wkleja się w oknie połączenia konektora, a plik konektora pobiera się ' +
  'w szczegółach integracji.';

const OSTRZEZENIE =
  'Klucz jest wyświetlany wyłącznie teraz. W bazie pozostaje jedynie jego skrót, więc nie można go odczytać ' +
  'później. W razie utraty należy wygenerować nowy klucz i odwołać ten.';

const OSTRZEZENIE_SEKRET =
  'Sekret podpisuje każde wywołanie webhooka w nagłówku X-MIG-Signature. Jest wyświetlany wyłącznie teraz. ' +
  'Zmiana adresu webhooka wydaje nowy sekret.';

/**
 * Gotowe wywołanie do wklejenia w terminalu - aplikacja otrzymuje adres i klucz w jednym miejscu.
 * Klucz „Tylko integracje” nie wysyła przez /v1/messages, więc sprawdza się go odczytem listy integracji.
 */
function keyExample(apiUrl: string | null, key: string, integrationsOnly = false): string {
  const base = fullUrl(apiUrl, '');
  const example = integrationsOnly
    ? `curl -s ${base}/v1/integrations \\
  -H "Authorization: Bearer ${key}"`
    : `curl -s ${base}/v1/messages \\
  -H "Authorization: Bearer ${key}" \\
  -H "Content-Type: application/json" \\
  -d '{"to":"48601000001","text":"Test z bramki"}'`;
  const lead = integrationsOnly
    ? 'Sprawdzenie z terminala. Polecenie wyświetla integracje z Power Automate przypisane do klucza i nie wysyła SMS-a:'
    : 'Sprawdzenie z terminala. Polecenie wysyła rzeczywisty SMS na podany numer:';
  const address = apiUrl === null
    ? '<span class="dim">Adres bramki nie został jeszcze podany. Po jego wpisaniu w panelu poniżej przykład otrzyma pełny adres.</span>'
    : `Adres API dla aplikacji: <span class="m">${esc(apiUrl)}</span>. Integracje używają tego samego adresu ze ścieżką <span class="m">/hooks/…</span>.`;
  return `<div style="padding: 0 16px 16px; font-size: 12.5px; line-height: 1.5;">
        <div style="margin-bottom: 6px;">${address}</div>
        <div class="dim" style="margin-bottom: 4px;">${esc(lead)}</div>
        <pre class="m" id="key-example" style="white-space: pre-wrap; margin: 0; font-size: 11.5px;">${esc(example)}</pre>
        <button class="btn btn-s" type="button" data-copy="#key-example" style="margin-top: 6px;">Kopiuj polecenie</button>
      </div>`;
}

/** Ile dni przed wygaśnięciem data na liście zmienia kolor na ostrzegawczy. */
const EXPIRY_WARNING_DAYS = 7;

/** Host adresu webhooka - cała ścieżka bywa długa i nic nie wnosi na liście. */
function webhookHost(url: string | null): string | null {
  if (url === null) return null;
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

/** Prefiks wystarcza, żeby rozpoznać klucz na liście; reszta wartości nie istnieje poza chwilą utworzenia. */
const shortened = (prefix: string) => `mig_live_${prefix}…`;

function stamp(iso: string | null, fallback: string): string {
  return iso === null ? fallback : warsawStamp(iso);
}

const isExpired = (row: ApiKeyRow, now: Date) =>
  row.expiresAt !== null && Date.parse(row.expiresAt) <= now.getTime();

function expiryCell(row: ApiKeyRow, now: Date): string {
  if (row.expiresAt === null) return '<td class="m dim">-</td>';
  const day = lastValidDay(row.expiresAt);
  const msLeft = Date.parse(row.expiresAt) - now.getTime();
  if (msLeft <= 0) return `<td class="m fail">${esc(day)}</td>`;
  const soon = msLeft <= EXPIRY_WARNING_DAYS * 86_400_000;
  return `<td class="m${soon ? ' wait' : ''}">${esc(day)}</td>`;
}

function actionsCell(row: ApiKeyRow, now: Date): string {
  if (row.revokedAt !== null) return '<span class="tag">odwołany</span>';
  return `${isExpired(row, now) ? '<span class="tag">wygasł</span> ' : ''}<a href="/klucze/${esc(row.id)}/edytuj">Edytuj</a>
           <form method="post" action="/klucze/${esc(row.id)}/odwolaj" style="display: inline;">
             <button class="btn btn-s" type="submit">Odwołaj</button>
           </form>`;
}

export type KeysFilter = 'czynne' | 'odwolane';

/**
 * Odwołane klucze nie znikają z bazy - wiadomości, zdarzenia i dziennik wskazują na nie,
 * a API odróżnia klucz odwołany od nieznanego. Na liście schodzą jednak do osobnej zakładki.
 */
export function keysPage(all: KeyView[], now: Date, filter: KeysFilter = 'czynne',
                         created: CreatedKey | null = null, notice: string | null = null, apiUrl: string | null = null): string {
  const active = all.filter((v) => v.row.revokedAt === null);
  const revoked = all.filter((v) => v.row.revokedAt !== null);
  const views = filter === 'czynne' ? active : revoked;
  const accountCount = new Set(views.map((v) => v.row.accountId)).size;

  const tabs = `<div class="seg">
        <a href="/klucze"${filter === 'czynne' ? ' class="on"' : ''}>Czynne</a>
        <a href="/klucze?status=odwolane"${filter === 'odwolane' ? ' class="on"' : ''}>Odwołane (${esc(revoked.length)})</a>
      </div>`;

  const rows = views.length === 0
    ? `<tr><td class="dim" colspan="10">${filter === 'czynne' ? 'Brak czynnych kluczy.' : 'Brak odwołanych kluczy.'}</td></tr>`
    : views.map((v) => {
    const host = webhookHost(v.row.webhookUrl);
    return `<tr${v.row.revokedAt === null && !isExpired(v.row, now) ? '' : ' class="revoked"'}>
      <td>
        <strong>${esc(v.row.name)}</strong>
        <div class="dim" style="font-size: 11.5px; margin-top: 2px;">utworzony ${esc(stamp(v.row.createdAt, ''))}</div>
        ${v.row.integrationsOnly === 1 ? '<div style="margin-top: 5px;"><span class="tag" style="white-space: nowrap;">tylko integracje</span></div>' : ''}
      </td>
      <td class="m">${esc(shortened(v.row.keyPrefix))}</td>
      <td>${esc(v.accountName)}</td>
      <td class="m">${esc(v.row.allowedServiceIds.join(', '))}</td>
      <td class="m">${v.row.allowedOrigs.length === 0
        ? '<span class="dim" style="font-size: 12px;">tylko domyślny</span>'
        : esc(v.row.allowedOrigs.join(', '))}</td>
      <td class="m">${esc(v.row.ratePerMin)} / min</td>
      ${expiryCell(v.row, now)}
      <td>${host === null ? '<span class="dim">-</span>' : `<span class="m">${esc(host)}</span>`}${v.row.inboundSubscribed === 1 ? '<div style="margin-top: 5px;"><span class="tag">odbiera</span></div>' : ''}</td>
      <td class="m">${v.row.lastUsedAt === null
        ? '<span class="dim" style="font-size: 12px;">jeszcze nieużywany</span>'
        : esc(stamp(v.row.lastUsedAt, ''))}</td>
      <td class="row-actions">${actionsCell(v.row, now)}</td>
    </tr>`;
    }).join('');

  const reveal = created === null ? '' : `<div class="reveal">
      <div class="reveal-h">
        <div class="lab" style="color: var(--signal);">${created.key === null
          ? `Nowy sekret webhooka - „${esc(created.name)}”`
          : `Nowy klucz - „${esc(created.name)}”`}</div>
      </div>
      ${created.key === null ? '' : `<div class="keyline">
        <div class="keybox" id="new-key">${esc(created.key)}</div>
        <button class="btn btn-s" type="button" data-copy="#new-key">Kopiuj</button>
      </div>
      <div style="padding: 0 16px 16px; font-size: 12.5px; line-height: 1.5;">${esc(OSTRZEZENIE)}</div>
      ${keyExample(apiUrl, created.key, created.integrationsOnly === true)}
      <div style="padding: 0 16px 16px; font-size: 12.5px; line-height: 1.5;">${esc(POWER_AUTOMATE_KEY)}</div>`}
      ${created.webhookSecret === null ? '' : `<div class="keyline">
        <div class="lab" style="width: 140px;">Sekret webhooka</div>
        <div class="keybox">${esc(created.webhookSecret)}</div>
      </div>
      <div style="padding: 0 16px 16px; font-size: 12.5px; line-height: 1.5;">${esc(OSTRZEZENIE_SEKRET)}</div>`}
    </div>`;

  return `<div class="head">
    <div>
      <h1 class="h1">Klucze API</h1>
      <p class="sub">Każdy klucz działa na jednym koncie Multiinfo i tylko na przypisanych ID usług</p>
    </div>
    <a class="btn btn-p" href="/klucze/nowy">Wygeneruj klucz</a>
  </div>
  <div class="scroll">
    ${notice === null ? '' : `<div class="warn">${esc(notice)}</div>`}
    ${reveal}
    ${apiAddressPanel(apiUrl, filter === 'czynne' ? '/klucze' : '/klucze?status=odwolane')}
    <div class="bar" style="margin-bottom: 12px;">${tabs}</div>
    <div class="panel">
      <div class="panel-h">
        <div class="lab">${filter === 'czynne' ? 'Klucze' : 'Klucze odwołane'}</div>
        <div class="m dim">${esc(views.length)} · ${esc(accountCount)} konta</div>
      </div>
      <table>
        <tr>
          <th style="width: 190px;">Nazwa</th>
          <th style="width: 130px;">Prefiks</th>
          <th style="width: 130px;">Konto</th>
          <th style="width: 110px;">ID usług</th>
          <th style="width: 150px;">Nadpisy</th>
          <th style="width: 100px;">Limit</th>
          <th style="width: 110px;">Ważny do</th>
          <th style="width: 170px;">Webhook</th>
          <th style="width: 150px;">Ostatnie użycie</th>
          <th></th>
        </tr>
        ${rows}
      </table>
    </div>
  </div>`;
}

/** Wybór konta: bez niego nie wiadomo, z których usług i nadpisów można wybierać. */
export function chooseAccountPage(accounts: AccountRow[]): string {
  const items = accounts.map((a) => `<tr>
      <td><strong>${esc(a.name)}</strong></td>
      <td class="m dim">${esc(a.login)}</td>
      <td class="row-actions"><a href="/klucze/nowy?accountId=${esc(a.id)}">Wybierz</a></td>
    </tr>`).join('');

  return `<div class="head">
    <div>
      <h1 class="h1">Nowy klucz API</h1>
      <p class="sub">Wskaż konto Multiinfo, na którym klucz ma działać</p>
    </div>
  </div>
  <div class="scroll">
    <div class="panel"><table>${items}</table></div>
  </div>`;
}

/** Pola wspólne dla nowego klucza i edycji. `mode` steruje tylko podpowiedzią przy webhooku i polem sekretu. */
function keyFields(choice: AccountChoice, v: KeyFormValues, mode: 'new' | 'edit', links: LinkSection): string {
  const services = choice.serviceIds.map((id) => `<label class="choice">
      <input type="checkbox" name="serviceIds" value="${esc(id)}"${v.serviceIds.includes(id) ? ' checked' : ''}> <span class="m">${esc(id)}</span>
    </label>`).join('');
  const serviceOptions = choice.serviceIds.map((id) =>
    `<option value="${esc(id)}"${v.defaultServiceId === id ? ' selected' : ''}>${esc(id)}</option>`).join('');

  const origs = choice.origs.length === 0
    ? `<div class="hint">Konto nie ma jeszcze listy nadpisów. Nadpis uruchamia administrator Polkomtel na wniosek
         złożony w panelu Multiinfo. Uruchomione nadpisy należy wpisać na ekranie konta.</div>`
    : choice.origs.map((o) => `<label class="choice">
        <input type="checkbox" name="origs" value="${esc(o)}"${v.origs.includes(o) ? ' checked' : ''}> <span class="m">${esc(o)}</span>
      </label>`).join('');
  const origOptions = choice.origs.map((o) =>
    `<option value="${esc(o)}"${v.defaultOrig === o ? ' selected' : ''}>${esc(o)}</option>`).join('');

  const webhookHint = mode === 'new'
    ? 'Opcjonalny. Bramka wysyła na ten adres zdarzenia doręczeń i niepowodzeń, podpisane sekretem wyświetlanym jednorazowo po utworzeniu klucza'
    : 'Zmiana adresu bez podania sekretu wydaje nowy sekret i wyświetla go jednorazowo. Puste pole wyłącza webhook';

  return `<div class="field">
      <label for="name">Nazwa klucza</label>
      <input id="name" name="name" value="${esc(v.name)}" required>
      <div class="hint">Widoczna tylko w panelu. Wskazuje, która aplikacja używa klucza.</div>
    </div>
    <div class="field">
      <label>ID usług</label>
      <div class="choices">${services}</div>
    </div>
    <div class="field">
      <label for="defaultServiceId">Domyślne ID usługi</label>
      <select id="defaultServiceId" name="defaultServiceId">${serviceOptions}</select>
      <div class="hint">Używane, gdy żądanie nie podaje serviceId</div>
    </div>
    <div class="field">
      <label>Nadpisy nadawcy</label>
      <div class="choices">${origs}</div>
      <div class="hint">Nadpisy, których ta aplikacja może używać.
        Gdy żądanie nie wskazuje nadpisu, bramka użyje nadpisu domyślnego.</div>
    </div>
    <div class="field">
      <label for="defaultOrig">Domyślny nadpis klucza</label>
      <select id="defaultOrig" name="defaultOrig">
        <option value="">domyślny nadpis konta</option>
        ${origOptions}
      </select>
    </div>
    <div class="field">
      <label for="maxParts">Limit części jednej wiadomości (1-9)</label>
      <input id="maxParts" name="maxParts" type="number" min="1" max="9" value="${esc(v.maxParts)}" required>
      <div class="hint">Dłuższa treść zostanie odrzucona, nie przycięta</div>
    </div>
    <div class="field">
      <label for="ratePerMin">Limit żądań na minutę</label>
      <input id="ratePerMin" name="ratePerMin" type="number" min="1" max="6000" value="${esc(v.ratePerMin)}" required>
    </div>
    <div class="field">
      <label for="webhookUrl">Adres webhooka</label>
      <input id="webhookUrl" name="webhookUrl" type="url" value="${esc(v.webhookUrl)}" placeholder="https://…">
      <div class="hint">${esc(webhookHint)}</div>
    </div>
    <div class="field">
      <label class="choice"><input type="checkbox" name="inboundSubscribed" value="1"${v.inboundSubscribed ? ' checked' : ''}> Odbiera wiadomości przychodzące</label>
      <div class="hint">Bramka będzie pytać Multiinfo o SMS-y wysłane na numery usług tego klucza i przekazywać je
        zdarzeniem message.received na adres webhooka. Wymaga adresu webhooka. SMS należący do grupy SMS innego klucza
        otrzymuje wyłącznie tamten klucz.</div>
    </div>
    <div class="field">
      <label class="choice"><input type="checkbox" name="integrationsOnly" value="1"${v.integrationsOnly ? ' checked' : ''}> Tylko integracje</label>
      <div class="hint">Klucz działa wyłącznie w integracjach, na przykład w konektorze Power Automate. Wysyłka przez
        /v1/messages i /v1/packages kończy się błędem, dzięki czemu klucz wklejony w Power Automate nie pozwala ominąć
        limitu części, ochrony przed burzą ani dziennika integracji. Opcja jest zalecana dla klucza konektora.</div>
    </div>
    ${mode === 'edit' ? `<div class="field">
      <label for="webhookSecret">Sekret webhooka</label>
      <input id="webhookSecret" name="webhookSecret" type="password" autocomplete="off">
      <div class="hint">Puste pole zostawia dotychczasowy sekret</div>
    </div>` : ''}
    <div class="field">
      <label for="expiresOn">Ważny do</label>
      <input id="expiresOn" name="expiresOn" type="date" value="${esc(v.expiresOn)}">
      <label class="choice"><input type="checkbox" name="noExpiry" value="1"${v.noExpiry ? ' checked' : ''}> Nie wygasa (niezalecane)</label>
      <div class="hint">Po tej dacie żądania z tym kluczem otrzymują odpowiedź 401. Przedłużenie polega na zmianie daty, bez generowania nowego klucza.</div>
    </div>
    ${linkFields(links)}`;
}

export function newKeyPage(choice: AccountChoice, error: string | null = null,
                           values: KeyFormValues = NEW_KEY_VALUES(choice),
                           links: LinkSection = { values: NEW_LINK_VALUES, domains: [] }): string {
  return `<div class="head">
    <div>
      <h1 class="h1">Nowy klucz API</h1>
      <p class="sub">Konto ${esc(choice.row.name)} · ${esc(choice.row.login)}</p>
    </div>
  </div>
  <div class="scroll">
    ${error === null ? '' : `<div class="warn">${esc(error)}</div>`}
    <div class="panel" style="max-width: 560px;">
      <form class="form" method="post" action="/klucze">
        <input type="hidden" name="accountId" value="${esc(choice.row.id)}">
        ${keyFields(choice, values, 'new', links)}
        <div><button class="btn btn-p" type="submit">Wygeneruj klucz</button></div>
      </form>
    </div>
  </div>`;
}

/** Integracje klucza obok formularza: przed odwołaniem klucza trzeba wiedzieć, co na nim wisi. */
function integrationsPanel(integrations: IntegrationRow[]): string {
  const rows = integrations.length === 0
    ? '<tr><td class="dim" colspan="3">Żadna integracja nie korzysta z tego klucza.</td></tr>'
    : integrations.map((i) => `<tr>
        <td><a href="/integracje/${esc(i.id)}">${esc(i.name)}</a></td>
        <td><span class="tag">${esc(kindLabel(i.kind))}</span></td>
        <td>${i.enabled === 1 ? '<span class="st"><span class="dot dot-ok"></span>włączona</span>' : '<span class="st"><span class="dot dot-dim"></span>wyłączona</span>'}</td>
      </tr>`).join('');
  return `<div class="panel" style="max-width: 560px;">
      <div class="panel-h"><div class="lab">Integracje na tym kluczu</div><a href="/integracje/nowa">Dodaj</a></div>
      <table><tr><th>Nazwa</th><th style="width: 90px;">Kierunek</th><th style="width: 110px;">Stan</th></tr>${rows}</table>
    </div>`;
}

export function editKeyPage(choice: AccountChoice, row: ApiKeyRow, error: string | null = null,
                            values: KeyFormValues = valuesOf(row), integrations: IntegrationRow[] = [],
                            links: LinkSection = { values: NEW_LINK_VALUES, domains: [] }): string {
  return `<div class="head">
    <div>
      <div class="crumb"><a href="/klucze">Klucze API</a> / edycja</div>
      <h1 class="h1">${esc(row.name)}</h1>
      <p class="sub">Konto ${esc(choice.row.name)} · prefiks ${esc(shortened(row.keyPrefix))}</p>
    </div>
  </div>
  <div class="scroll">
    ${error === null ? '' : `<div class="warn">${esc(error)}</div>`}
    <div class="panel" style="max-width: 560px;">
      <form class="form" method="post" action="/klucze/${esc(row.id)}/edytuj">
        ${keyFields(choice, values, 'edit', links)}
        <div><button class="btn btn-p" type="submit">Zapisz klucz</button></div>
      </form>
    </div>
    ${integrationsPanel(integrations)}
  </div>`;
}
