---
'@electric-sql/pg-protocol': patch
'@electric-sql/pglite': patch
---

Count the UTF-8 length of a string with a lone trail surrogate the way `TextEncoder` writes it. The trail surrogate used to swallow the byte count of the character before it, so a query parameter such as `'é' + '😀'.slice(1)` was sent with a wrong length and Postgres lost its last characters or rejected it as invalid UTF-8.
