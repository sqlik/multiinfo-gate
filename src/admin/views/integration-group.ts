import { GROUP_LIMITS, GROUP_MODES, type GroupMode } from '../../integrations/config.ts';
import { SYSTEM_CONFIRM_NOTE } from '../../integrations/group/confirm.ts';
import type { SmsGroupPreview } from '../../integrations/pipeline.ts';
import type { GroupFormValues } from '../group-form.ts';
import { checkbox, GUARD_WORDS, guideHtml, kindLabel, radio, ruleRows, sectionBasics, sectionGuard, textarea, type FormContext } from './integrations.ts';
import { esc } from './layout.ts';

export interface GroupFormOptions {
  mode: 'prosty' | 'zaawansowany';
  error?: string;
  preview?: SmsGroupPreview;
  /** Dlaczego formularz otworzył się zaawansowany, choć proszono o prosty. */
  note?: string;
}

const hint = (text: string) => `<div class="hint">${esc(text)}</div>`;
const MEMBER_HINT = 'Jeden numer w wierszu, po numerze opcjonalna nazwa, na przykład 601 000 001 Anna Nowak';
/** Nazwy trybów grupy w formularzu i w dzienniku zdarzeń panelu. */
export const GROUP_MODE_LABELS: Record<GroupMode, string> = { lists: 'Osobne listy', closed: 'Grupa zamknięta', system: 'Nadawca z systemu' };

/** Spec 6.1: ostrzeżenie trybu „Nadawca z systemu” bezpośrednio pod wyborem trybu. */
const SYSTEM_WARNING = 'Nadpis nie potwierdza tożsamości nadawcy. Sieć komórkowa sprawdza kartę SIM telefonu, ale nie sprawdza nadpisu. Każdy, kto zna nadpis, może go ustawić w dowolnej bramce SMS i wysłać wiadomość na numer bramki. Przed rozesłaniem cudzej wiadomości na koszt konta chroni wyłącznie prefiks, którego nie znają osoby postronne.';

function modeSwitch(ctx: FormContext, mode: 'prosty' | 'zaawansowany'): string {
  const base = ctx.row ? `/integracje/${ctx.row.id}/edytuj` : `/integracje/nowa?rodzaj=sms_group&ustawienie=${ctx.preset.id}`;
  const join = base.includes('?') ? '&' : '?';
  return `<div class="bar" style="gap: 10px; margin-bottom: 12px; align-items: center;">
    <div class="seg">
      <a href="${esc(`${base}${join}tryb=prosty`)}"${mode === 'prosty' ? ' class="on"' : ''}>Prosty</a>
      <a href="${esc(`${base}${join}tryb=zaawansowany`)}"${mode === 'zaawansowany' ? ' class="on"' : ''}>Zaawansowany</a>
    </div>
    <span class="dim" style="font-size: 12px;">${mode === 'prosty'
      ? 'Listy numerów albo nadpisów, prefiks, treść, limit części i potwierdzenie. Tryb zaawansowany udostępnia warunek, szablon Liquid i ochronę przed burzą.'
      : 'Warunek, szablon Liquid, ochrona przed burzą, dziennik i próbka.'}</span>
  </div>`;
}

/**
 * Spec 6.1 p. 2 i 1.14 spec 6.1: tryb trzema polami opcji, listy trybów; pola trybu nieaktywnego chowa skrypt panelu,
 * bez skryptu wszystkie są widoczne. Odbiorców mają osobne listy i nadawca z systemu, dlatego ich blok stoi osobno.
 */
