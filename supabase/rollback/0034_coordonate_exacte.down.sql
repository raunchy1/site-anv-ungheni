/* Rollback 0034: revine la coordonatele implicite din 0002. */
update settings
set lat = 47.221074,
    lng = 27.790778,
    updated_at = now()
where id = true;
