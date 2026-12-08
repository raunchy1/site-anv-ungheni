#!/usr/bin/env node
/**
 * IMPORTUL PRODUSELOR NOI. Gate B.
 *
 * Se importă DOAR produse pe care detectorul le-a văzut ca noi. Niciun produs
 * existent nu e citit ca să fie modificat și nu există în tot directorul ăsta o
 * singură operație de UPDATE sau DELETE pe `products` — `db-write.mjs` o refuză.
 *
 * ȘASE VERIFICĂRI, TOATE OBLIGATORII. Un produs care pică oricare dintre ele
 * merge în carantină întreg, nu intră în catalog pe jumătate:
 *
 *   1. dimensiune parsată de parserul existent
 *   2. brand care există deja la noi — niciodată creat automat
 *   3. preț prezent și pozitiv
 *   4. cel puțin o imagine descărcată
 *   5. titlu în ambele limbi
 *   6. slug fără coliziune, nici cu produsele noastre, nici cu rutele rezervate
 *
 * Cazul „fără preț" e special: nu e carantină, e listă de așteptare. Produsul
 * există la ei, doar că azi nu se poate cumpăra. `status = 'no_price'`, iar la
 * următoarea rulare se verifică din nou.
 *
 *   node --env-file=.env.local tools/sync/pandashop/import.mjs            # dry-run
 *   node --env-file=.env.local tools/sync/pandashop/import.mjs --limit 50 --apply
 */
import { pathToFileURL } from 'node:url';
import { config } from './config.mjs';
import { createHttp } from './http.mjs';
import { createHtmlSource } from './html-source.mjs';
import { readAll, readBrands } from './db.mjs';
import { insert, insertReturning, update } from './db-write.mjs';
import { parseTitle } from './parse-title.mjs';
import { normalizeSeason } from '../../scraper/parse-product.mjs';
import { slugRo, slugRu, titluCatalog, diferentiatoriSlug, slugLiber } from './slug.mjs';
import { calculeazaPret } from './pricing.mjs';
import { pregatesteImagini } from './images.mjs';
import { detecteaza } from './detect.mjs';
import { iaLacatul, elibereazaLacatul } from './lock.mjs';
import { reimprospateazaContoarele } from './counters.mjs';
import { indexeazaCatalogul, potriveste, potrivireRelaxata } from './match.mjs';
import { scrieSurse } from '../pneu/sources.mjs';

/* Rutele care nu sunt produse. Un produs cu slug-ul `contact` ar înlocui tăcut
   pagina de contact — vezi tools/route-map/check-collisions.ts. */
export const REZERVATE = new Set([
  'catalog-anvelope', 'senzori-presiune-anvelope', 'servicii', 'contact', 'cos', 'checkout',
  'comanda', 'favorite', 'comparare', 'admin', 'api', 'ru', 'cont', 'cautare', 'design-system',
  'sitemap.xml', 'robots.txt', '_next', 'image', 'opengraph-image', 'icon', 'favicon.ico',
  'katalog-shin', 'datchiki-davleniya-v-shinah', 'uslugi', 'kontakty', 'korzina',
  'oformlenie-zakaza', 'zakaz', 'izbrannoe', 'sravnenie', 'poisk',
]);

/**
 * Marca e pe lista celor scoase din catalog? Comparația e pe numele normalizat,
 * ca „POWERTRAC", „Powertrac" și „ powertrac " să fie același lucru.
 */
export function esteExclus(nume) {
  const n = String(nume ?? '').trim().toLowerCase();
  return n !== '' && config.brands.excluse.includes(n);
}

/**
 * Normalizează un produs de la ei în forma rândului nostru, sau spune de ce nu se poate.
 * Funcție pură: nicio cerere de rețea, niciun efect. De aceea e testabilă.
 */