function sectionWho(v: GroupFormValues): string {
  return `<details open>
    <summary>Kto i do kogo</summary>
    <div class="field">
      <label>Tryb grupy</label>
      <div class="choices">${GROUP_MODES.map((m) => radio('mode', m, v.mode, GROUP_MODE_LABELS[m])).join('')}</div>
      ${hint('Osobne listy: wskazane numery piszą, inne numery odbierają. Grupa zamknięta: jedna lista członków, każdy pisze do pozostałych. Nadawca z systemu: aplikacja wysyła SMS z nadpisem, na przykład przez Twilio, a bramka rozsyła go do listy odbiorców.')}
    </div>
    <div data-show="mode=system">
      <div class="warn">${esc(SYSTEM_WARNING)}</div>
      <div class="field">
        ${checkbox('originAck', v.originAck, 'Rozumiem, że nadpis nie potwierdza tożsamości nadawcy')}
      </div>
    </div>
    <div data-show="mode=lists">
      <div class="field">
        <label for="senders">Numery uprawnione do pisania</label>
        ${textarea('senders', v.senders, 4, ' placeholder="601 000 001 Anna Nowak\n601 000 002 Piotr Zieliński"')}
        ${hint(`${MEMBER_HINT}. Do 100 numerów.`)}
      </div>
    </div>
    <div data-show="mode=system">
      <div class="field">
        <label for="origs">Nadpisy uprawnione do pisania</label>
        ${textarea('origs', v.origs, 3, ' placeholder="Dyspozytor"')}
        ${hint(`Jeden nadpis w wierszu, do ${GROUP_LIMITS.origLength} znaków, do ${GROUP_LIMITS.origs} nadpisów. Wpisz nadpis ustawiony dla Twojej firmy w aplikacji wysyłającej. Nie wpisuj nadpisów testowych ani ogólnych, na przykład infoSMS z konta testowego Twilio, ponieważ korzystają z nich także inni nadawcy.`)}
      </div>
    </div>
    <div data-show="mode!=closed">
      <div class="field">
        <label for="recipients">Numery odbiorców</label>
        ${textarea('recipients', v.recipients, 6, ' placeholder="601 000 011 Marek Kowalski\n601 000 012\n601 000 013 Jan Wiśniewski"')}
        ${hint(`${MEMBER_HINT}. Do 500 numerów.`)}
      </div>
    </div>
    <div data-show="mode=closed">
      <div class="field">
        <label for="members">Numery członków</label>
        ${textarea('members', v.members, 6, ' placeholder="601 000 001 Anna Nowak\n601 000 002 Piotr Zieliński\n601 000 003"')}
        ${hint(`${MEMBER_HINT}. Od 2 do 500 numerów.`)}
      </div>
    </div>
  </details>`;
}

function sectionPrefix(v: GroupFormValues): string {
  return `<details open>
    <summary>Prefiks</summary>
    <div class="field">
      <label for="prefix">Słowo wybierające grupę</label>
      <input id="prefix" name="prefix" value="${esc(v.prefix)}" placeholder="serwis" maxlength="20" style="max-width: 240px;">
      ${hint('Prefiks jest pierwszym słowem SMS-a i wskazuje tę grupę. Po prefiksie następuje spacja albo dwukropek, a bramka porównuje prefiks bez względu na wielkość liter. Prefiks musi być unikalny w bramce. Gdy grupa jest włączona, SMS z tym prefiksem od uprawnionego nadawcy trafia wyłącznie do klucza API tej grupy.')}
      <div data-show="mode=system">${hint(`W tym trybie prefiks liczy co najmniej ${GROUP_LIMITS.systemPrefixMin} znaków. Działa jak hasło, dlatego wybierz słowo z liter i cyfr, którego nie używasz nigdzie indziej. Ustaw je na początku treści w aplikacji wysyłającej. Bramka zdejmuje prefiks, zanim roześle SMS.`)}</div>
    </div>
  </details>`;
}

function sectionText(v: GroupFormValues, advanced: boolean): string {
  return `<details open>
    <summary>Treść</summary>
    <div class="field">
      <label>Co otrzymują odbiorcy</label>
      <div class="choices">
        ${radio('textMode', 'body', v.textMode, 'Sama treść')}<span class="dim m" style="font-size: 12px;">awaria pompy w hali B</span>
        ${radio('textMode', 'sender_body', v.textMode, 'Nadawca i treść')}<span class="dim m" style="font-size: 12px;">Anna Nowak: awaria pompy w hali B</span>
        ${advanced ? radio('textMode', 'liquid', v.textMode, 'Szablon Liquid') : ''}
      </div>
      ${hint('Nadawcą jest nazwa przy numerze na liście, a bez nazwy numer albo nadpis')}
    </div>
    ${advanced ? `<div class="field">
      <label for="textTemplate">Szablon Liquid</label>
      ${textarea('textTemplate', v.textTemplate, 3, ' placeholder="{{ sender }} do grupy: {{ body }}"')}
      ${hint('Zmienne: body, prefix, sender, sender_name, recipients, from, to, text, serviceId, receivedAt, id, now, integration.name. Filtr sms_truncate: n skraca do n znaków.')}
    </div>` : ''}
    <div class="field">
      <label>Limit części</label>
      <div class="inline">
        <input name="maxParts" type="number" min="1" max="9" value="${esc(v.maxParts)}" style="width: 90px;">
        <div class="choices">${radio('overflow', 'truncate', v.overflow, 'skróć i wyślij')}${radio('overflow', 'reject', v.overflow, 'nie wysyłaj, zapisz błąd i powiadom')}</div>
      </div>
      ${hint('Każdy odbiorca otrzymuje tyle części, ile liczy wiadomość. Przy odrzuceniu nadawca z włączonym potwierdzeniem otrzymuje informację o długości.')}
    </div>
  </details>`;
}

