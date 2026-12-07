---
'@electric-sql/pglite': patch
---

Preload extensions one at a time, and the side modules (`.so`) of each extension one at a time. Loading them concurrently could leave a module half-registered in Emscripten's GOT, and `CREATE EXTENSION postgis` then failed with `RuntimeError: indirect call to null` (at random in Firefox, every time in Ladybird).
