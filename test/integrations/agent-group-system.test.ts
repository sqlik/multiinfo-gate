import { randomBytes } from 'node:crypto';
import type { Database } from 'better-sqlite3';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConnectionContext } from '../../src/agents/connections.ts';
import { AgentError, prepareGroup, type AgentDeps } from '../../src/integrations/agent.ts';
import { defaultSmsGroupConfig } from '../../src/integrations/config.ts';
import { openDatabase } from '../../src/store/db.ts';
import { AGENT_SEED_AT, agentToolDeps, seedAgent } from '../helpers/agent.ts';

/**
 * W trybie `system` prefiks jest jedynym sekretem grupy, dlatego agent znajduje taką grupę wyłącznie po nazwie.
 * Wyszukiwanie po prefiksie pozwalałoby połączeniu bez odczytu odebranych sprawdzać odgadywane prefiksy.
 */
const NOW = new Date(AGENT_SEED_AT.getTime() + 3_600_000);
let db: Database;
let seed: ReturnType<typeof seedAgent>;
let deps: AgentDeps;

beforeEach(() => {
  db = openDatabase(':memory:');
  const key = randomBytes(32);
  seed = seedAgent(db, key, { scopes: ['send', 'send_group'] });
  deps = { ...agentToolDeps(db, key, { now: () => NOW }), notifier: { notify: vi.fn() } as never };
  deps.integrations.insert({
    name: 'Alarmy serwerowni', kind: 'sms_group', apiKeyId: seed.keyId, serviceId: null, orig: null, preset: 'sms-grupa', enabled: 1,
    config: { ...defaultSmsGroupConfig(), mode: 'system', origs: ['Monitoring'], prefix: 'kod7319', recipients: [{ phone: '48601000051', name: 'Dyżur IT' }] },
    secrets: {}, storePayloads: 0, createdAt: AGENT_SEED_AT,
  });
});

function ctx(): ConnectionContext {
  const resolved = deps.connections.resolve(seed.connectionId, NOW);
  if (!resolved.ok) throw new Error(resolved.reason);
  return resolved.ctx;
}

describe('agent nie potwierdza prefiksu grupy w trybie system', () => {
  it('prefiks grupy system podany jako nazwa grupy daje group_unknown, tak samo jak chybione słowo', () => {
    let error: unknown = null;
    try {
      prepareGroup(deps, ctx(), { group: 'KOD7319', text: 'Awaria zasilania w serwerowni' }, NOW);
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(AgentError);
    expect((error as AgentError).code).toBe('group_unknown');
  });
  it('po nazwie grupa system nadal jest dostępna dla agenta', () => {
    expect(prepareGroup(deps, ctx(), { group: 'Alarmy serwerowni', text: 'Awaria zasilania w serwerowni' }, NOW).preview.group.name).toBe('Alarmy serwerowni');
  });
});
