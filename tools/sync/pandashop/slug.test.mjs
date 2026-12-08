/**
 * Teste pe rezolvarea coliziunilor de slug. Funcții pure, fără bază.
 *
 *   node --test tools/sync/pandashop/slug.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { slugLiber, diferentiatoriSlug } from './slug.mjs';

const REZERVATE = new Set(['contact', 'catalog']);

test('baza liberă rămâne baza', () => {
  assert.equal(slugLiber('ceat-winterdrive-225-40-r18-92v', new Set(), REZERVATE, ['92v'], '123'), 'ceat-winterdrive-225-40-r18-92v');
});

test('tokenul care deosebește eliberează slug-ul', () => {
  const luate = new Set(['x-225-45-r17-94y-rft']);
  assert.equal(slugLiber('x-225-45-r17-94y-rft', luate, REZERVATE, ['94y', 'runflat'], '123'), 'x-225-45-r17-94y-rft-runflat');
});

test('tokenii deja prezenți ca segment se sar', () => {
  const luate = new Set(['x-225-45-r17-94y-xl']);
  assert.equal(slugLiber('x-225-45-r17-94y-xl', luate, REZERVATE, ['94y', 'xl'], '123'), 'x-225-45-r17-94y-xl-123');
});

test('tokenii se cumulează până la primul liber', () => {
  const luate = new Set(['x-1', 'x-1-mo']);
  assert.equal(slugLiber('x-1', luate, REZERVATE, ['mo', 'runflat'], '123'), 'x-1-mo-runflat');
});

test('fără tokeni utili, coada e codul furnizorului', () => {
  /* „Quatrac PRO+" și „Quatrac PRO" dau același slug — punctuația dispare.
     Niciun token nu le deosebește; codul o face, determinist. */
  const luate = new Set(['vredestein-quatrac-pro-205-55-r16-91v']);
  assert.equal(
    slugLiber('vredestein-quatrac-pro-205-55-r16-91v', luate, REZERVATE, ['91v'], '3131764'),
    'vredestein-quatrac-pro-205-55-r16-91v-3131764',
  );
});

test('codul ocupat și el → contor, tot determinist', () => {
  const luate = new Set(['x-1', 'x-1-123']);
  assert.equal(slugLiber('x-1', luate, REZERVATE, [], '123'), 'x-1-123-2');
  assert.equal(slugLiber('x-1', luate, REZERVATE, [], '123'), 'x-1-123-2', 'aceeași stare, același rezultat');
});

test('slug-ul rezervat de o rută se sufixează, nu se oprește', () => {
  assert.equal(slugLiber('contact', new Set(), REZERVATE, [], '01212005'), 'contact-01212005');
});

test('baza goală rămâne goală — golul e motiv de carantină în amonte', () => {
  assert.equal(slugLiber('', new Set(), REZERVATE, ['xl'], '123'), '');
});

test('codul cu caractere străine se curăță', () => {
  const luate = new Set(['x-1']);
  assert.equal(slugLiber('x-1', luate, REZERVATE, [], '105f6fc6-c8f0-11e4'), 'x-1-105f6fc6-c8f0-11e4');
});

test('diferentiatorii vin din titlul parsat, în ordinea omologare → indici → construcție', () => {
  assert.deepEqual(
    diferentiatoriSlug({ oe: 'mo', loadIndex: '121/119', speedIndex: 'R', isXl: true, isRunflat: true }, { isStudded: true }),
    ['mo', '121119r', 'xl', 'runflat', 'cu-crampoane'],
  );
  assert.deepEqual(diferentiatoriSlug({ oe: 'star' }, {}), ['bmw'], '„*" e omologarea BMW');
  assert.deepEqual(diferentiatoriSlug({}, {}), []);
  assert.deepEqual(diferentiatoriSlug(null, {}), []);
});
