// Każde pole i podpowiedź formularza grupy stoi w bloku data-show właściwego trybu, a każdy blok data-show
// jest zwykłym <div> bez klasy (CSS .field ustawia display: flex i nadpisuje atrybut hidden).
import { beforeEach, describe, expect, it } from 'vitest';
import { SYSTEM_CONFIRM_NOTE } from '../../src/integrations/group/confirm.ts';
import { startAdminHarness, seedAccount, type AdminHarness } from '../helpers/admin-app.ts';

const NOW = new Date('2026-10-30T10:00:00Z');
let h: AdminHarness;

beforeEach(async () => {
  h = await startAdminHarness(NOW);
  seedAccount(h);
});

const get = (url: string) => h.app.inject({ method: 'GET', url, headers: { cookie: h.cookie } });

/** Zakresy bloków z data-show: od znacznika otwierającego do pasującego </div>. */
function showBlocks(html: string): Array<{ rule: string; from: number; to: number; tag: string }> {
  const out: Array<{ rule: string; from: number; to: number; tag: string }> = [];
  for (const m of html.matchAll(/<(\w+)\b[^>]*\bdata-show="([^"]*)"[^>]*>/g)) {
    const name = m[1]!;
    const re = new RegExp(`<${name}\\b|</${name}>`, 'g');
    re.lastIndex = m.index + m[0].length;
    let depth = 1;
    let end = html.length;
    for (let t = re.exec(html); t !== null; t = re.exec(html)) {
      depth += t[0].startsWith('</') ? -1 : 1;
      if (depth === 0) { end = t.index; break; }
    }
    out.push({ rule: m[2]!, from: m.index, to: end, tag: m[0] });
  }
  return out;
}

/** Reguły data-show bloków, w których stoi napis. */
function rulesAround(html: string, needle: string): string[] {
  const at = html.indexOf(needle);
  expect(at, needle).toBeGreaterThan(-1);
  return showBlocks(html).filter((b) => b.from < at && at < b.to).map((b) => b.rule);
}

const SIMPLE = '/integracje/nowa?rodzaj=sms_group&ustawienie=sms-grupa';
const ADVANCED = `${SIMPLE}&tryb=zaawansowany`;

describe('data-show formularza grupy', () => {
  for (const url of [SIMPLE, ADVANCED]) {
    it(`${url.includes('zaawansowany') ? 'zaawansowany' : 'prosty'}: pola i podpowiedzi w blokach właściwego trybu`, async () => {
      const form = (await get(url)).body;
      const expected: Array<[string, string[]]> = [
        ['name="mode" value="system"', []],
        ['Nadpis nie potwierdza tożsamości nadawcy. Sieć komórkowa', ['mode=system']],
        ['name="originAck"', ['mode=system']],
        ['name="senders"', ['mode=lists']],
        ['name="origs"', ['mode=system']],
        ['name="recipients"', ['mode!=closed']],
        ['name="members"', ['mode=closed']],
        ['name="prefix"', []],
        ['Prefiks jest pierwszym słowem SMS-a i wskazuje tę grupę.', []],
        ['W tym trybie prefiks liczy co najmniej 5 znaków.', ['mode=system']],
        ['name="confirmEnabled"', ['mode!=system']],
        [SYSTEM_CONFIRM_NOTE, ['mode=system']],
      ];
      if (url === ADVANCED) expected.push(['Przy dużej liście warto obniżyć limit burzy.', ['mode=system']], ['name="throttleLimit"', []]);
      for (const [needle, rules] of expected) expect(rulesAround(form, needle), needle).toEqual(rules);
      // Atrybut hidden działa tylko na bloku bez klasy: klasa z display (na przykład .field) go nadpisuje.
      for (const b of showBlocks(form)) expect(b.tag, b.tag).toMatch(/^<div data-show="[^"]*">$/);
    });
  }
});
