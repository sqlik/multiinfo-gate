import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadEnv } from '../../src/config/env.ts';
import { startFromEnv, startGate } from '../../src/index.ts';
import type { Logger, LogFields } from '../../src/log.ts';
import type { RunningGate } from '../../src/startup/running.ts';
import { defaultSmsGroupConfig } from '../../src/integrations/config.ts';
import { AccountsRepo } from '../../src/store/accounts.ts';
import { AdminUsersRepo } from '../../src/store/admin-users.ts';
import { ApiKeysRepo } from '../../src/store/api-keys.ts';
import { IntegrationsRepo } from '../../src/store/integrations.ts';
import { accountInput } from '../store/helpers.ts';
import { openDatabase } from '../../src/store/db.ts';
import { SettingsRepo } from '../../src/store/settings.ts';
import { GATE_VERSION } from '../../src/version.ts';

const keyA = randomBytes(32);
const keyB = randomBytes(32);

let dir: string;
let running: RunningGate | null = null;
let entries: Array<{ level: string; msg: string; fields?: LogFields }>;
let log: Logger;
let blocker: Server | null = null;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'mig-start-'));
  entries = [];
  const at = (level: string) => (msg: string, fields?: LogFields) => { entries.push({ level, msg, fields }); };
  log = { error: at('error'), warn: at('warn'), info: at('info'), debug: at('debug') };
});

afterEach(async () => {
  await running?.stop();
  running = null;
  await new Promise<void>((resolve) => (blocker ? blocker.close(() => resolve()) : resolve()));
  blocker = null;
  rmSync(dir, { recursive: true, force: true });
});

const env = (key: Buffer, extra: Record<string, string> = {}) => ({
  MIG_MASTER_KEY: key.toString('base64'), MIG_DATA_DIR: dir, MIG_API_PORT: '0', MIG_ADMIN_PORT: '0', MIG_LINKS_PORT: '0', ...extra,
});
const start = (key: Buffer, extra: Record<string, string> = {}) => startGate(loadEnv(env(key, extra)), { log, install: 'docker' });
const dbPath = () => join(dir, 'multiinfo-gate.sqlite');

/** Baza z kontem panelu, którego drugi składnik zaszyfrowano kluczem `key`. */
function seedAdmin(key: Buffer): void {
  const db = openDatabase(dbPath());
  const users = new AdminUsersRepo(db, key);
  users.enableTotp(users.insert('janek', 'skrot-hasla'), 'JBSWY3DPEHPK3PXP', []);
  db.close();
}

