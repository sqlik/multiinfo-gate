import { randomBytes } from 'node:crypto';
import type { Database } from 'better-sqlite3';
import type { FastifyInstance } from 'fastify';
import { beforeEach, describe, expect, it } from 'vitest';
import { conversation } from '../../src/agents/conversation.ts';
import type { ConnectionContext } from '../../src/agents/connections.ts';
import { listInbound } from '../../src/agents/reads.ts';
import { buildApiServer } from '../../src/api/server.ts';
import { AgentError, prepareReplies } from '../../src/integrations/agent.ts';
import type { AgentToolDeps } from '../../src/mcp/tools.ts';
import { openDatabase } from '../../src/store/db.ts';
import { AGENT_SEED_AT, agentApiDeps, seedAgent } from '../helpers/agent.ts';
import { mcpSession, textOf } from '../helpers/mcp.ts';

/**
 * SMS z prefiksem grupy należy do klucza grupy (1.15). Agent działa w imieniu klucza „dyspozytornia”; klucz „Biuro
 * handlowe” tego samego konta obsługuje tę samą usługę 24138. SMS innego klucza wygląda dla agenta jak SMS
 * nieistniejący, a SMS bez właściciela i SMS własnego klucza agent widzi.
 */
const NOW = new Date(AGENT_SEED_AT.getTime() + 3_600_000);
const MIN = 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;
const at = (offsetMs: number): string => new Date(NOW.getTime() + offsetMs).toISOString();
const CLIENT = '48601000011';
const CLIENT2 = '48601000012';

let db: Database;
let seed: ReturnType<typeof seedAgent>;
let deps: AgentToolDeps;
let app: FastifyInstance;
let otherKeyId: number;

beforeEach(() => {
  db = openDatabase(':memory:');
  const key = randomBytes(32);
  seed = seedAgent(db, key, { scopes: ['send', 'read_sent', 'read_inbound', 'reply'] });
  const apiDeps = agentApiDeps(db, key, { now: () => NOW });
  deps = { ...apiDeps, ...apiDeps.agents };
  app = buildApiServer(apiDeps);
  otherKeyId = deps.apiKeys.insert({
    accountId: seed.accountId, name: 'Biuro handlowe', keyHash: 'h2', keyPrefix: 'p2', defaultServiceId: '24138', defaultOrig: null,
    maxParts: 9, ratePerMin: 60, webhookUrl: null, webhookSecret: null, serviceIds: ['24138'],
  });
});

function ctx(): ConnectionContext {
  const resolved = deps.connections.resolve(seed.connectionId, NOW);
  if (!resolved.ok) throw new Error(resolved.reason);
  return resolved.ctx;
}

/** `owner`: 'other' = SMS klucza „Biuro handlowe”, 'own' = SMS klucza agenta, brak = SMS bez właściciela. */
function inbound(id: string, offsetMs: number, over: { sender?: string; owner?: 'own' | 'other' } = {}): void {
  const ownerKeyId = over.owner === 'other' ? otherKeyId : over.owner === 'own' ? seed.keyId : null;
  deps.inbound.insertIfNew({
    id, accountId: seed.accountId, serviceId: '24138', miId: id, sender: over.sender ?? CLIENT, dest: '24138', kind: 'text',
    body: `SMS ${id}`, bodyHash: 'h', protocolId: 0, codingScheme: 0, connectorId: null, relatedMessageId: null,
    receivedAt: at(offsetMs), createdAt: at(offsetMs), system: 0, ownerKeyId,
  });
}

function pkg(id: string, dests: string[], offsetMs: number): void {
  deps.packages.insert({
    id, apiKeyId: seed.keyId, accountId: seed.accountId, serviceId: '24138', defaultText: 'Przypomnienie o przeglądzie klimatyzacji.', orig: null,
    costCenter: null, startAt: null, deliveryReport: 1, encoding: 'gsm', multipart: 0, createdAt: at(offsetMs),
  }, dests.map((dest) => ({ dest, text: null, clientId: null })));
}

