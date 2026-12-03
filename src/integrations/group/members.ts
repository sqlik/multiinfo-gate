import { InvalidPhoneError, isValidOrig, normalizeRecipient, stripPhone } from '../../text/phone.ts';
import { GROUP_LIMITS, type GroupMember, type SmsGroupConfig } from '../config.ts';
import { foldText } from './prefix.ts';

export type MemberLines = { ok: true; members: GroupMember[] } | { ok: false; error: string };

/** Najdłuższy wiersz listy: numer z odstępami i nazwa do 40 znaków mieszczą się z dużym zapasem. */
const MAX_LINE = 200;
/** Część numeru: cyfry, spacje, plusy, myślniki, nawiasy i kropki. */
const PHONE_PART = /^[\d\s+().-]+$/;

/**
 * Wiersz formularza: numer, a od pierwszej litery nazwa do końca wiersza. Podział po indeksie
 * pierwszej litery zamiast jednego wyrażenia z nakładającymi się powtórzeniami: wiersz z tysiącami
 * spacji nie blokuje procesu bramki. Wiersz, którego początek nie jest numerem, idzie w całości do
 * normalizacji, żeby komunikat mówił o numerze.
 */
function splitLine(line: string): [string, string] {
  const at = line.search(/\p{L}/u);
  if (at === -1) return [line, ''];
  const head = line.slice(0, at);
  return at > 0 && PHONE_PART.test(head) ? [head.trimEnd(), line.slice(at).trim()] : [line, ''];
}

/**
 * Lista członków z pola formularza, jeden numer w wierszu, po numerze opcjonalna nazwa.
 * Numery są normalizowane z kodem kraju konta, powtórzony numer znika razem z drugą nazwą.
 * Linia bez dopasowania idzie w całości do normalizacji, żeby komunikat mówił o numerze.
 */
export function parseMemberLines(raw: string, countryCode: string): MemberLines {
  const members: GroupMember[] = [];
  const seen = new Set<string>();
  const lines = raw.split(/\r?\n/).map((l) => l.trim());
  for (const [index, line] of lines.entries()) {
    if (line === '') continue;
    if (line.length > MAX_LINE) return { ok: false, error: `Wiersz ${index + 1} listy numerów liczy więcej niż ${MAX_LINE} znaków.` };
    const [rawPhone, name] = splitLine(line);
    let phone: string;
    try {
      phone = normalizeRecipient(rawPhone, countryCode);
    } catch (e) {
      const reason = e instanceof InvalidPhoneError && e.reason ? `: ${e.reason}` : '';
      return { ok: false, error: `Numer „${line}” jest nieprawidłowy${reason}.` };
    }
    if (name.length > GROUP_LIMITS.name) return { ok: false, error: `Nazwa przy numerze ${phone} liczy więcej niż ${GROUP_LIMITS.name} znaków.` };
    if (seen.has(phone)) continue;
    seen.add(phone);
    members.push({ phone, name });
  }
  return { ok: true, members };
}

/** Odwrotność `parseMemberLines` do formularza: `48601000001 Anna Nowak`, jeden w wierszu. */
export const memberLines = (members: GroupMember[]): string => members.map((m) => (m.name ? `${m.phone} ${m.name}` : m.phone)).join('\n');

export type OrigLines = { ok: true; origs: string[] } | { ok: false; error: string };

/**
 * Postać nadpisu do porównania: ta sama, w jakiej odbiornik zapisuje nadawcę alfanumerycznego
 * (`normalizeSender` spada na `stripPhone`, więc „Firma X” przychodzi jako „FirmaX”), bez plusów na początku
 * (odbiornik zdejmuje jeden, więc „++Info” przychodzi jako „+Info”), bez względu na wielkość liter
 * i polskie znaki, tak jak prefiks: alfabet GSM nadawcy nie zawiera polskich liter.
 */
export const origKey = (s: string): string => foldText(stripPhone(s).replace(/^\++/, ''));

/** Lista nadpisów z pola formularza, jeden w wierszu; powtórzenie według `origKey` zapisuje się raz, w pierwszym zapisie. */
export function parseOrigLines(raw: string): OrigLines {
  const origs: string[] = [];
  const seen = new Set<string>();
  for (const [index, line] of raw.split(/\r?\n/).map((l) => l.trim()).entries()) {
    if (line === '') continue;
    if (line.length > MAX_LINE) return { ok: false, error: `Wiersz ${index + 1} listy nadpisów liczy więcej niż ${MAX_LINE} znaków.` };
    if (!isValidOrig(line)) return { ok: false, error: `Nadpis „${line}” jest nieprawidłowy. Nadpis liczy od 1 do ${GROUP_LIMITS.origLength} znaków i zawiera co najmniej jedną literę.` };
    const key = origKey(line);
    if (seen.has(key)) continue;
    seen.add(key);
    origs.push(line);
  }
  return { ok: true, origs };
}

/** Odwrotność `parseOrigLines` do formularza: jeden nadpis w wierszu. */
export const origLines = (origs: string[]): string => origs.join('\n');

/**
 * Nadawca z listy właściwej dla trybu albo null, gdy nadawca nie ma prawa pisać. W trybie `system`
 * porównanie idzie po postaci z odbiornika (`origKey`), a nazwą nadawcy jest nadpis w zapisie administratora.
 */
export function groupSender(config: SmsGroupConfig, from: string): GroupMember | null {
  if (config.mode === 'system') {
    const key = origKey(from);
    const orig = config.origs.find((o) => origKey(o) === key);
    return orig === undefined ? null : { phone: from, name: orig };
  }
  const list = config.mode === 'closed' ? config.members : config.senders;
  return list.find((m) => m.phone === from) ?? null;
}

/** Odbiorcy jednego SMS-a: `lists` i `system` to cała lista odbiorców, `closed` to członkowie bez nadawcy; zawsze bez powtórzeń. */
export function groupRecipients(config: SmsGroupConfig, from: string): string[] {
  const phones = config.mode === 'closed' ? config.members.map((m) => m.phone).filter((p) => p !== from) : config.recipients.map((m) => m.phone);
  return [...new Set(phones)];
}
