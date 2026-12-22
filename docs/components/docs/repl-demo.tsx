"use client";

import type { PGlite } from "@electric-sql/pglite";
import type { ReplProps } from "@electric-sql/pglite-repl";
import { useTheme } from "next-themes";
import { useEffect, useState } from "react";
import type { ComponentType } from "react";

import { cn } from "@/lib/utils";

interface Loaded {
  db: PGlite;
  Repl: ComponentType<ReplProps>;
}

/** Loads PGlite and the REPL, and starts a database, with pgvector if asked. */
const loadRepl = async (withVector: boolean): Promise<Loaded> => {
  const [{ PGlite: Database }, { Repl }, vectorModule] = await Promise.all([
    import("@electric-sql/pglite"),
    import("@electric-sql/pglite-repl"),
    withVector ? import("@electric-sql/pglite-pgvector") : null,
  ]);
  const db = await Database.create({
    extensions: vectorModule ? { vector: vectorModule.vector } : {},
  });
  if (vectorModule) {
    await db.exec("create extension if not exists vector;");
  }
  return { Repl, db };
};

/**
 * PGlite's REPL component with a database in the page, loaded only in the
 * browser. `extensions` adds pgvector, for pages that demo it.
 */
export const ReplDemo = ({
  className,
  withVector = true,
}: {
  className?: string;
  withVector?: boolean;
}) => {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [failed, setFailed] = useState(false);
  const { resolvedTheme } = useTheme();

  useEffect(() => {
    let cancelled = false;
    let db: PGlite | undefined;
    const load = async () => {
      const result = await loadRepl(withVector);
      ({ db } = result);
      if (cancelled) {
        await db.close();
        return;
      }
      setLoaded(result);
    };
    load().catch(() => {
      if (!cancelled) {
        setFailed(true);
      }
    });
    return () => {
      cancelled = true;
      db?.close().catch(() => null);
    };
  }, [withVector]);

  return (
    <div
      className={cn(
        "not-prose border-border bg-card h-88 overflow-hidden border",
        className
      )}
    >
      {loaded ? (
        <loaded.Repl
          pg={loaded.db}
          theme={resolvedTheme === "light" ? "light" : "dark"}
        />
      ) : (
        <p className="text-muted-foreground flex h-full items-center justify-center font-mono text-sm">
          {failed
            ? "Couldn't start PGlite in this browser."
            : "Starting PGlite…"}
        </p>
      )}
    </div>
  );
};
