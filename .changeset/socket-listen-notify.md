---
'@electric-sql/pglite-socket': patch
---

Send notifications to every connected client, so a client that ran `LISTEN` receives a `NOTIFY` from another client. Clients that never ran `LISTEN` receive them too, because all clients share one session.
