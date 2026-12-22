import { pglite } from "@/lib/pglite";

/** PGlite's gzipped size, measured from the installed package: "5.4MB". */
export const GzippedSize = () => <>{pglite.gzippedMb}MB</>;