function sectionConfirm(v: GroupFormValues): string {
  return `<details open>
    <summary>Potwierdzenie</summary>
    <div data-show="mode!=system">
      <div class="field">
        ${checkbox('confirmEnabled', v.confirmEnabled, 'Odsyłaj nadawcy potwierdzenie z liczbą odbiorców')}
        ${hint('Potwierdzenie jest zwykłą wiadomością konta i kosztuje jak każda. Trafia wyłącznie do numeru z listy, po rozesłaniu albo po odrzuceniu z powodu długości. SMS pominięty zostaje bez odpowiedzi.')}
      </div>
    </div>
    <div data-show="mode=system"><div class="field">${hint(SYSTEM_CONFIRM_NOTE)}</div></div>
  </details>`;
}

/**
 * Spec 6.5: w trybie `system` każdy SMS z nadpisem i prefiksem trafia do wszystkich odbiorców, więc podpowiedź o limicie burzy.
 * `data-show` stoi na zwykłym bloku: `display: flex` pola `.field` nadpisuje atrybut `hidden`.
 */
const GROUP_GUARD_WORDS = {
  ...GUARD_WORDS,
  extraField: `<div data-show="mode=system"><div class="field">${hint('Każdy SMS z uprawnionym nadpisem i prefiksem trafia do wszystkich odbiorców. Przy dużej liście warto obniżyć limit burzy.')}</div></div>`,
};

function sectionWhen(v: GroupFormValues): string {
  return `<details${v.rules.length > 0 || v.conditionMode === 'liquid' ? ' open' : ''}>
    <summary>Kiedy wysyłać</summary>
    <div class="field">
      <div class="choices">${radio('conditionMode', 'builder', v.conditionMode, 'Reguły')}${radio('conditionMode', 'liquid', v.conditionMode, 'Wyrażenie Liquid')}</div>
    </div>
    <div class="field">
      <label>Reguły</label>
      ${ruleRows(v.rules, 'pole, np. body albo sender')}
      ${hint('Bez reguł bramka rozsyła każdy SMS od uprawnionego nadawcy z prefiksem. Wszystkie reguły muszą być spełnione. Pola: body, prefix, sender, sender_name, from, text.')}
    </div>
    <div class="field">
      <label for="conditionExpr">Wyrażenie</label>
      ${textarea('conditionExpr', v.conditionExpr, 2, ' placeholder="{% if body contains \'pilne\' %}tak{% endif %}"')}
      ${hint('Pusty wynik, false albo 0 oznacza „nie wysyłaj”')}
    </div>
  </details>`;
}

function sectionSample(v: GroupFormValues): string {
  return `<details open>
    <summary>Próbka do sprawdzenia</summary>
    <div class="field">
      <label for="sampleFrom">Numer albo nadpis nadawcy</label>
      <input id="sampleFrom" name="sampleFrom" value="${esc(v.sampleFrom)}" placeholder="pierwszy numer albo nadpis z listy" style="max-width: 240px;">
    </div>
    <div class="field">
      <label for="sampleText">Treść SMS-a</label>
      ${textarea('sampleText', v.sampleText, 2, ' placeholder="serwis Awaria pompy w hali B, proszę o kontakt"')}
      ${hint('Przycisk „Sprawdź” pokazuje, czy nadawca jest na liście, czy prefiks pasuje, kto otrzyma SMS i jak będzie wyglądał. Niczego nie wysyła ani nie zapisuje. Puste pola oznaczają pierwszy numer albo nadpis z listy i przykładową treść z prefiksem.')}
    </div>
  </details>`;
}