export function normalizeaza(sursa, { branduri, sluguriRo, sluguriRu, reguli }) {
  const motive = [];
  /* Titlul intră în catalog fără cuvântul lor de categorie: cele 15.008 titluri
     ale noastre încep cu brandul, nu cu „Anvelopa". */
  const titluRo = titluCatalog(sursa.titleRo);
  const titluRu = titluCatalog(sursa.titleRu);
  const t = parseTitle(titluRo, branduri.map((b) => b.name));

  /* Mărcile scoase din catalog se opresc aici, înaintea oricărei alte verificări:
     nu e un defect de date, e o decizie comercială, iar carantina n-are ce face
     cu ele. `esteExclus` se uită și la brandul parsat, și la cel brut de la ei —
     marca poate lipsi din `brands` tocmai pentru că a fost ștearsă. */
  const brandBrut = String(t.brand ?? sursa.brandRaw ?? '');
  if (esteExclus(brandBrut) || esteExclus(sursa.brandRaw)) {
    return { rand: null, motive: [], exclus: brandBrut || sursa.brandRaw || '—' };
  }

  if (!t.size_raw) motive.push('dimensiune neparsată');
  const brand = branduri.find((b) => b.name.toLowerCase() === String(t.brand ?? '').toLowerCase());
  if (!brand) motive.push(`brand necunoscut: ${t.brand ?? sursa.brandRaw ?? '—'}`);
  if (!titluRo) motive.push('titlu RO lipsă');
  if (!titluRu) motive.push('titlu RU lipsă');

  const pret = calculeazaPret(sursa.priceMdl, brand?.name, reguli);

  /* Coliziunea de slug se rezolvă cu sufix determinist (vezi slug.mjs), nu cu
     carantină: cheia naturală a stabilit deja că e altă anvelopă. */
  const tokeni = diferentiatoriSlug(t, sursa);
  const slug_ro = slugLiber(slugRo(titluRo), sluguriRo, REZERVATE, tokeni, sursa.id);
  const slug_ru = slugLiber(slugRu(titluRu || titluRo), sluguriRu, REZERVATE, tokeni, sursa.id);
  if (!slug_ro) motive.push('slug RO gol');

  const rand = {
    /* `legacy_product_id` e NOT NULL UNIQUE din vremea OpenCart. Produsele venite
       prin sincronizare n-au avut niciodată un ID OpenCart, așa că primesc unul
       negativ, derivat din al lor — nu se poate ciocni cu nimic din 1..999999. */
    legacy_product_id: -Math.abs(hashNumeric(sursa.id)),
    pandashop_id: String(sursa.id),
    source: 'pandashop_sync',
    primary_source: 'pandashop',
    slug_ro,
    slug_ru: slug_ru || null,
    category: 'anvelope',
    brand_id: brand?.id ?? null,
    brand_name: brand?.name ?? null,
    attr_manufacturer: sursa.brandRaw ?? null,
    model: t.model || null,
    size_system: t.size_system,
    width: t.width,
    aspect: t.aspect,
    overall_diameter_in: t.overall_diameter_in,
    section_width_in: t.section_width_in,
    diameter: t.diameter,
    size_raw: t.size_raw,
    size_source: t.size_raw ? 'title' : 'none',
    load_index: t.loadIndex,
    speed_index: t.speedIndex,
    season: normalizeSeason(sursa.seasonRaw) ?? null,
    is_xl: t.isXl,
    is_runflat: t.isRunflat,
    is_studded: Boolean(sursa.isStudded),
    is_commercial: /C$/i.test(String(t.diameter ?? '')),
    price_mdl: pret?.pret ?? null,
    source_price_mdl: sursa.priceMdl ?? null,
    price_source: 'api_sync',
    price_updated_at: new Date().toISOString(),
    price_locked: false,
    stock_status: 'supplier',
    title_ro: titluRo,
    title_ru: titluRu || null,
    description_ro: sursa.descriptionRo || null,
    description_ru: sursa.descriptionRu || null,
    /* Meta-urile se scriu la import, dupa conventia celor 15.010 fise vechi.
       Fara ele fisa intra in index fara descriere — Google isi alege singur o
       propozitie din pagina, de obicei tabelul de specificatii. */
    ...meta(titluRo, titluRu || titluRo),
    attributes: sursa.attributes ?? {},
    in_catalog: true,
    is_active: true,
    imported_at: new Date().toISOString(),
  };

  return { rand, motive, pret, faraPret: !pret };
}

/**
 * Titlul si descrierea pentru motoarele de cautare, in exact forma folosita de
 * catalogul existent — inclusiv telefonul si bifele. Nu inventam un al doilea
 * stil pentru 66 de fise dintr-un catalog de 15.000.
 */
