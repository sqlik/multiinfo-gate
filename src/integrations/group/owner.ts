import type { SmsGroupIntegration } from '../pipeline.ts';
import { groupSender } from './members.ts';
import { matchPrefix, prefixProblem } from './prefix.ts';

/** Odebrany SMS w postaci potrzebnej do ustalenia właściciela; `from` jak z odbiornika (`normalizeSender`). */
export interface OwnerEvent { kind: string; text: string; from: string }

/** Grupa z problemem prefiksu (reguła z 1.15 albo znacznik duplikatu) nie działa. */
export const groupHasPrefixProblem = (g: SmsGroupIntegration): boolean => prefixProblem(g.config, g.prefixDuplicate === 1) !== null;

/**
 * Właściciel odebranego SMS-a: klucz grupy bez problemu prefiksu, której uprawniony nadawca napisał SMS
 * zaczynający się od jej prefiksu. SMS z samym prefiksem też należy do grupy. O przynależności decydują
 * wyłącznie nadawca i prefiks, a nie dalszy wynik grupy (zaległość, burza, warunek). Prefiks jest unikalny
 * i nie zawiera spacji ani dwukropka, dlatego pasuje najwyżej jedna grupa. Czyste funkcje bez zapisu:
 * ustalenie nie może cofnąć zapisu SMS-a.
 */
export function claimInbound(groups: SmsGroupIntegration[], event: OwnerEvent): { keyId: number; groupId: number } | null {
  if (event.kind !== 'text') return null;
  for (const g of groups) {
    if (groupHasPrefixProblem(g)) continue;
    if (groupSender(g.config, event.from) === null) continue;
    const match = matchPrefix(event.text, g.config.prefix);
    if (!match.ok && match.reason === 'no_prefix') continue;
    return { keyId: g.apiKeyId, groupId: g.id };
  }
  return null;
}

/**
 * Grupy bez problemu prefiksu, które poza grupą-właścicielem także przyjęłyby SMS. Przy prefiksie unikalnym nie ma
 * takich grup; powstają wyłącznie po zmianie bazy z pominięciem panelu, do najbliższego startu bramki, który oznacza
 * je jako duplikaty. Taka grupa nie rozsyła SMS-a i zapisuje wpis z nazwą grupy-właściciela.
 */
export function shadowedGroups(groups: SmsGroupIntegration[], event: OwnerEvent, ownerGroupId: number): SmsGroupIntegration[] {
  return groups.filter((g) => g.id !== ownerGroupId && claimInbound([g], event) !== null);
}

/**
 * Grupy z problemem prefiksu, do których SMS trafiłby przed 1.15: uprawniony nadawca i początek treści zgodny
 * z dotychczasowym prefiksem, a przy pustym prefiksie każda niepusta treść. Tylko te SMS-y zostawiają wpis
 * w dzienniku grupy, dlatego odpowiedzi klientów ani SMS-y innych grup go nie wypełniają.
 */
export function prefixHits(groups: SmsGroupIntegration[], event: OwnerEvent): SmsGroupIntegration[] {
  if (event.kind !== 'text') return [];
  return groups.filter((g) => groupHasPrefixProblem(g)
    && groupSender(g.config, event.from) !== null
    && matchPrefix(event.text, g.config.prefix).ok);
}
