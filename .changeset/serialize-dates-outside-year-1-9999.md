---
'@electric-sql/pglite': patch
---

Fix `Date` parameters before year 1 or after year 9999 being rejected by PostgreSQL. They were sent as `toISOString()` output (`-000043-03-15T…`, `0000-…`, `+010000-…`), which PostgreSQL refuses with `time zone displacement out of range` or `date/time field value out of range`. These years are now written the way PostgreSQL prints them: an unsigned year of at least four digits, with ` BC` for year 0 and earlier. Years 1 to 9999 are unchanged.