export function meta(titluRo, titluRu) {
  const tel = '068-263-644';
  return {
    meta_title_ro: `${titluRo} - cumpara in Ungheni`,
    meta_desc_ro: `Anvelope ${titluRo} - cele mai mici preturi din Ungheni. \u2714\ufe0fLivrare \u2714\ufe0fGarantie \u2742Oferim servicii de montare \u260e${tel}`,
    meta_title_ru: `${titluRu} - \u043a\u0443\u043f\u0438\u0442\u044c \u0432 \u0423\u043d\u0433\u0435\u043d\u0430\u0445`,
    meta_desc_ru: `\u0428\u0438\u043d\u044b ${titluRu} - \u043b\u0443\u0447\u0448\u0438\u0435 \u0446\u0435\u043d\u044b \u0432 \u0423\u043d\u0433\u0435\u043d\u044b \u2714\ufe0f\u0414\u043e\u0441\u0442\u0430\u0432\u043a\u0430 \u2714\ufe0f\u0413\u0430\u0440\u0430\u043d\u0442\u0438\u044f \u2742\u041f\u0440\u0435\u0434\u043e\u0441\u0442\u0430\u0432\u043b\u044f\u0435\u043c \u0448\u0438\u043d\u043e\u043c\u043e\u043d\u0442\u0430\u0436 \u260e${tel}`,
  };
}

/** ID numeric stabil din ID-ul lor, care poate fi text sau UUID. */
function hashNumeric(id) {
  let h = 0;
  for (const c of String(id)) h = (h * 31 + c.charCodeAt(0)) % 2_000_000_000;
  return h || 1;
}

/**
 * Lotul unei rulări: cel mult `maxNoi` produse noi, în ordine deterministă —
 * codul furnizorului crescător, comparație de text. ID-urile pandashop au
 * zerouri în față („00170643") și unele sunt UUID-uri; o comparație numerică
 * ar amesteca ID-uri distincte, cea de text e o ordine totală stabilă.
 *
 * Restul se AMÂNĂ, nu se aruncă: pentru ele nu se scrie nimic în
 * `pandashop_seen`, deci următoarea rulare le detectează din nou și continuă
 * restanța. Funcție pură, ca să poată fi testată fără rețea și fără bază.
 */
export function alegeLot(noi, maxNoi, limit = Infinity) {
  const ordonate = [...noi].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const marime = Math.max(0, Math.min(maxNoi, limit));
  return { lot: ordonate.slice(0, marime), amanate: ordonate.slice(marime) };
}

/**
 * O rulare completă. CLI-ul și cronul apelează exact funcția asta — nu există
 * două căi de cod care s-ar putea comporta diferit în producție față de mână.
 *
 * @param {{apply?: boolean, limit?: number, full?: boolean, simuleaza?: number, actor?: string, log?: Function}} opts
 */
