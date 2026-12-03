import type { StartupReason } from './startup/reason.ts';

/** Artykuł „Rozwiązywanie problemów” w dokumentacji publicznej. */
export const TROUBLESHOOTING_URL = 'https://sqlik.github.io/multiinfo-gate/problemy/';

/** Rozdział „Konto Microsoft 365” w artykule o uruchomieniu; formularz konta odsyła do niego z instrukcji. */
export const M365_DOCS_URL = 'https://sqlik.github.io/multiinfo-gate/uruchomienie/#48-konto-microsoft-365';

/** Artykuł „Skracacz linków”; formularz domeny odsyła do niego przy rekordach DNS. */
export const LINKS_DOCS_URL = 'https://sqlik.github.io/multiinfo-gate/skracacz/';

/** Artykuł „Agenci AI”; formularz integracji Agent AI odsyła do niego z przewodnika. */
export const AGENTS_DOCS_URL = 'https://sqlik.github.io/multiinfo-gate/agenci-ai/';

/**
 * Stałe kotwice punktów artykułu (`{#…}` w docs/problemy.md); panel i dziennik odsyłają do nich wprost.
 * Zgodność z artykułem pilnuje test docs-links.
 */
export const PROBLEM_ANCHORS = [
  'panel-nie-odpowiada', 'pierwsze-konto', 'logowanie-wraca', 'kod-odrzucony', 'blad-wewnetrzny',
  'klucz-glowny', 'klucz-nieprawidlowy', 'klucz-czesciowy', 'kopia-przed-aktualizacja', 'baza-z-nowszego-wydania',
  'brak-miejsca', 'uprawnienia', 'uszkodzona-baza', 'nieudana-migracja', 'awaria-startu',
  'zajety-port', 'po-aktualizacji', 'blad-konfiguracji-integracji', 'sms-od-abonentow', 'rozsylka-bez-potwierdzenia', 'wersja-node', 'zgloszenie',
  'microsoft-365', 'm365-wymaga-logowania', 'm365-adres-przekierowania', 'm365-zgoda', 'm365-dostep-warunkowy',
  'm365-skrzynka', 'm365-smtp', 'm365-nadawca', 'm365-spam', 'skracacz-sprawdzenie-domeny', 'serwer-krotkich-linkow',
  'link-wygasl', 'linki-bez-otwarc', 'link-niezamieniony',
  'agenci-ai', 'agent-kod', 'agent-narzedzia', 'agent-widoki', 'agent-adres-bramki', 'agent-limit',
  'rozsylka-po-terminie', 'plik-nie-wczytuje', 'plik-polskie-znaki', 'grupa-prefiks',
] as const;

export type ProblemAnchor = typeof PROBLEM_ANCHORS[number];

export function problemUrl(anchor: ProblemAnchor): string {
  return `${TROUBLESHOOTING_URL}#${anchor}`;
}

/** Punkt artykułu opisujący daną przyczynę awarii startu. */
export const REASON_ANCHOR: Record<StartupReason, ProblemAnchor> = {
  key_mismatch: 'klucz-glowny',
  key_invalid: 'klucz-nieprawidlowy',
  backup_failed: 'kopia-przed-aktualizacja',
  newer_database: 'baza-z-nowszego-wydania',
  disk_full: 'brak-miejsca',
  permissions: 'uprawnienia',
  corrupt: 'uszkodzona-baza',
  migration_failed: 'nieudana-migracja',
  unknown: 'awaria-startu',
};
