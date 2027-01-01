---
'@electric-sql/pglite': patch
---

Fix `timestamp` / `timestamptz` values with a year before 100 being parsed as 19xx/20xx. PostgreSQL emits such years as e.g. `0050-06-15 12:30:00+00`, which is not strict ISO 8601, so `new Date()` fell back to its legacy parser and mapped the year into the 1900s or 2000s (or returned `Invalid Date`). For example `0050` became `1950` and `0001` became `2015`. The text is now normalized to ISO 8601 before parsing when the year has four digits; years 100 and above are unaffected. For `timestamptz` the fix applies in UTC, the default, and in any time zone whose offset for these years is in whole minutes. Zones that print these years with a local mean time offset in seconds, such as `+05:53:28` for `Asia/Kolkata`, still give `Invalid Date`, and so do BC dates.