export async function ruleaza(opts = {}) {
  const { apply: aplica = false, limit = Infinity, full = false, simuleaza = 0, actor = 'manual' } = opts;
  /* Mărimea lotului unei rulări. Se poate ridica explicit pentru O rulare
     (`?max=N`) — după o pauză lungă a cronului, când restanța e reală și
     vrei să se golească mai repede, nu în loturi de câte 100. */
  const maxNoi = opts.maxNoi ?? config.breakers.maxNewPerRun;
  const log = opts.log ?? console.log;
  const t0 = Date.now();
  const jurnal = [];
  const spune = (...a) => { jurnal.push(a.join(' ')); log(...a); };

  const setari = (await readAll('settings', 'sync_enabled,pricing_rules'))[0] ?? {};
  if (setari.sync_enabled === false) {
    spune('sincronizarea e oprită din admin (settings.sync_enabled = false)');
    return { oprit: 'din_admin', jurnal, importate: [], carantina: [], faraPret: [], erori: [], excluse: [], detectate: 0, amanate: 0 };
  }

  spune('· citesc catalogul nostru…');
  const [branduri, produse, imagini, vazute] = await Promise.all([
    readBrands(),
    readAll('products', 'id,category,brand_name,model,width,aspect,diameter,load_index,speed_index,is_xl,is_runflat,title_ro,slug_ro,slug_ru,pandashop_id'),
    readAll('product_images', 'content_hash'), readAll('pandashop_seen', 'pandashop_id'),
  ]);
  /*
   * ANVELOPELE PE CARE LE AVEM DEJA DE LA ALT FURNIZOR.
   *
   * „Nou la pandashop" nu înseamnă „nou la noi": de când există pneu.md și
   * pneuexpert, o anvelopă apărută azi la pandashop e adesea una pe care o avem
   * deja, scrisă altfel („Bluearth WINT.V905" / „BluEarth Winter V905"). Doar
   * coliziunea de slug n-o prinde, deci ar intra a doua oară — două fișe, două
   * prețuri. Se caută după cheia naturală, ca la importul pneu, iar ce se
   * găsește se LEAGĂ (product_sources), nu se creează.
   */
  const numeBranduri = branduri.map((b) => b.name).filter(Boolean).sort((a, b) => b.length - a.length);
  const index = indexeazaCatalogul(produse, numeBranduri);
  const sluguriRo = new Set(produse.map((p) => p.slug_ro));
  const sluguriRu = new Set(produse.map((p) => p.slug_ru).filter(Boolean));
  const hashuri = new Set(imagini.map((i) => i.content_hash).filter(Boolean));
  const cunoscute = new Set(vazute.map((v) => v.pandashop_id));
  spune(`  ${produse.length} produse, ${branduri.length} branduri, ${hashuri.size} imagini distincte, ${cunoscute.size} ID-uri văzute`);

  /* SIMULARE. Ca să putem verifica pipeline-ul înainte ca pandashop să urce ceva
     nou, `--simuleaza N` uită N ID-uri din setul din memorie, deci detectorul le
     vede ca noi. Nu atinge baza. Refuzată împreună cu `--apply`: un import „real"
     pe produse simulate ar fi exact importul retroactiv pe care nu-l vrem. */
  if (simuleaza > 0) {
    if (aplica) throw new Error('simularea nu se combină cu scrierea');
    const sterse = [...cunoscute].slice(-simuleaza);
    for (const id of sterse) cunoscute.delete(id);
    spune(`· SIMULARE: ${sterse.length} ID-uri scoase din set, ca să pară noi`);
  }

  const http = createHttp({ ...config.http });
  const source = createHtmlSource(http);
  const { noi } = await detecteaza({ cunoscute, source, full: full || simuleaza > 0 });
  spune(`· produse noi detectate: ${noi.length}`);

  /* Pragul nu mai oprește rularea, o împarte în loturi (vezi `alegeLot`).
     Rostul lui rămâne: o singură rulare nu scrie mai mult de `maxNoi` produse
     noi, oricât de mare e restanța — un feed stricat nu poate rescrie
     catalogul dintr-o dată. Dar o restanță reală (cron oprit o lună, 589 de
     produse acumulate) nu mai blochează importul pentru totdeauna: se
     golește în câteva rulări. Întrerupătorul care oprește o rulare suspectă
     rămâne cel de carantină, calculat pe lotul încercat. */
  const { lot: deImportat, amanate } = alegeLot(noi, maxNoi, limit);
  if (amanate.length) {
    spune(`· lotul rulării: ${deImportat.length} produse (prag ${maxNoi}/rulare); ${amanate.length} amânate pentru rulările următoare`);
  }
  if (noi.length === 0) {
    spune('  nimic de făcut');
    return { jurnal, importate: [], carantina: [], faraPret: [], erori: [], excluse: [], detectate: 0, amanate: 0, durata: Date.now() - t0 };
  }

  const rezultate = { importate: [], carantina: [], faraPret: [], erori: [], excluse: [], legate: [], detectate: noi.length, amanate: amanate.length };

  for (const ref of deImportat) {
    try {
      const sursa = await source.fetchProduct(ref);
      if (!sursa) { rezultate.erori.push({ id: ref.id, motiv: '404 la extragere' }); continue; }

      const { rand, motive, pret, faraPret, exclus } = normalizeaza(sursa, { branduri, sluguriRo, sluguriRu, reguli: setari.pricing_rules });

      if (exclus) { rezultate.excluse.push({ id: ref.id, titlu: sursa.titleRo, brand: exclus }); continue; }

      const m = potriveste(sursa.titleRo, index, numeBranduri);
      const existent = m.stare === 'gasit' ? m.produs
        : m.stare === 'doar_la_ei' ? potrivireRelaxata(m.t, m.aproape) : null;
      if (existent) {
        rezultate.legate.push({ id: ref.id, titlu: sursa.titleRo, produs: existent.id, disponibil: !faraPret });
        continue;
      }

      if (faraPret && motive.length === 0) { rezultate.faraPret.push({ id: ref.id, titlu: sursa.titleRo }); continue; }

      const { imagini: imgs, erori: eImg } = await pregatesteImagini(sursa.images, hashuri, {
        dryRun: !aplica, altRo: rand.title_ro, altRu: rand.title_ru,
      });
      if (imgs.length === 0) motive.push(`nicio imagine descărcată${eImg.length ? `: ${eImg[0]}` : ''}`);
      /* O imagine care n-a putut fi adusă nu trece tăcut: ajunge în jurnalul rulării
         chiar dacă produsul a intrat cu celelalte. Pozele sunt jumătate din pagină. */
      if (eImg.length) rezultate.erori.push({ id: ref.id, motiv: `imagini ratate (${eImg.length}): ${eImg.join(' | ').slice(0, 200)}` });

      if (motive.length) { rezultate.carantina.push({ id: ref.id, titlu: sursa.titleRo, motive, rand }); continue; }

      rezultate.importate.push({ id: ref.id, rand, imgs, pret });
      /* Rezervăm slug-urile în memorie, ca două produse din aceeași rulare să nu
         se ciocnească între ele înainte să ajungă în bază. */
      sluguriRo.add(rand.slug_ro);
      if (rand.slug_ru) sluguriRu.add(rand.slug_ru);
    } catch (e) {
      rezultate.erori.push({ id: ref.id, motiv: e.message });
    }
  }

  const totalIncercate = deImportat.length;
  const rataCarantina = totalIncercate ? rezultate.carantina.length / totalIncercate : 0;

  spune(`\n${aplica ? 'APLIC' : 'DRY-RUN — nu se scrie nimic'}`);
  spune(`  de importat:      ${rezultate.importate.length}`);
  spune(`  le avem deja (se leagă, nu se creează): ${rezultate.legate.length}`);
  spune(`  în carantină:     ${rezultate.carantina.length}`);
  spune(`  fără preț (așteptare): ${rezultate.faraPret.length}`);
  spune(`  erori:            ${rezultate.erori.length}`);
  if (amanate.length) spune(`  amânate (lotul următor): ${amanate.length} din ${noi.length} detectate`);
  if (rezultate.excluse.length) spune(`  mărci scoase din catalog: ${rezultate.excluse.length} (${[...new Set(rezultate.excluse.map((e) => e.brand))].join(', ')})`);

  for (const c of rezultate.carantina.slice(0, 10)) spune(`   carantină ${c.id}: ${c.titlu} → ${c.motive.join('; ')}`);
  for (const x of rezultate.importate.slice(0, 20)) {
    spune(`\n  ${x.id}  ${x.rand.title_ro}`);
    spune(`    slug RO: ${x.rand.slug_ro}`);
    spune(`    slug RU: ${x.rand.slug_ru}`);
    spune(`    ${x.rand.size_raw} ${x.rand.load_index ?? ''}${x.rand.speed_index ?? ''}${x.rand.is_xl ? ' XL' : ''} · ${x.rand.season ?? 'fără sezon'} · ${x.rand.brand_name}`);
    spune(`    preț: ${x.rand.source_price_mdl} MDL + ${x.pret.pct}% (${x.pret.motiv}) = ${x.rand.price_mdl} MDL`);
    spune(`    imagini: ${x.imgs.length} (${x.imgs.filter((i) => i.refolosita).length} refolosite)`);
  }

  /* Întrerupătorul se verifică DUPĂ ce s-a tipărit raportul, nu înainte: dacă
     rularea se oprește, omul trebuie să vadă din ce cauză, nu doar că s-a oprit. */
  const peMotiv = {};
  for (const c of rezultate.carantina) for (const m of c.motive) {
    const cheie = m.replace(/:.*$/, '');
    peMotiv[cheie] = (peMotiv[cheie] ?? 0) + 1;
  }
  if (Object.keys(peMotiv).length) {
    spune('\n  motivele carantinei:');
    for (const [m, n] of Object.entries(peMotiv).sort((a, b) => b[1] - a[1])) spune(`    ${String(n).padStart(4)}  ${m}`);
  }

  if (rataCarantina > config.breakers.maxQuarantineShare) {
    throw new Error(`carantină ${(rataCarantina * 100).toFixed(0)}%, peste pragul de ${config.breakers.maxQuarantineShare * 100}% — se oprește fără să scrie`);
  }

  if (!aplica) {
    spune('\nNimic scris. Adaugă --apply.');
    return { ...rezultate, jurnal, dryRun: true, durata: Date.now() - t0 };
  }

  /* -------------------------------------------------------------- scrierea */
  let create = 0;
  for (const x of rezultate.importate) {
    const [creat] = await insertReturning('products', [x.rand]);
    if (x.imgs.length) await insert('product_images', x.imgs.map(({ refolosita, ...i }) => ({ ...i, product_id: creat.id })));
    await insert('pandashop_seen', [{
      pandashop_id: x.id, baseline: false, imported: true, product_id: creat.id,
      status: 'imported', last_checked_at: new Date().toISOString(),
    }], { onConflict: 'pandashop_id' });
    create++;
  }
  if (rezultate.legate.length) {
    await scrieSurse(rezultate.legate.map((l) => ({
      product_id: l.produs, source: 'pandashop', external_id: l.id, available: l.disponibil,
    })));
    for (const l of rezultate.legate) {
      await insert('pandashop_seen', [{
        pandashop_id: l.id, baseline: false, imported: false, product_id: l.produs, status: 'skipped',
        note: `exista deja la noi: #${l.produs}`, last_checked_at: new Date().toISOString(),
      }], { onConflict: 'pandashop_id' });
    }
  }
  for (const c of rezultate.carantina) {
    await insert('sync_quarantine', [{ supplier: 'pandashop', pandashop_id: c.id, reason: c.motive.join('; '), raw: c.rand }], { onConflict: 'supplier,pandashop_id,reason' });
    await insert('pandashop_seen', [{ pandashop_id: c.id, baseline: false, imported: false, status: 'quarantined', last_checked_at: new Date().toISOString() }], { onConflict: 'pandashop_id' });
  }
  /* ID-ul unei mărci scoase se scrie în `pandashop_seen` ca 'skipped': altfel
     rămâne „nou" la fiecare rulare și se reevaluează la nesfârșit. */
  for (const x of rezultate.excluse) {
    await insert('pandashop_seen', [{ pandashop_id: x.id, baseline: false, imported: false, status: 'skipped', note: `marcă scoasă din catalog: ${x.brand}`, last_checked_at: new Date().toISOString() }], { onConflict: 'pandashop_id' });
  }
  for (const f of rezultate.faraPret) {
    await insert('pandashop_seen', [{ pandashop_id: f.id, baseline: false, imported: false, status: 'no_price', last_checked_at: new Date().toISOString() }], { onConflict: 'pandashop_id' });
  }

  await insert('import_runs', [{
    source: 'pandashop_sync', actor, dry_run: false,
    started_at: new Date(t0).toISOString(), finished_at: new Date().toISOString(),
    rows_total: totalIncercate, rows_created: create, rows_skipped: rezultate.faraPret.length,
    errors: rezultate.erori,
    notes: `carantină: ${rezultate.carantina.length}${amanate.length ? `; amânate: ${amanate.length} din ${noi.length} detectate (lot de ${maxNoi})` : ''}`,
  }]);

  if (create > 0) await reimprospateazaContoarele(spune);

  spune(`\n  create: ${create} produse`);
  if (amanate.length) spune(`  rămân ${amanate.length} produse noi pentru rulările următoare (lot de ${maxNoi}/rulare)`);
  spune(`gata în ${Math.round((Date.now() - t0) / 1000)}s`);
  return { ...rezultate, jurnal, dryRun: false, create, durata: Date.now() - t0 };
}

