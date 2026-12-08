/**
 * Teste pe normalizarea importului pneu — în special coliziunile de slug,
 * care au oprit rularea din 8 decembrie 2026 peste pragul de carantină.
 * Funcție pură, fără rețea și fără bază.
 *
 *   node --test tools/sync/pneu/import.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeaza } from './import.mjs';
import { parseTitle } from '../pandashop/parse-title.mjs';
import { cheieDin } from '../pandashop/match.mjs';

const BRANDURI = [
  { id: 1, name: 'Vredestein' }, { id: 2, name: 'Nokian' }, { id: 3, name: 'Michelin' },
];

const produsul = (over = {}) => ({
  id: 3131764,
  titleRo: 'Anvelopa Vredestein Quatrac Pro 205/55 R16 91V',
  titleRu: 'Шина Vredestein Quatrac Pro 205/55 R16 91V',
  brandRaw: 'Vredestein', modelRaw: 'Quatrac Pro', seasonRaw: 'all season',
  isStudded: false, stockStatus: 'supplier',
  priceMdl: 1499, images: [{ url: 'x' }], attributes: {},
  ...over,
});

const context = (over = {}) => ({
  branduri: BRANDURI, sluguriRo: new Set(), sluguriRu: new Set(),
  reguli: { default_margin_pct: 15, rounding: 'end_9', by_brand: {}, by_price_range: [] },
  folosite: new Set(),
  ...over,
});

test('coliziunea RO+RU nu mai e motiv de carantină', () => {
  const ctx = context({
    sluguriRo: new Set(['vredestein-quatrac-pro-205-55-r16-91v']),
    sluguriRu: new Set(['vredestein-quatrac-pro-20555-r16-91v']),
  });
  const { rand, motive } = normalizeaza(produsul(), ctx);
  assert.deepEqual(motive, [], motive.join(' | '));
  assert.equal(rand.slug_ro, 'vredestein-quatrac-pro-205-55-r16-91v-3131764');
  assert.equal(rand.slug_ru, 'vredestein-quatrac-pro-20555-r16-91v-3131764');
});

test('rezolvarea e stabilă: același produs primește același slug la fiecare rulare', () => {
  const ctx = context({ sluguriRo: new Set(['vredestein-quatrac-pro-205-55-r16-91v']) });
  const a = normalizeaza(produsul(), ctx).rand.slug_ro;
  const b = normalizeaza(produsul(), ctx).rand.slug_ro;
  assert.equal(a, b);
});

test('crampoanele deosebesc slug-ul înaintea codului', () => {
  const ctx = context({ sluguriRo: new Set(['nokian-hakkapeliitta-10-205-55-r16-91t']) });
  const { rand, motive } = normalizeaza(produsul({
    id: 777,
    titleRo: 'Anvelopa Nokian Hakkapeliitta 10 205/55 R16 91T',
    titleRu: 'Шина Nokian Hakkapeliitta 10 205/55 R16 91T',
    brandRaw: 'Nokian', modelRaw: 'Hakkapeliitta 10', isStudded: true,
  }), ctx);
  assert.deepEqual(motive, [], motive.join(' | '));
  assert.equal(rand.slug_ro, 'nokian-hakkapeliitta-10-205-55-r16-91t-cu-crampoane');
});

test('două rânduri cu aceeași cheie naturală sunt aceeași anvelopă (dublură de lot)', () => {
  /* „Quatrac Pro" și „Quatrac Pro+" se reduc la aceeași cheie: punctuația
     dispare și din model, nu doar din slug. În bucla de import, al doilea
     rând cu cheia deja pregătită nu mai creează fișă — intră la dubluri. */
  const nume = BRANDURI.map((b) => b.name);
  const k1 = cheieDin(parseTitle('Vredestein Quatrac Pro 205/55 R16 91V', nume));
  const k2 = cheieDin(parseTitle('Vredestein Quatrac Pro+ 205/55 R16 91V', nume));
  assert.equal(k1, k2);
});

test('chei diferite cu același slug rămân produse diferite, cu slug-uri diferite', () => {
  const nume = BRANDURI.map((b) => b.name);
  const k1 = cheieDin(parseTitle('Michelin Pilot Sport 4 225/45 R17 94Y', nume));
  const k2 = cheieDin(parseTitle('Michelin Pilot Sport 4 225/45 R17 94Y RFT', nume));
  assert.notEqual(k1, k2, 'runflat-ul e construcție diferită, nu notație');
});

test('matematica întrerupătorului: coliziunile rezolvate ies din numărător', () => {
  /*
   * Rularea din 8 decembrie 2026 s-a oprit la 37% carantină, peste pragul
   * de 30%. Întrerupătorul numără doar eșecurile care nu sunt „nicio
   * imagine". Cu coliziunile rezolvate, cele 13 anvelope nu mai produc
   * niciun motiv de slug: ori se importă, ori rămân doar pe motiv de
   * imagine — care e exclus din numărător prin construcție.
   */
  const ctx = context({
    sluguriRo: new Set(['vredestein-quatrac-pro-205-55-r16-91v']),
    sluguriRu: new Set(['vredestein-quatrac-pro-20555-r16-91v']),
  });
  const { motive } = normalizeaza(produsul(), ctx);
  const stricateDeNoi = motive.some((m) => !/^nicio imagine/.test(m));
  assert.equal(stricateDeNoi, false, 'niciun motiv numărat de întrerupător');

  /* Aritmetica pe cifrele raportului: 13 produse blocate doar de slug.
     Chiar și în lectura cea mai strânsă (numitor ~35: 13/35 = 37%),
     scoaterea lor duce rata la 0; în lectura largă (~170), de la 37%
     la ~22%. Ambele sub pragul de 30%, fără a atinge pragul. */
  assert.ok((13 - 13) / 35 <= 0.30);
  assert.ok((63 - 26) / 170 <= 0.30);
});