function agentError(fn: () => unknown): AgentError {
  try {
    fn();
  } catch (e) {
    if (e instanceof AgentError) return e;
    throw e;
  }
  throw new Error('oczekiwano AgentError');
}

/** Komunikat odmowy bez identyfikatora SMS-a, żeby porównać odmowę dla SMS-a innego klucza z odmową dla nieistniejącego. */
const refusal = (e: AgentError, id: string) => ({ code: e.code, message: e.message.replace(id, '<id>') });
const ids = (data: { items: Array<{ id: string }> }) => data.items.map((i) => i.id);

describe('listInbound', () => {
  it('agent nie widzi SMS-a innego klucza, widzi SMS własnego klucza i SMS bez właściciela', () => {
    inbound('in_wspolny', -3 * HOUR);
    inbound('in_obcy', -2 * HOUR, { owner: 'other' });
    inbound('in_wlasny', -HOUR, { owner: 'own' });
    expect(ids(listInbound(deps, ctx(), { offset: 0, limit: 10 }))).toEqual(['in_wlasny', 'in_wspolny']);
    expect(ids(listInbound(deps, ctx(), { sender: CLIENT, offset: 0, limit: 10 }))).toEqual(['in_wlasny', 'in_wspolny']);
  });

  it('stronicowanie: strony 2, 2 i 1 bez SMS-ów innego klucza, hasMore liczone po filtrze', () => {
    // Od najnowszego: w8, o7, w6, o5, w4, o3, w2, w1.
    for (const minute of [1, 2, 4, 6, 8]) inbound(`in_w${minute}`, (minute - 60) * MIN);
    for (const minute of [3, 5, 7]) inbound(`in_o${minute}`, (minute - 60) * MIN, { owner: 'other' });
    const pages = [0, 2, 4].map((offset) => listInbound(deps, ctx(), { offset, limit: 2 }));
    expect(pages.map(ids)).toEqual([['in_w8', 'in_w6'], ['in_w4', 'in_w2'], ['in_w1']]);
    expect(pages.map((p) => p.hasMore)).toEqual([true, true, false]);
  });

  it('odpowiedzi na rozsyłkę: odpowiedź innego klucza pominięta, odpowiedź bez właściciela od drugiego odbiorcy widoczna', () => {
    pkg('pkg_1', [CLIENT, CLIENT2], -3 * HOUR);
    inbound('in_obcy', -2 * HOUR, { owner: 'other' });
    inbound('in_odp', -HOUR, { sender: CLIENT2 });
    expect(ids(listInbound(deps, ctx(), { answersToPackage: 'pkg_1', offset: 0, limit: 10 }))).toEqual(['in_odp']);
  });

  it('odpowiedzi na rozsyłkę do jednego odbiorcy: odpowiedź innego klucza pominięta', () => {
    pkg('pkg_1', [CLIENT], -3 * HOUR);
    inbound('in_wspolny', -150 * MIN);
    inbound('in_obcy', -2 * HOUR, { owner: 'other' });
    expect(ids(listInbound(deps, ctx(), { answersToPackage: 'pkg_1', offset: 0, limit: 10 }))).toEqual(['in_wspolny']);
  });
});

