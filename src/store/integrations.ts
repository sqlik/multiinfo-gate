import { randomBytes } from 'node:crypto';
import type { Database } from 'better-sqlite3';
import { decryptSecret, encryptSecret } from '../secrets/crypto.ts';
import {
  parseConfig, type AgentConfig, type InboundConfig, type IntegrationConfig, type MailInConfig, type IntegrationKind, type IntegrationSecrets,
  type OutboundConfig, type OutboundEvent, type SmsGroupConfig,
} from '../integrations/config.ts';
import { foldText, prefixProblem, samePrefix } from '../integrations/group/prefix.ts';

export interface IntegrationRow {
  id: number; name: string; kind: IntegrationKind; apiKeyId: number; serviceId: string | null; orig: string | null;
  preset: string; enabled: 0 | 1; hookId: string | null; config: IntegrationConfig; storePayloads: 0 | 1;
  lastEventAt: string | null; createdAt: string; updatedAt: string;
  /** Grupa SMS: 1 = inna grupa zachowała ten sam prefiks, dlatego ta nie działa do zapisu formularza (1.15). */
  prefixDuplicate: 0 | 1;
}

export interface IntegrationInput {
  name: string; kind: IntegrationKind; apiKeyId: number; serviceId: string | null; orig: string | null; preset: string;
  enabled: 0 | 1; config: IntegrationConfig; secrets: IntegrationSecrets; storePayloads: 0 | 1; createdAt: Date;
}

export interface IntegrationPatch {
  name: string; serviceId: string | null; orig: string | null; preset: string; enabled: 0 | 1;
  config: IntegrationConfig; storePayloads: 0 | 1;
  /** Pominięte = bez zmian; klucz z pustą wartością usuwa ten sekret; inne nadpisują. */
  secrets?: IntegrationSecrets;
}

interface Raw {
  id: number; name: string; kind: IntegrationKind; api_key_id: number; service_id: string | null; orig: string | null;
  preset: string; enabled: 0 | 1; hook_id: string | null; config: string; store_payloads: 0 | 1;
  last_event_at: string | null; created_at: string; updated_at: string; prefix_duplicate: 0 | 1;
}

/** Kolumna `secrets_enc` nie jest tu wymieniona - sekrety nie opuszczają bazy poza `secrets()`. */
const COLUMNS = 'id, name, kind, api_key_id, service_id, orig, preset, enabled, hook_id, config, store_payloads, last_event_at, created_at, updated_at, prefix_duplicate';
/** Te same kolumny z aliasem `i`, do zapytań ze złączeniem z kluczami i usługami. */
const I_COLUMNS = COLUMNS.split(', ').map((c) => `i.${c}`).join(', ');

/**
 * Integracja, której konfiguracja nie przechodzi sprawdzenia: zapisana poza panelem albo przez nowszą wersję
 * bramki (powrót do starszej). Bramka jej nie uruchamia, a panel pozwala ją tylko wyłączyć albo usunąć.
 */
export interface BrokenIntegration {
  id: number; name: string; kind: IntegrationKind; apiKeyId: number; serviceId: string | null; preset: string; enabled: 0 | 1;
}

/** Konfiguracja wiersza albo null, gdy nie przechodzi schematu. Jeden zły wiersz nie przerywa odczytu pozostałych. */
const configOf = (r: Raw): IntegrationConfig | null => {
  try {
    return parseConfig(r.kind, JSON.parse(r.config));
  } catch {
    return null;
  }
};

const toRow = (r: Raw): IntegrationRow | null => {
  const config = configOf(r);
  return config === null ? null : {
    id: r.id, name: r.name, kind: r.kind, apiKeyId: r.api_key_id, serviceId: r.service_id, orig: r.orig, preset: r.preset,
    enabled: r.enabled, hookId: r.hook_id, config, storePayloads: r.store_payloads,
    lastEventAt: r.last_event_at, createdAt: r.created_at, updatedAt: r.updated_at, prefixDuplicate: r.prefix_duplicate,
  };
};

