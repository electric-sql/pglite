---
'@electric-sql/pglite-socket': patch
---

Fix `stop()` never resolving when it is called just after a client connects. The server closed such a connection with `end()`, but never read what the client had sent, so the socket stayed open. It now destroys the socket.