/**
 * Rulare cu lacăt. Cronul o folosește pe asta: două rulări simultane nu trebuie
 * să existe niciodată, iar lacătul se eliberează și dacă rularea aruncă.
 */
export async function ruleazaCuLacat(opts = {}) {
  const cine = opts.actor ?? 'sync';
  if (!(await iaLacatul(cine))) {
    return { oprit: 'lacat_ocupat', jurnal: ['o altă rulare e în curs; se sare peste'], importate: [], carantina: [], faraPret: [], erori: [], excluse: [], detectate: 0, amanate: 0 };
  }
  try {
    return await ruleaza(opts);
  } finally {
    await elibereazaLacatul();
  }
}

async function main() {
  const iLimit = process.argv.indexOf('--limit');
  const iSim = process.argv.indexOf('--simuleaza');
  const r = await ruleazaCuLacat({
    apply: process.argv.includes('--apply'),
    full: process.argv.includes('--full'),
    limit: iLimit > 0 ? Number(process.argv[iLimit + 1]) : Infinity,
    simuleaza: iSim > 0 ? (Number(process.argv[iSim + 1]) || 10) : 0,
    actor: 'cli',
  });
  if (r.oprit === 'lacat_ocupat') console.log('o altă rulare e în curs; se sare peste');
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => { console.error('\nA EȘUAT:', e.message); process.exit(1); });
}