function previewPanel(p: SmsGroupPreview): string {
  const rows: string[] = [];
  rows.push(`<div>Nadawca</div><div>${p.senderAllowed ? '<span class="st"><span class="dot dot-ok"></span>Nadawca na liście</span>' : '<span class="st"><span class="dot dot-fail"></span>Nadawca spoza listy: wiadomość zostałaby pominięta</span>'}</div>`);
  rows.push(`<div>Prefiks</div><div>${p.prefixMatched ? '<span class="st"><span class="dot dot-ok"></span>Prefiks pasuje</span>' : '<span class="st"><span class="dot dot-fail"></span>Prefiks nie pasuje: wiadomość zostałaby pominięta</span>'}</div>`);
  rows.push(`<div>Treść po zdjęciu prefiksu</div><div>${p.body === '' ? '<span class="dim">pusta</span>' : `<pre class="m" style="white-space: pre-wrap; margin: 0;">${esc(p.body)}</pre>`}</div>`);
  rows.push(`<div>Odbiorcy</div><div class="m">${p.recipients.length > 0 ? `${esc(p.recipients.join(', '))} <span class="dim">(${esc(p.recipients.length)})</span>` : '<span class="fail">brak</span>'}</div>`);
  rows.push(`<div>SMS</div><div>${p.text ? `<div class="ruler" style="padding: 0 0 4px;">${esc(p.text)}</div>` : '<span class="dim">pusty</span>'}</div>`);
  rows.push(`<div>Części</div><div class="m">${esc(p.parts)}</div>`);
  const confirm = p.confirmUnavailable ? `<span class="dim">${esc(SYSTEM_CONFIRM_NOTE)}</span>` : p.confirm === null ? '<span class="dim">wyłączone</span>' : `<span class="m">${esc(p.confirm)}</span>`;
  rows.push(`<div>Potwierdzenie</div><div>${confirm}</div>`);
  return `<div class="panel" style="max-width: 760px;">
    <div class="panel-h"><div class="lab">Podgląd z próbki</div><div class="m dim">bez zapisu i bez wysyłki</div></div>
    ${p.error === null ? '' : `<div class="warn">${esc(p.error)}</div>`}
    <div class="kv">${rows.join('')}</div>
  </div>`;
}

export function groupFormPage(ctx: FormContext, v: GroupFormValues, opts: GroupFormOptions): string {
  const edit = ctx.row !== undefined;
  const advanced = opts.mode === 'zaawansowany';
  const action = edit ? `/integracje/${ctx.row!.id}/edytuj` : '/integracje';
  const guide = ctx.preset.guide === '' ? '' : `<details class="panel" style="max-width: 760px; padding: 0;">
      <summary style="padding: 12px 16px;">Jak działa SMS do grupy</summary>
      <div class="guide" style="padding: 0 16px 12px; font-size: 12.5px; line-height: 1.55;">${guideHtml(ctx.preset.guide)}</div>
    </details>`;
  const crumbTail = edit ? 'edycja' : `<a href="/integracje/nowa">nowa</a> / ${esc(kindLabel('sms_group'))}`;
  return `<div class="head">
    <div>
      <div class="crumb"><a href="/integracje">Integracje</a> / ${crumbTail}</div>
      <h1 class="h1">${edit ? esc(ctx.row!.name) : 'Nowa grupa'}</h1>
      <p class="sub">${esc(kindLabel('sms_group'))} · ${esc(ctx.preset.name)}</p>
    </div>
  </div>
  <div class="scroll">
    ${modeSwitch(ctx, opts.mode)}
    ${opts.note ? `<div class="warn">${esc(opts.note)}</div>` : ''}
    ${opts.error ? `<div class="warn">${esc(opts.error)}</div>` : ''}
    ${guide}
    ${opts.preview ? previewPanel(opts.preview) : ''}
    <div class="panel" style="max-width: 760px;">
      <form class="form" method="post" action="${action}" autocomplete="off">
        <input type="hidden" name="kind" value="sms_group">
        <input type="hidden" name="preset" value="${esc(ctx.preset.id)}">
        <input type="hidden" name="tryb" value="${opts.mode}">
        ${sectionBasics(ctx, v)}
        ${sectionWho(v)}
        ${sectionPrefix(v)}
        ${sectionText(v, advanced)}
        ${sectionConfirm(v)}
        ${advanced ? sectionWhen(v) : '<input type="hidden" name="conditionMode" value="builder">'}
        ${advanced ? sectionGuard(v, GROUP_GUARD_WORDS) : `<input type="hidden" name="throttleLimit" value="${esc(v.throttleLimit)}"><input type="hidden" name="throttleWindow" value="${esc(v.throttleWindow)}"><input type="hidden" name="eventLogLimit" value="${esc(v.eventLogLimit)}">${v.storePayloads ? '<input type="hidden" name="storePayloads" value="1">' : ''}`}
        ${advanced ? sectionSample(v) : ''}
        ${ctx.preset.warning ? `<div class="notice">${esc(ctx.preset.warning)}</div>` : ''}
        <div class="bar">
          <button class="btn btn-s" type="submit" name="action" value="sprawdz">Sprawdź</button>
          <button class="btn btn-p" type="submit" name="action" value="zapisz">${edit ? 'Zapisz grupę' : 'Utwórz grupę'}</button>
        </div>
      </form>
    </div>
  </div>`;
}
