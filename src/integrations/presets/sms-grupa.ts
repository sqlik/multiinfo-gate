import type { Preset } from './types.ts';

/** SMS do grupy: jedyna pozycja katalogu dla rodzaju `sms_group`; formularz prosty zbiera listy, prefiks i treść. */
export const smsGrupa: Preset = {
  id: 'sms-grupa',
  name: 'SMS do grupy',
  blurb: 'Jeden SMS na numer bramki, rozesłany do stałej listy numerów',
  kinds: ['sms_group'],
  fields: [],
  smsGroup: {},
  warning: 'Każdy odbiorca otrzymuje osobną wiadomość. Jeden SMS do grupy 20 numerów oznacza 20 wiadomości na koncie.',
  sampleSource: 'Przepływ własny bramki, 2026-10-30',
  guide: `Pisać mogą wyłącznie numery albo nadpisy z listy uprawnionych, a w grupie zamkniętej członkowie grupy. SMS od innego nadawcy zostaje bez odpowiedzi i bez wysyłki. Dziennik integracji odnotowuje go jako pominięty.

W trybie „Nadawca z systemu” pisze aplikacja, która wysyła SMS z nadpisem, na przykład przez Twilio. Nadpis nie potwierdza tożsamości nadawcy, dlatego prefiks jest w tym trybie obowiązkowy i liczy co najmniej 5 znaków. Potwierdzenie do nadawcy nie jest dostępne, ponieważ na nadpis nie można odpowiedzieć.

Prefiks jest słowem na początku SMS-a, które wybiera grupę. Bramka zdejmuje je z treści i rozsyła resztę. Po zapisie \`serwis awaria pompy\` i po zapisie \`Serwis: awaria pompy\` odbiorcy otrzymują ten sam SMS o treści \`awaria pompy\`. Wielkość liter nie ma znaczenia. Poza trybem „Nadawca z systemu” puste pole prefiksu oznacza, że każdy SMS od uprawnionego numeru trafia do grupy.

Druga grupa, na przykład biuro obok ekipy serwisowej, to druga integracja na tym samym kluczu i tej samej usłudze, z innym prefiksem.

Numer na liście uprawnionych wysyła na koszt konta do wszystkich odbiorców. Lista ma być krótka, a numer zgubionego telefonu należy z niej usunąć.`,
};
