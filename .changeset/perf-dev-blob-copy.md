---
'@electric-sql/pglite': patch
---

Cache the `Uint8Array` view in `#queryReadBuffer` and use `TypedArray.prototype.set()` with `subarray()` in `/dev/blob` `read` and `byteLength` in `llseek`, avoiding per-chunk `Uint8Array` allocations and byte-by-byte JS copy loops during `COPY ... FROM '/dev/blob'`.
