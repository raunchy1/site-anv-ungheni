/*
 * COORDONATELE EXACTE ALE ATELIERULUI.
 *
 * Pinul de pe hartă stătea la 47.221074, 27.790778 — valoarea implicită din
 * 0002, pusă din ochi. Pinul profilului Google al atelierului („Service roti
 * complect .Anvelopen", plus code 6QCR+GM) e la 47.221323, 27.791717:
 * ~70 m mai la est, pe clădirea corectă de pe Strada Decebal 62/1.
 *
 * Verificat la 2026-12-08: geocodarea adresei „Strada Decebal 62, Ungheni"
 * dă 47.22144, 27.79166, iar coordonatele profilului se întorc la
 * Strada Decebal 60–62. Aceleași coordonate alimentează harta, butonul
 * „Cum ajungi" și datele structurate — un singur loc, ca programul.
 *
 * Idempotentă: rulată de două ori, scrie aceleași valori.
 */
update settings
set lat = 47.221323,
    lng = 27.791717,
    updated_at = now()
where id = true;
