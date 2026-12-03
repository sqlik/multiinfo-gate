import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { buildOpenApiDocument } from '../../src/api/openapi.ts';
import { paGroupBodySchema, paMessageBodySchema, paPackageBodySchema } from '../../src/api/pa-integrations.ts';
import { apiServerRoutes } from '../helpers/routes.ts';

let trasy: string[];

beforeAll(async () => {
  trasy = await apiServerRoutes();
});

describe('opis API', () => {
  const doc = buildOpenApiDocument();

  it('ma wersję formatu, tytuł oraz wersję bramki', () => {
    // Wersja 3.0, a nie 3.1: konektor własny Power Platform czyta tylko 2.0 oraz 3.0.
    expect(doc.openapi).toMatch(/^3\.0\./);
    expect(doc.info.title).toBe('Multiinfo Gate');
    expect(doc.info.version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(doc.info.license.url).toMatch(/^https:\/\//);
  });

  it('opisuje każdą trasę publicznego API i żadnej zmyślonej', () => {
    // Adres wejściowy integracji ma osobne uwierzytelnienie i osobną dokumentację, więc go tu nie ma.
    const publiczne = trasy.filter((t) => !t.includes('/hooks/')).sort();
    const opisane: string[] = [];
    for (const [sciezka, pozycja] of Object.entries(doc.paths)) {
      for (const metoda of Object.keys(pozycja)) opisane.push(`${metoda} ${sciezka}`);
    }
    expect(publiczne.length).toBeGreaterThan(8);
    expect(opisane.sort()).toEqual(publiczne);
  });

  it('wysyłka wymaga klucza oraz opisuje wszystkie pola body', () => {
    const wyslij = doc.paths['/v1/messages']!.post!;
    expect(wyslij.security).toEqual([{ bearerAuth: [] }]);
    const schema = wyslij.requestBody!.content['application/json']!.schema;
    expect(Object.keys(schema.properties!).sort()).toEqual(
      ['campaign', 'costCenter', 'deliveryReport', 'encoding', 'inReplyTo', 'linkDomain', 'linkValidityDays', 'maxParts', 'orig',
        'serviceId', 'shortenLinks', 'text', 'to', 'validTo'],
    );
    expect(schema.required!.slice().sort()).toEqual(['text', 'to']);
  });

  it('każde pole body wysyłki ma opis po polsku', () => {
    const schema = doc.paths['/v1/messages']!.post!.requestBody!.content['application/json']!.schema;
    for (const [nazwa, pole] of Object.entries(schema.properties!)) {
      expect(pole.description, nazwa).toBeTruthy();
    }
  });

  it('wywołania integracji z Power Automate opisują każde pole body, bez usługi i nadpisu, ze zlecającym', () => {
    const ciala = {
      '/v1/integrations/{id}/messages': paMessageBodySchema.shape,
      '/v1/integrations/{id}/packages': paPackageBodySchema.shape,
      '/v1/integrations/{id}/group': paGroupBodySchema.shape,
    };
    for (const [sciezka, shape] of Object.entries(ciala)) {
      const operacja = doc.paths[sciezka]!.post!;
      expect(operacja.parameters![0], sciezka).toMatchObject({ name: 'id', in: 'path', required: true });
      const schema = operacja.requestBody!.content['application/json']!.schema;
      expect(Object.keys(schema.properties!).sort(), sciezka).toEqual(Object.keys(shape).sort());
      for (const [nazwa, pole] of Object.entries(schema.properties!)) expect(pole.description, `${sciezka} ${nazwa}`).toBeTruthy();
      expect(schema.properties!['requestedBy']!.maxLength, sciezka).toBe(100);
    }
    const numer = doc.paths['/v1/integrations/{id}/messages']!.post!.requestBody!.content['application/json']!.schema.properties!['to']!;
    expect(numer.type).toBe('string');
    expect(numer.description).toMatch(/[Pp]usty numer/);
    expect(doc.paths['/v1/integrations']!.get!.operationId).toBe('listaIntegracjiPowerAutomate');
    expect(Object.keys(doc.components.schemas)).toEqual(expect.arrayContaining(['IntegracjaPowerAutomate', 'WysylkaDoGrupy']));
    // Rozsyłka, także zwykła, przyjmuje klucz idempotencji.
    for (const path of ['/v1/packages', '/v1/integrations/{id}/packages']) {
      expect(doc.paths[path]!.post!.parameters!.map((p) => p.name), path).toContain('Idempotency-Key');
    }
    // Odpowiedź grupy nie podaje numerów członków listy.
    const wiadomosc = doc.components.schemas.WysylkaDoGrupy!.properties!.messages!.items!;
    expect(Object.keys(wiadomosc.properties!)).toEqual(['id', 'status', 'parts']);
    expect(wiadomosc.required).toEqual(['id', 'status', 'parts']);
  });

  it('każde pole odpowiedzi odczytu ma opis po polsku', () => {
    for (const nazwa of ['Wiadomosc', 'WiadomoscPrzychodzaca', 'Rozsylka', 'WierszRaportu', 'IntegracjaPowerAutomate', 'WysylkaDoGrupy',
      'Kampania', 'SzczegolyKampanii']) {
      const schema = doc.components.schemas[nazwa]!;
      for (const [pole, opis] of Object.entries(schema.properties!)) {
        expect(opis.description, `${nazwa}.${pole}`).toBeTruthy();
      }
    }
  });

  it('każda odpowiedź błędu niesie opis błędu w tym samym kształcie', () => {
    const blad = doc.components.schemas['Blad']!;
    expect(Object.keys(blad.properties!).sort()).toEqual(['code', 'message', 'providerCode']);
    expect(blad.required!.slice().sort()).toEqual(['code', 'message']);

    for (const [sciezka, pozycja] of Object.entries(doc.paths)) {
      for (const [metoda, operacja] of Object.entries(pozycja)) {
        for (const [kod, odpowiedz] of Object.entries(operacja.responses)) {
          if (Number(kod) < 400) continue;
          const gdzie = `${metoda.toUpperCase()} ${sciezka} ${kod}`;
          const ref = odpowiedz.content?.['application/json']?.schema.$ref;
          expect(ref, gdzie).toBeTruthy();
          const nazwa = ref!.replace('#/components/schemas/', '');
          expect(doc.components.schemas[nazwa]?.properties?.['error']?.$ref, gdzie)
            .toBe('#/components/schemas/Blad');
        }
      }
    }
  });

  it('każda trasa poza stanem bramki wymaga klucza', () => {
    for (const [sciezka, pozycja] of Object.entries(doc.paths)) {
      for (const operacja of Object.values(pozycja)) {
        expect(operacja.security, sciezka).toEqual(sciezka === '/healthz' ? [] : [{ bearerAuth: [] }]);
      }
    }
  });

  it('stan bramki opisuje tryb awaryjny odpowiedzią 503 ze stanem unavailable', () => {
    const odp = doc.paths['/healthz']!['get']!.responses['503'];
    const ref = odp?.content?.['application/json']?.schema.$ref;
    expect(ref).toBe('#/components/schemas/StanNiedostepny');
    expect(doc.components.schemas['StanNiedostepny']?.properties?.['status']?.enum).toEqual(['unavailable']);
  });

  it('nazwa operacji jest niepowtarzalna, bo po niej nazywają się metody wygenerowanego klienta', () => {
    const nazwy = Object.values(doc.paths).flatMap((p) => Object.values(p)).map((o) => o.operationId);
    expect(new Set(nazwy).size).toBe(nazwy.length);
  });

  it('pole skipped wymienia wszystkie powody pominięcia linku', () => {
    const reasons: { enum?: unknown; description?: string }[] = [];
    const walk = (node: unknown): void => {
      if (node === null || typeof node !== 'object') return;
      const props = (node as { properties?: Record<string, unknown> }).properties;
      const skipped = props?.skipped as { items?: { properties?: { reason?: { enum?: unknown; description?: string } } } } | undefined;
      if (skipped?.items?.properties?.reason) reasons.push(skipped.items.properties.reason);
      for (const value of Object.values(node)) walk(value);
    };
    walk(doc);
    expect(reasons.length).toBeGreaterThan(0);
    for (const reason of reasons) {
      expect(reason.enum).toEqual(['domain_not_allowed', 'too_long', 'too_many']);
      expect(reason.description).toMatch(/too_long.*2048.*too_many.*10/s);
    }
  });

  it('opis odpowiedzi 400 każdej operacji wysyłki wymienia link_domain_not_allowed', () => {
    const paths = ['/v1/messages', '/v1/packages', '/v1/integrations/{id}/messages', '/v1/integrations/{id}/packages', '/v1/integrations/{id}/group'];
    for (const path of paths) {
      const op = (doc.paths as Record<string, Record<string, { responses: Record<string, { description?: string }> }>>)[path]!.post!;
      expect(op.responses['400']!.description, path).toContain('link_domain_not_allowed');
    }
  });

  it('opis pola linkDomain wymienia zgłoszenie domain_unavailable przy wyłączonej domenie', () => {
    const walk = (node: unknown, found: string[]): string[] => {
      if (node === null || typeof node !== 'object') return found;
      const props = (node as { properties?: Record<string, { description?: string }> }).properties;
      if (props?.linkDomain?.description) found.push(props.linkDomain.description);
      for (const value of Object.values(node)) walk(value, found);
      return found;
    };
    const descriptions = walk(doc, []);
    expect(descriptions.length).toBeGreaterThan(0);
    for (const d of descriptions) expect(d).toMatch(/link_domain_not_allowed.*domain_unavailable/s);
  });

  it('opisy pól mówią o okresie przechowywania, a nie o retencji, tak jak dokumentacja skracacza', () => {
    const tekst = JSON.stringify(doc);
    expect(tekst).not.toMatch(/retencj/i);
    expect(tekst).toContain('Czy bramka usunęła szczegóły krótkich linków po okresie przechowywania, czyli 30 dni po wygaśnięciu linków');
    expect(tekst).toContain('Chwila usunięcia szczegółów odbiorców po okresie przechowywania, czyli 30 dni po wygaśnięciu linków');
  });

  it('rozsyłka z terminem: stany scheduled i overdue z opisami, handoverAt, trasa cancel z 404 i 409, kod start_at_too_far', () => {
    const rozsylka = doc.components.schemas.Rozsylka!;
    const status = rozsylka.properties!.status!;
    expect(status.enum).toEqual(['scheduled', 'overdue', 'queued', 'open', 'sending', 'completed', 'cancelled', 'failed']);
    for (const stan of status.enum!) expect(status.description, stan).toContain(`${stan} - `);
    expect(rozsylka.properties!.handoverAt).toMatchObject({ type: 'string', format: 'date-time', nullable: true });
    expect(rozsylka.properties!.handoverAt!.description).toBeTruthy();
    expect(rozsylka.required).toContain('handoverAt');

    for (const sciezka of ['/v1/packages', '/v1/integrations/{id}/packages']) {
      const operacja = doc.paths[sciezka]!.post!;
      const przyjeta = operacja.responses['202']!.content!['application/json']!.schema;
      expect(Object.keys(przyjeta.properties!), sciezka).toEqual(expect.arrayContaining(['startAt', 'handoverAt']));
      expect(przyjeta.required, sciezka).not.toContain('handoverAt');
      expect(operacja.responses['400']!.description, sciezka).toContain('start_at_too_far');
    }

    const anuluj = doc.paths['/v1/packages/{id}/cancel']!.post!;
    expect(anuluj.operationId).toBe('anulujRozsylke');
    expect(anuluj.security).toEqual([{ bearerAuth: [] }]);
    expect(Object.keys(anuluj.responses).sort()).toEqual(['200', '401', '404', '409', '429']);
    expect(anuluj.responses['200']!.content!['application/json']!.schema.properties!.status!.enum).toEqual(['cancelled']);
    expect(JSON.stringify(anuluj.responses['409'])).toContain('package_not_cancellable');
    expect(JSON.stringify(anuluj.responses['409'])).toContain('Rozsyłka została już przekazana do Multiinfo, które nie pozwala jej anulować.');
    expect(JSON.stringify(anuluj.responses['404'])).toContain('package_not_found');
  });

  it('odczyt wiadomości przychodzących i inReplyTo opisują SMS należący do grupy SMS innego klucza (1.15)', () => {
    const lista = doc.paths['/v1/inbound']!.get!;
    expect(lista.description).toContain('Lista nie zawiera SMS-ów należących do grupy SMS innego klucza');
    const jedna = doc.paths['/v1/inbound/{id}']!.get!;
    expect(jedna.responses['404']!.description).toContain('wiadomość z usługi spoza uprawnień klucza albo SMS należący do grupy SMS innego klucza. Bramka nie rozróżnia tych sytuacji');
    const wyslij = doc.paths['/v1/messages']!.post!;
    expect(wyslij.requestBody!.content['application/json']!.schema.properties!.inReplyTo!.description).toContain('Dla SMS-a należącego do grupy SMS innego klucza bramka zwraca błąd in_reply_to_unknown, tak jak dla wiadomości nieistniejącej.');
    expect(wyslij.responses['400']!.description).toContain('in_reply_to_unknown');
  });

  it('zapisany plik zgadza się z modułem', () => {
    const zapisany = JSON.parse(readFileSync('docs/openapi.json', 'utf8'));
    expect(zapisany).toEqual(JSON.parse(JSON.stringify(doc)));
  });
});