const rowsOf = (raws: Raw[]): IntegrationRow[] => raws.map(toRow).filter((r): r is IntegrationRow => r !== null);

const brokenOf = (raws: Raw[]): BrokenIntegration[] => raws.filter((r) => configOf(r) === null).map((r) => ({
  id: r.id, name: r.name, kind: r.kind, apiKeyId: r.api_key_id, serviceId: r.service_id, preset: r.preset, enabled: r.enabled,
}));

export const isInbound = (r: IntegrationRow): r is IntegrationRow & { config: InboundConfig } => r.kind === 'webhook_in';
export const isOutbound = (r: IntegrationRow): r is IntegrationRow & { config: OutboundConfig } => r.kind === 'webhook_out';
export const isMailIn = (r: IntegrationRow): r is IntegrationRow & { config: MailInConfig } => r.kind === 'mail_in';
export const isSmsGroup = (r: IntegrationRow): r is IntegrationRow & { config: SmsGroupConfig } => r.kind === 'sms_group';
export const isAgent = (r: IntegrationRow): r is IntegrationRow & { config: AgentConfig } => r.kind === 'agent';

type GroupRow = IntegrationRow & { config: SmsGroupConfig };

/** Grupa rezerwuje prefiks, gdy prefiks spełnia regułę z 1.15 i grupa nie jest oznaczona jako duplikat. */
const reservesPrefix = (g: GroupRow): boolean => prefixProblem(g.config, g.prefixDuplicate === 1) === null;

/** 24 bajty losowe = 32 znaki base64url; tyle samo entropii co klucz API. */
export const newHookId = (): string => randomBytes(24).toString('base64url');

/**
 * Warunek SQL: integracja `i` to włączona wychodząca nasłuchująca zdarzenia podanego jako parametr
 * albo włączona grupa SMS, gdy zdarzenie to odebrana wiadomość. Grupa nie ma pola `events`:
 * nasłuchuje zawsze i tylko odebranych. Parametr zdarzenia występuje dwa razy.
 */
const OUTBOUND_LISTENER_SQL = `i.enabled = 1 AND (
            (i.kind = 'webhook_out' AND EXISTS (SELECT 1 FROM json_each(json_extract(i.config, '$.events')) e WHERE e.value = ?))
            OR (i.kind = 'sms_group' AND ? = 'message.received'))`;

/**
 * Warunek SQL bez parametrów: integracja `i` odbiera wiadomości z usługi `s.service_id`, czyli jest włączoną
 * wychodzącą na message.received albo włączoną grupą SMS, której wybrana usługa (o ile jest) to ta usługa.
 * Taka integracja zapala odbiór. Zapytanie musi mieć w zasięgu usługę klucza pod aliasem `s`. Ten sam warunek
 * liczy odpytywanie, dostawy i kartę konta, żeby te trzy miejsca zawsze widziały tych samych odbiorców.
 */
export const RECEIVED_LISTENER_SQL = `i.enabled = 1 AND (
            (i.kind = 'webhook_out' AND EXISTS (SELECT 1 FROM json_each(json_extract(i.config, '$.events')) e WHERE e.value = 'message.received'))
            OR (i.kind = 'sms_group' AND (i.service_id IS NULL OR i.service_id = s.service_id)))`;

export class IntegrationsRepo {
  constructor(private readonly db: Database, private readonly masterKey: Buffer) {}

  /** Sprawdzenie i zapis w jednej transakcji, na przykład unikalność prefiksu grupy razem z zapisem formularza. */
  transaction<T>(fn: () => T): T {
    return this.db.transaction(fn)();
  }