describe('conversation', () => {
  it('inboundId SMS-a innego klucza: inbound_unknown jak dla SMS-a nieistniejącego', () => {
    inbound('in_obcy', -HOUR, { owner: 'other' });
    const foreign = agentError(() => conversation(deps, ctx(), { inboundId: 'in_obcy' }, NOW));
    const missing = agentError(() => conversation(deps, ctx(), { inboundId: 'in_brak' }, NOW));
    expect(foreign.code).toBe('inbound_unknown');
    expect(refusal(foreign, 'in_obcy')).toEqual(refusal(missing, 'in_brak'));
  });

  it('rozmowa z numerem: bez SMS-ów innego klucza, także w lastInboundId, hasEarlier i oknie before', () => {
    inbound('in_obcy_stary', -40 * DAY, { owner: 'other' });
    inbound('in_wspolny', -2 * HOUR);
    inbound('in_obcy', -HOUR, { owner: 'other' });
    const data = conversation(deps, ctx(), { phone: CLIENT }, NOW);
    expect(ids(data)).toEqual(['in_wspolny']);
    expect(data.lastInboundId).toBe('in_wspolny');
    expect(data.hasEarlier).toBe(false);
    expect(data.earliest).toBeNull();
    const earlier = conversation(deps, ctx(), { phone: CLIENT, before: at(-3 * HOUR) }, NOW);
    expect(ids(earlier)).toEqual([]);
    expect(earlier.hasEarlier).toBe(false);
  });

  it('numer krótki znany tylko z SMS-a innego klucza: ta sama odmowa co dla nieznanego numeru krótkiego', () => {
    inbound('in_obcy', -HOUR, { sender: '8080', owner: 'other' });
    inbound('in_wspolny', -HOUR, { sender: '8070' });
    const foreign = agentError(() => conversation(deps, ctx(), { phone: '8080' }, NOW));
    const unknown = agentError(() => conversation(deps, ctx(), { phone: '8090' }, NOW));
    expect(foreign.code).toBe(unknown.code);
    expect(foreign.message.replace('8080', '<numer>')).toBe(unknown.message.replace('8090', '<numer>'));
    expect(ids(conversation(deps, ctx(), { phone: '8070' }, NOW))).toEqual(['in_wspolny']);
  });
});

describe('prepareReplies', () => {
  it('odpowiedź na SMS innego klucza: inbound_unknown jak dla SMS-a nieistniejącego, bez szkicu', () => {
    inbound('in_obcy', -HOUR, { owner: 'other' });
    const item = (inboundId: string) => [{ inboundId, group: 'zgłoszenie', text: 'Zgłoszenie przyjęte, serwisant oddzwoni.' }];
    const foreign = agentError(() => prepareReplies(deps, ctx(), item('in_obcy'), NOW));
    const missing = agentError(() => prepareReplies(deps, ctx(), item('in_brak'), NOW));
    expect(foreign.code).toBe('inbound_unknown');
    expect(refusal(foreign, 'in_obcy')).toEqual(refusal(missing, 'in_brak'));
    expect((db.prepare('SELECT COUNT(*) AS n FROM agent_drafts').get() as { n: number }).n).toBe(0);
  });

  it('odpowiedź na SMS własnego klucza: szkic powstaje', () => {
    inbound('in_wlasny', -HOUR, { owner: 'own' });
    const { drafts } = prepareReplies(deps, ctx(), [{ inboundId: 'in_wlasny', group: 'zgłoszenie', text: 'Zgłoszenie przyjęte.' }], NOW);
    expect(drafts.map((d) => d.inboundId)).toEqual(['in_wlasny']);
  });
});

describe('narzędzia MCP', () => {
  it('list_inbound, conversation i prepare_replies nie pokazują SMS-a innego klucza', async () => {
    inbound('in_wspolny', -2 * HOUR);
    inbound('in_obcy', -HOUR, { owner: 'other' });
    const mcp = await mcpSession(app, seed.secret);
    const list = await mcp.call('list_inbound', {});
    expect(list.structuredContent!.items.map((i: { id: string }) => i.id)).toEqual(['in_wspolny']);
    expect(textOf(list)).not.toContain('in_obcy');
    const talk = await mcp.call('conversation', { phone: CLIENT });
    expect(textOf(talk)).not.toContain('in_obcy');
    const replies = await mcp.call('prepare_replies', { items: [{ inboundId: 'in_obcy', group: 'zgłoszenie', text: 'Zgłoszenie przyjęte.' }] });
    expect(replies.isError).toBe(true);
    expect(textOf(replies)).toContain('nie istnieje albo nie należy do usług klucza integracji');
  });
});
