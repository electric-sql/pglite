---
'@electric-sql/pglite': patch
---

Stop copying the instance's parsers for every query with its own `parsers`, so a `Proxy` can supply them