  insert(i: IntegrationInput): number {
    const at = i.createdAt.toISOString();
    const info = this.db.prepare(
      `INSERT INTO integrations (name, kind, api_key_id, service_id, orig, preset, enabled, hook_id, config, secrets_enc, store_payloads, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(i.name, i.kind, i.apiKeyId, i.serviceId, i.orig, i.preset, i.enabled, i.kind === 'webhook_in' ? newHookId() : null,
      JSON.stringify(i.config), this.encrypt(i.secrets), i.storePayloads, at, at);
    return Number(info.lastInsertRowid);
  }

  update(id: number, p: IntegrationPatch, at: Date): void {
    this.db.transaction(() => {
      this.db.prepare(
        // Zapis formularza zdejmuje znacznik duplikatu: formularz grupy przepuszcza wyłącznie prefiks, którego nie rezerwuje inna grupa.
        'UPDATE integrations SET name = ?, service_id = ?, orig = ?, preset = ?, enabled = ?, config = ?, store_payloads = ?, prefix_duplicate = 0, updated_at = ? WHERE id = ?',
      ).run(p.name, p.serviceId, p.orig, p.preset, p.enabled, JSON.stringify(p.config), p.storePayloads, at.toISOString(), id);
      if (p.secrets !== undefined) {
        const merged = { ...this.secrets(id) };
        for (const [k, v] of Object.entries(p.secrets)) {
          if (v === '') delete merged[k];
          else merged[k] = v;
        }
        this.db.prepare('UPDATE integrations SET secrets_enc = ? WHERE id = ?').run(this.encrypt(merged), id);
      }
    })();
  }

  get(id: number): IntegrationRow | undefined {
    const row = this.db.prepare(`SELECT ${COLUMNS} FROM integrations WHERE id = ?`).get(id) as Raw | undefined;
    return (row && toRow(row)) ?? undefined;
  }

  /** Integracja o tym identyfikatorze, o ile jej konfiguracja nie przechodzi sprawdzenia. */
  getBroken(id: number): BrokenIntegration | undefined {
    const row = this.db.prepare(`SELECT ${COLUMNS} FROM integrations WHERE id = ?`).get(id) as Raw | undefined;
    return row ? brokenOf([row])[0] : undefined;
  }

  /** Wszystkie integracje, których konfiguracja nie przechodzi sprawdzenia, według nazwy. */
  broken(): BrokenIntegration[] {
    return brokenOf(this.db.prepare(`SELECT ${COLUMNS} FROM integrations ORDER BY name`).all() as Raw[]);
  }

  /**
   * Integracja danego rodzaju należąca do klucza API. Warunek stoi w zapytaniu, więc konfiguracja
   * cudzej integracji nie jest nawet odczytywana: brak i cudza dają ten sam wynik w tym samym czasie.
   */
  getOwned(id: number, apiKeyId: number, kind: IntegrationKind): IntegrationRow | undefined {
    const row = this.db.prepare(`SELECT ${COLUMNS} FROM integrations WHERE id = ? AND api_key_id = ? AND kind = ?`)
      .get(id, apiKeyId, kind) as Raw | undefined;
    return (row && toRow(row)) ?? undefined;
  }

  getByHookId(hookId: string): IntegrationRow | undefined {
    const row = this.db.prepare(`SELECT ${COLUMNS} FROM integrations WHERE hook_id = ?`).get(hookId) as Raw | undefined;
    return (row && toRow(row)) ?? undefined;
  }

  list(): IntegrationRow[] {
    return rowsOf(this.db.prepare(`SELECT ${COLUMNS} FROM integrations ORDER BY name`).all() as Raw[]);
  }

  listForKey(apiKeyId: number): IntegrationRow[] {
    return rowsOf(this.db.prepare(`SELECT ${COLUMNS} FROM integrations WHERE api_key_id = ? ORDER BY name`).all(apiKeyId) as Raw[]);
  }

  /** Włączone wychodzące klucza nasłuchujące zdarzenia. Filtr po zdarzeniu w JSON, żeby nie parsować wszystkich. */
  listOutboundFor(apiKeyId: number, event: OutboundEvent): IntegrationRow[] {
    return rowsOf(this.outboundRaws(apiKeyId, event));
  }

  /** Włączone wychodzące i grupy klucza nasłuchujące zdarzenia, których konfiguracja nie przechodzi sprawdzenia. */
  brokenOutboundFor(apiKeyId: number, event: OutboundEvent): BrokenIntegration[] {
    return brokenOf(this.outboundRaws(apiKeyId, event));
  }

  private outboundRaws(apiKeyId: number, event: OutboundEvent): Raw[] {
    return this.db.prepare(
      `SELECT ${COLUMNS} FROM integrations i WHERE i.api_key_id = ? AND ${OUTBOUND_LISTENER_SQL} ORDER BY i.name`,
    ).all(apiKeyId, event, event) as Raw[];
  }

  /**
   * Klucze konta z dostępem do usługi, które mają włączoną wychodzącą na message.received albo grupę SMS -
   * drugi (obok subskrypcji klucza) powód, dla którego odbiornik pyta Multiinfo o usługę.
   */
  inboundListenerKeyIds(accountId: number, serviceId: string, now: Date): number[] {
    const rows = this.db.prepare(
      `SELECT DISTINCT k.id FROM api_keys k
         JOIN api_key_services s ON s.api_key_id = k.id AND s.service_id = ?
         JOIN integrations i ON i.api_key_id = k.id AND ${RECEIVED_LISTENER_SQL}
        WHERE k.account_id = ? AND k.revoked_at IS NULL AND (k.expires_at IS NULL OR k.expires_at > ?)
        ORDER BY k.id`,
    ).all(serviceId, accountId, now.toISOString()) as Array<{ id: number }>;
    return rows.map((r) => r.id);
  }

  /**
   * Integracje konta, które odbierają wiadomości z usługi: włączone wychodzące na message.received i grupy SMS
   * przy czynnym kluczu z dostępem do usługi. To ten sam powód pytania Multiinfo, który liczy odbiornik.
   */
  inboundListeners(accountId: number, serviceId: string, now: Date): Array<{ id: number; name: string; kind: IntegrationKind }> {
    return this.db.prepare(
      `SELECT DISTINCT i.id, i.name, i.kind FROM integrations i
         JOIN api_keys k ON k.id = i.api_key_id
         JOIN api_key_services s ON s.api_key_id = k.id AND s.service_id = ?
        WHERE k.account_id = ? AND ${RECEIVED_LISTENER_SQL}
          AND k.revoked_at IS NULL AND (k.expires_at IS NULL OR k.expires_at > ?)
        ORDER BY i.name`,
    ).all(serviceId, accountId, now.toISOString()) as Array<{ id: number; name: string; kind: IntegrationKind }>;
  }

  /**
   * Włączone grupy SMS kluczy konta, które nasłuchują usługi: czynny klucz z dostępem do usługi, wybrana usługa
   * grupy pusta albo równa (ten sam warunek co `RECEIVED_LISTENER_SQL`). Bez grup, których konfiguracja nie
   * przechodzi sprawdzenia, ale razem z grupami z problemem prefiksu: odbiornik zapisuje im wpis w dzienniku.
   * Kolejność pierwszeństwa jak w `reservingGroups`: każda z tych grup jest zdolna do działania, dlatego decyduje
   * data utworzenia, a potem identyfikator. Gdy zmiana bazy z pominięciem panelu da dwie grupy z tym samym
   * prefiksem, SMS należy do tej samej grupy, której start zostawi prefiks.
   */
  groupsListening(accountId: number, serviceId: string, now: Date): GroupRow[] {
    const raws = this.db.prepare(
      `SELECT DISTINCT ${I_COLUMNS} FROM integrations i
         JOIN api_keys k ON k.id = i.api_key_id
         JOIN api_key_services s ON s.api_key_id = k.id AND s.service_id = ?
        WHERE k.account_id = ? AND i.kind = 'sms_group' AND ${RECEIVED_LISTENER_SQL}
          AND k.revoked_at IS NULL AND (k.expires_at IS NULL OR k.expires_at > ?)
        ORDER BY i.created_at, i.id`,
    ).all(serviceId, accountId, now.toISOString()) as Raw[];
    return rowsOf(raws).filter(isSmsGroup);
  }

  /**
   * Grupy SMS zdolne do działania: włączone przy czynnym kluczu (nieodwołanym i ważnym w chwili `now`), wszystkie
   * konta. Start bramki zapisuje wpis i powiadomienie tym z nich, które mają problem prefiksu. Grupa przy martwym
   * kluczu i grupa wyłączona nie działałyby także z poprawnym prefiksem, dlatego nie otrzymują sygnału.
   */
  groupsAbleToWork(now: Date): GroupRow[] {
    const raws = this.db.prepare(
      `SELECT ${I_COLUMNS} FROM integrations i JOIN api_keys k ON k.id = i.api_key_id
        WHERE i.kind = 'sms_group' AND i.enabled = 1
          AND k.revoked_at IS NULL AND (k.expires_at IS NULL OR k.expires_at > ?)
        ORDER BY i.created_at, i.id`,
    ).all(now.toISOString()) as Raw[];
    return rowsOf(raws).filter(isSmsGroup);
  }

  /**
   * Grupy, które rezerwują prefiks, w kolejności pierwszeństwa: najpierw zdolne do działania (włączone przy
   * czynnym kluczu, czyli nieodwołanym i ważnym w chwili `now`), potem starsze, potem według identyfikatora.
   * Grupa przy martwym kluczu nadal rezerwuje prefiks, ale nie zatrzymuje grupy, która działa. Wszystkie konta
   * i klucze. Grupa z konfiguracją, która nie przechodzi sprawdzenia, nie rezerwuje prefiksu.
   */
  private reservingGroups(now: Date): GroupRow[] {
    const raws = this.db.prepare(
      `SELECT ${I_COLUMNS} FROM integrations i LEFT JOIN api_keys k ON k.id = i.api_key_id
        WHERE i.kind = 'sms_group'
        ORDER BY (i.enabled = 1 AND k.id IS NOT NULL AND k.revoked_at IS NULL AND (k.expires_at IS NULL OR k.expires_at > ?)) DESC,
                 i.created_at, i.id`,
    ).all(now.toISOString()) as Raw[];
    return rowsOf(raws).filter(isSmsGroup).filter(reservesPrefix);
  }

  /** Grupa, która rezerwuje ten sam prefiks (po `foldText`), z pominięciem grupy `exceptId`; sprawdzenie unikalności. */
  prefixTaken(prefix: string, exceptId: number | null, now: Date): { id: number; name: string } | null {
    const holder = this.reservingGroups(now).find((g) => g.id !== exceptId && samePrefix(g.config.prefix, prefix));
    return holder ? { id: holder.id, name: holder.name } : null;
  }

  /** Nazwa grupy, która zachowała prefiks grupy `id`, do przyczyny „prefiks używany przez grupę …”. */
  prefixHolderName(id: number, now: Date): string | null {
    const group = this.get(id);
    if (!group || !isSmsGroup(group) || group.config.prefix === '') return null;
    return this.prefixTaken(group.config.prefix, id, now)?.name ?? null;
  }

  /**
   * Ustala duplikaty prefiksu wśród grup, które rezerwują prefiks: w każdym prefiksie (po `foldText`) zostaje
   * pierwsza grupa w kolejności pierwszeństwa, a pozostałe dostają trwały znacznik. Start bramki wywołuje to
   * po migracjach; bez duplikatów niczego nie zmienia. Zwraca oznaczone grupy razem z grupą, która zachowała prefiks.
   */
  markPrefixDuplicates(now: Date): Array<{ id: number; holderId: number }> {
    return this.db.transaction(() => {
      const holders = new Map<string, number>();
      const marked: Array<{ id: number; holderId: number }> = [];
      const mark = this.db.prepare('UPDATE integrations SET prefix_duplicate = 1 WHERE id = ?');
      for (const g of this.reservingGroups(now)) {
        const key = foldText(g.config.prefix);
        const holderId = holders.get(key);
        if (holderId === undefined) {
          holders.set(key, g.id);
          continue;
        }
        mark.run(g.id);
        marked.push({ id: g.id, holderId });
      }
      return marked.sort((a, b) => a.id - b.id);
    })();
  }

  setEnabled(id: number, enabled: boolean, at: Date): void {
    this.db.prepare('UPDATE integrations SET enabled = ?, updated_at = ? WHERE id = ?').run(enabled ? 1 : 0, at.toISOString(), id);
  }

  remove(id: number): void {
    this.db.prepare('DELETE FROM integrations WHERE id = ?').run(id);
  }

  /**
   * Kopia integracji pod nową nazwą: ta sama konfiguracja i sekrety (ten sam klucz główny), wyłączona,
   * przychodząca dostaje nowy adres wejściowy. Kopia grupy SMS dostaje pusty prefiks, bo prefiks jest unikalny
   * w bramce: administrator ustawia nowy w formularzu przed włączeniem. Zwraca identyfikator kopii.
   */
  copy(id: number, name: string, at: Date): number {
    const source = this.get(id);
    if (!source) throw new Error(`Integracja ${id} nie istnieje.`);
    const info = this.db.prepare(
      `INSERT INTO integrations (name, kind, api_key_id, service_id, orig, preset, enabled, hook_id, config, secrets_enc, store_payloads, created_at, updated_at)
       SELECT ?, kind, api_key_id, service_id, orig, preset, 0, ?,
              CASE WHEN kind = 'sms_group' THEN json_set(config, '$.prefix', '') ELSE config END,
              secrets_enc, store_payloads, ?, ? FROM integrations WHERE id = ?`,
    ).run(name, source.kind === 'webhook_in' ? newHookId() : null, at.toISOString(), at.toISOString(), id);
    return Number(info.lastInsertRowid);
  }

  regenerateHook(id: number, at: Date): string {
    const hookId = newHookId();
    this.db.prepare('UPDATE integrations SET hook_id = ?, updated_at = ? WHERE id = ?').run(hookId, at.toISOString(), id);
    return hookId;
  }

  /** Sekrety jawnie - wyłącznie do uwierzytelnienia żądania albo złożenia nagłówków. Nie zapisywać nigdzie indziej. */
  secrets(id: number): IntegrationSecrets {
    const row = this.db.prepare('SELECT secrets_enc FROM integrations WHERE id = ?').get(id) as { secrets_enc: string | null } | undefined;
    if (!row?.secrets_enc) return {};
    return JSON.parse(decryptSecret(row.secrets_enc, this.masterKey)) as IntegrationSecrets;
  }

  secretNames(id: number): string[] {
    return Object.keys(this.secrets(id)).sort();
  }

  touch(id: number, at: Date): void {
    this.db.prepare('UPDATE integrations SET last_event_at = ? WHERE id = ?').run(at.toISOString(), id);
  }

  countEnabled(): number {
    return (this.db.prepare('SELECT COUNT(*) AS n FROM integrations WHERE enabled = 1').get() as { n: number }).n;
  }

  /** Integracje z choć jednym wpisem error/rejected/undelivered/throttled od chwili `since` - kafelek przeglądu. */
  /**
   * Integracje z błędem od `since`, który wystąpił po ostatniej zmianie integracji w panelu (`updated_at`), tak jak
   * stan „błąd” na liście: poprawa w formularzu zdejmuje integrację z plakietki, przeglądu i `/healthz` od razu.
   */
  countTroubled(since: Date): number {
    const row = this.db.prepare(
      `SELECT COUNT(DISTINCT e.integration_id) AS n FROM integration_events e JOIN integrations i ON i.id = e.integration_id
        WHERE e.at >= ? AND e.at >= i.updated_at AND e.result IN ('error', 'rejected', 'undelivered', 'throttled')`,
    ).get(since.toISOString()) as { n: number };
    return row.n;
  }

  private encrypt(secrets: IntegrationSecrets): string | null {
    return Object.keys(secrets).length === 0 ? null : encryptSecret(JSON.stringify(secrets), this.masterKey);
  }
}
