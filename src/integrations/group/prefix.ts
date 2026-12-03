import { GROUP_LIMITS, hasHiddenPrefixChar, prefixLength, type SmsGroupConfig } from '../config.ts';
import { toGsm } from '../templates.ts';

/** Postać do porównania prefiksu: polskie znaki sprowadzone do łacińskich, małe litery. „Łódź” i „lodz” to ten sam prefiks. */
export const foldText = (text: string): string => toGsm(text).toLowerCase();

/** Dwa prefiksy są tym samym prefiksem, gdy zgadzają się po `foldText`: „Serwis” i „serwis”, „Łódź” i „lodz”. */
export const samePrefix = (a: string, b: string): boolean => foldText(a) === foldText(b);

/** Problem z prefiksem grupy według reguły z 1.15; grupa z problemem nie rozsyła i nie zabiera SMS-ów innym kluczom. */
export type PrefixProblem = 'missing' | 'colon' | 'invalid' | 'duplicate';

/**
 * Reguła prefiksu: obowiązkowy, bez dwukropka, bez białych znaków, do `GROUP_LIMITS.prefix` znaków,
 * bez znaków niewidocznych, sterujących i domyślnie ignorowanych, w trybie `system` co najmniej `GROUP_LIMITS.systemPrefixMin` grafemów.
 * `duplicate` oznacza trwały znacznik duplikatu z `integrations.prefix_duplicate`. Długość liczona jak
 * w formularzu i w schemacie: limit górny po `length`, minimum trybu `system` po grafemach.
 */
export function prefixProblem(config: Pick<SmsGroupConfig, 'prefix' | 'mode'>, duplicate: boolean): PrefixProblem | null {
  const { prefix } = config;
  if (prefix === '') return 'missing';
  if (prefix.includes(':')) return 'colon';
  if (/\s/.test(prefix) || prefix.length > GROUP_LIMITS.prefix || hasHiddenPrefixChar(prefix)) return 'invalid';
  if (config.mode === 'system' && prefixLength(prefix) < GROUP_LIMITS.systemPrefixMin) return 'invalid';
  return duplicate ? 'duplicate' : null;
}

/**
 * Grupa, która zachowała prefiks duplikatu: `{ name }` z nazwą albo `{ name: null }`, gdy nazwy nie wolno pokazać
 * (agent innego klucza). `null`: prefiksu nie rezerwuje już żadna grupa, bo grupa, która go zachowała, została
 * usunięta albo zmieniła prefiks. Znacznik duplikatu zostaje, a grupę przywraca sam zapis formularza.
 */
export type PrefixHolder = { name: string | null } | null;

/** Przyczyna duplikatu, którego prefiksu nie rezerwuje już żadna grupa. */
export const PREFIX_RELEASED_REASON = 'prefiks zwolniony przez inną grupę';

/** Przyczyna do dziennika grupy, panelu i komunikatu agenta. `holder` dotyczy wyłącznie duplikatu. */
export function prefixProblemReason(problem: PrefixProblem, holder: PrefixHolder): string {
  switch (problem) {
    case 'missing': return 'grupa bez prefiksu';
    case 'colon': return 'prefiks zawiera dwukropek';
    case 'invalid': return 'prefiks niezgodny z zasadami grupy';
    case 'duplicate':
      if (holder === null) return PREFIX_RELEASED_REASON;
      return holder.name === null ? 'prefiks używany przez inną grupę' : `prefiks używany przez grupę ${holder.name}`;
  }
}

/**
 * Przyczyna problemu prefiksu grupy albo null, gdy grupa nie ma problemu. `holderName` podaje nazwę grupy, która
 * zachowała prefiks duplikatu (`IntegrationsRepo.prefixHolderName`); brak nazwy oznacza prefiks zwolniony.
 */
export function groupPrefixReason(
  group: { id: number; config: Pick<SmsGroupConfig, 'prefix' | 'mode'>; prefixDuplicate: number }, holderName: (id: number) => string | null,
): string | null {
  const problem = prefixProblem(group.config, group.prefixDuplicate === 1);
  if (problem === null) return null;
  const holder = problem === 'duplicate' ? holderName(group.id) : null;
  return prefixProblemReason(problem, holder === null ? null : { name: holder });
}

export type PrefixMatch = { ok: true; body: string } | { ok: false; reason: 'no_prefix' | 'empty' };

/**
 * Dopasowanie prefiksu do treści SMS-a. Białe znaki z początku są zdjęte, porównanie idzie po
 * `foldText`, a bezpośrednio po prefiksie musi stać koniec tekstu, biały znak albo dwukropek:
 * „serwisant awaria” nie uruchamia grupy „serwis”. Pusty prefiks przepuszcza każdą treść.
 * Treść wraca z oryginalnymi znakami i wielkością liter, bez dwukropka i białych znaków po prefiksie.
 */
export function matchPrefix(text: string, prefix: string): PrefixMatch {
  const trimmed = text.replace(/^\s+/, '');
  if (prefix === '') {
    const body = trimmed.trim();
    return body === '' ? { ok: false, reason: 'empty' } : { ok: true, body };
  }
  const candidate = trimmed.slice(0, prefix.length);
  if (foldText(candidate) !== foldText(prefix)) return { ok: false, reason: 'no_prefix' };
  const rest = trimmed.slice(prefix.length);
  if (rest !== '' && !/^[\s:]/.test(rest)) return { ok: false, reason: 'no_prefix' };
  const body = rest.replace(/^\s*:?/, '').trim();
  return body === '' ? { ok: false, reason: 'empty' } : { ok: true, body };
}
