/**
 * Teste pe dicționarul manual (src/lib/i18n.ts).
 *
 *   node --test tools/i18n.test.mjs
 *
 * Motivul: în producție au apărut TypeError-uri la randare —
 * „Cannot read properties of undefined (reading 'summer')", (reading
 * 'perTyre'), (reading 'supplierStock') — toate din `d = t(locale)` cu un
 * locale din afara {ro, ru}: `dictionaries[locale]` era `undefined`, iar
 * primul câmp citit arunca și cădea pagina întreagă. `t()` trebuie să fie
 * totală: orice locale necunoscut cade pe dicționarul ro.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { dictionaries, t } from '../src/lib/i18n.ts';

test('limbile cunoscute își dau dicționarul lor', () => {
  assert.equal(t('ro'), dictionaries.ro);
  assert.equal(t('ru'), dictionaries.ru);
  assert.equal(t('ro').summer, 'Vară');
  assert.equal(t('ru').supplierStock, 'Доступно');
  assert.equal(t('ru').perTyre, 'за шину');
});

test('un locale necunoscut cade pe ro, nu pe undefined', () => {
  for (const bad of ['en', 'RO', 'ro-MD', '', undefined, null]) {
    const d = t(bad);
    assert.equal(d, dictionaries.ro, `locale ${String(bad)} trebuie să dea dicționarul ro`);
    /* Exact citirile care aruncau în producție: */
    assert.equal(typeof d.summer, 'string');
    assert.equal(typeof d.perTyre, 'string');
    assert.equal(typeof d.supplierStock, 'string');
  }
});

test('dicționarele au aceleași chei în ambele limbi', () => {
  assert.deepEqual(Object.keys(dictionaries.ru).sort(), Object.keys(dictionaries.ro).sort());
  for (const [locale, dict] of Object.entries(dictionaries)) {
    for (const [cheie, valoare] of Object.entries(dict)) {
      assert.equal(typeof valoare, 'string', `${locale}.${cheie} trebuie să fie text`);
      assert.ok(valoare.length > 0, `${locale}.${cheie} nu trebuie să fie gol`);
    }
  }
});