describe('start bramki', () => {
  it('start oznacza duplikat prefiksu grupy sprzed 1.15 i zapisuje to w dzienniku', async () => {
    seedAdmin(keyA);
    const db = openDatabase(dbPath());
    const accountId = new AccountsRepo(db, keyA).insert(accountInput());
    const apiKeyId = new ApiKeysRepo(db, keyA).insert({
      accountId, name: 'Monitoring', keyHash: 'h', keyPrefix: 'p', defaultServiceId: '24138', defaultOrig: null,
      maxParts: 9, ratePerMin: 60, webhookUrl: null, webhookSecret: null, serviceIds: ['24138'],
    });
    const repo = new IntegrationsRepo(db, keyA);
    const group = (name: string, prefix: string, createdAt: string) => repo.insert({
      name, kind: 'sms_group', apiKeyId, serviceId: null, orig: null, preset: 'sms-grupa', enabled: 1,
      config: { ...defaultSmsGroupConfig(), prefix }, secrets: {}, storePayloads: 0, createdAt: new Date(createdAt),
    });
    const holder = group('Dyżur IT', 'serwis', '2026-01-01T08:00:00Z');
    const duplicate = group('Serwis zapasowy', 'Serwis', '2026-02-01T08:00:00Z');
    db.close();
    running = await start(keyA);
    expect(running.mode).toBe('normal');
    expect(entries.filter((e) => e.msg === 'grupa.duplikat_prefiksu')).toEqual([
      { level: 'warn', msg: 'grupa.duplikat_prefiksu', fields: { integrationId: duplicate, holderId: holder } },
    ]);
    const check = new Database(dbPath(), { readonly: true });
    expect(check.prepare('SELECT id, prefix_duplicate FROM integrations ORDER BY id').all()).toEqual([
      { id: holder, prefix_duplicate: 0 }, { id: duplicate, prefix_duplicate: 1 },
    ]);
    check.close();
  });

  it('start zapisuje wpis „błąd” i powiadomienie dla każdej włączonej grupy z problemem prefiksu przy czynnym kluczu (decyzja Tomka 2026-12-03)', async () => {
    seedAdmin(keyA);
    const db = openDatabase(dbPath());
    const accountId = new AccountsRepo(db, keyA).insert(accountInput());
    const keys = new ApiKeysRepo(db, keyA);
    const addKey = (name: string) => keys.insert({
      accountId, name, keyHash: `h-${name}`, keyPrefix: `p-${name}`, defaultServiceId: '24138', defaultOrig: null,
      maxParts: 9, ratePerMin: 60, webhookUrl: null, webhookSecret: null, serviceIds: ['24138'],
    });
    const apiKeyId = addKey('Dyspozytornia');
    const oldKey = addKey('Dyspozytornia 2025');
    keys.revoke(oldKey);
    const repo = new IntegrationsRepo(db, keyA);
    const group = (name: string, prefix: string, enabled: 0 | 1, keyId = apiKeyId) => repo.insert({
      name, kind: 'sms_group', apiKeyId: keyId, serviceId: null, orig: null, preset: 'sms-grupa', enabled,
      config: { ...defaultSmsGroupConfig(), prefix }, secrets: {}, storePayloads: 0, createdAt: new Date('2026-11-01T08:00:00Z'),
    });
    const dyzur = group('Dyżur IT', '', 1);
    const alarmy = group('Alarmy hali B', 'alarm:', 1);
    group('Flota zapasowa', '', 0);
    group('Dyżur IT 2025', '', 1, oldKey);
    group('Ekipa serwisowa', 'serwis', 1);
    db.close();
    running = await start(keyA);
    expect(running.mode).toBe('normal');
    expect(entries.filter((e) => e.msg === 'grupa.problem_prefiksu')).toEqual([
      { level: 'warn', msg: 'grupa.problem_prefiksu', fields: { integrationId: dyzur, problem: 'missing' } },
      { level: 'warn', msg: 'grupa.problem_prefiksu', fields: { integrationId: alarmy, problem: 'colon' } },
    ]);
    const check = new Database(dbPath(), { readonly: true });
    expect(check.prepare('SELECT integration_id AS id, result, reason FROM integration_events ORDER BY id').all()).toEqual([
      { id: dyzur, result: 'error', reason: 'grupa bez prefiksu' },
      { id: alarmy, result: 'error', reason: 'prefiks zawiera dwukropek' },
    ]);
    expect(check.prepare("SELECT event, subject_key AS subject, summary FROM notification_queue ORDER BY id").all()).toEqual([
      { event: 'integration_error', subject: `integration:${dyzur}`, summary: 'Dyżur IT: grupa bez prefiksu' },
      { event: 'integration_error', subject: `integration:${alarmy}`, summary: 'Alarmy hali B: prefiks zawiera dwukropek' },
    ]);
    check.close();
  });

  it('pierwszy start na pustym katalogu pracuje normalnie, bez kopii, z zapisaną wersją', async () => {
    running = await start(keyA);
    expect(running.mode).toBe('normal');
    const backups = join(dir, 'backups');
    expect(existsSync(backups) ? readdirSync(backups) : []).toEqual([]);
    const db = new Database(dbPath(), { readonly: true });
    expect(db.prepare("SELECT value FROM settings WHERE key = 'gate_version'").get()).toEqual({ value: GATE_VERSION });
    db.close();
  });

  it('klucz niepasujący do bazy przełącza bramkę w tryb awaryjny', async () => {
    seedAdmin(keyA);
    running = await start(keyB);
    expect(running.mode).toBe('emergency');
    expect(running.reason).toBe('key_mismatch');
    expect(running.linksPort).toBeUndefined();
    const res = await fetch(`http://127.0.0.1:${running.adminPort}/zaloguj`);
    expect(res.status).toBe(503);
    expect(entries).toContainEqual(expect.objectContaining({ level: 'error', msg: 'bramka.awaria_startu', fields: expect.objectContaining({ reason: 'key_mismatch' }) }));
  });

  it('właściwy klucz uruchamia bramkę normalnie', async () => {
    seedAdmin(keyA);
    running = await start(keyA);
    expect(running.mode).toBe('normal');
  });

  it('baza z nowszego wydania przełącza w tryb awaryjny i zostaje nienaruszona', async () => {
    const raw = new Database(dbPath());
    raw.pragma('user_version = 99');
    raw.close();
    running = await start(keyA);
    expect(running.reason).toBe('newer_database');
    const check = new Database(dbPath(), { readonly: true });
    expect(check.pragma('user_version', { simple: true })).toBe(99);
    check.close();
  });

  it('zmiana wersji zapisuje kopię, a ponowny start tej samej wersji już nie', async () => {
    const db = openDatabase(dbPath());
    new SettingsRepo(db).setGateVersion('1.0.0', new Date('2026-11-01T10:00:00Z'));
    db.close();
    running = await start(keyA);
    expect(readdirSync(join(dir, 'backups'))).toEqual(['przed-aktualizacja-1.0.0.sqlite']);
    await running.stop();
    running = await start(keyA);
    expect(readdirSync(join(dir, 'backups'))).toEqual(['przed-aktualizacja-1.0.0.sqlite']);
  });

  it('zajęty port kończy start błędem zamiast trybu awaryjnego', async () => {
    blocker = createServer();
    await new Promise<void>((resolve) => blocker!.listen(0, '127.0.0.1', () => resolve()));
    const port = (blocker.address() as { port: number }).port;
    await expect(start(keyA, { MIG_API_HOST: '127.0.0.1', MIG_API_PORT: String(port) })).rejects.toMatchObject({ code: 'EADDRINUSE' });
  });

  it('zajęty port przekierowań nie zatrzymuje startu, a zatrzymanie bramki zwalnia bazę dla następnego startu', async () => {
    // Decyzja z 2026-11-06: serwer krótkich linków nie może odebrać klientowi wysyłki SMS-ów po aktualizacji.
    blocker = createServer();
    await new Promise<void>((resolve) => blocker!.listen(0, '127.0.0.1', () => resolve()));
    const port = (blocker.address() as { port: number }).port;
    running = await start(keyA, { MIG_LINKS_HOST: '127.0.0.1', MIG_LINKS_PORT: String(port) });
    expect(running.mode).toBe('normal');
    expect(running.linksPort).toBeUndefined();
    await running.stop();
    running = await start(keyA);
    expect(running.mode).toBe('normal');
    expect(running.linksPort).toBeGreaterThan(0);
  });

  it('świeża instalacja, która nie wystartowała, nie dostaje potem kopii pustej bazy', async () => {
    blocker = createServer();
    await new Promise<void>((resolve) => blocker!.listen(0, '127.0.0.1', () => resolve()));
    const port = (blocker.address() as { port: number }).port;
    await expect(start(keyA, { MIG_API_HOST: '127.0.0.1', MIG_API_PORT: String(port) })).rejects.toMatchObject({ code: 'EADDRINUSE' });
    running = await start(keyA);
    expect(running.mode).toBe('normal');
    const backups = join(dir, 'backups');
    expect(existsSync(backups) ? readdirSync(backups) : []).toEqual([]);
  });

  it('klucz w złej postaci przełącza w tryb awaryjny już przy odczycie konfiguracji', async () => {
    running = await startFromEnv({ ...env(keyA), MIG_MASTER_KEY: 'za-krotki' }, { log, install: 'docker' });
    expect(running.mode).toBe('emergency');
    expect(running.reason).toBe('key_invalid');
  });
});
