"use client";

import type { PGlite } from "@electric-sql/pglite";
import type { ReplProps } from "@electric-sql/pglite-repl";
import {
  ArrowClockwiseIcon,
  SlidersHorizontalIcon,
  TrashIcon,
} from "@phosphor-icons/react";
import { useTheme } from "next-themes";
import { useCallback, useEffect, useRef, useState } from "react";
import type { ComponentType } from "react";

import { Button } from "@/components/ui/button";
import { EXTENSION_LOADERS } from "@/lib/extension-loaders";
import { cn } from "@/lib/utils";

export interface PlaygroundExtension {
  description: string;
  importName: string;
  name: string;
}

/** The old playground's names, so returning visitors keep their database and choices. */
const STORAGE_KEY = "enabledExtensions";
const DB_NAME = "pglite-playground";
const IDB_NAME = `/pglite/${DB_NAME}`;
const DEFAULT_EXTENSIONS = ["pgvector"];

type Status = "loading" | "ready" | "failed";

const readEnabled = () => {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    const parsed: unknown = stored ? JSON.parse(stored) : null;
    return Array.isArray(parsed)
      ? parsed.filter((item) => typeof item === "string")
      : DEFAULT_EXTENSIONS;
  } catch {
    return DEFAULT_EXTENSIONS;
  }
};

/** Deletes the saved database; `false` when another tab still has it open. */
const deleteDatabase = () =>
  // oxlint-disable-next-line promise/avoid-new -- IndexedDB only has callbacks
  new Promise<boolean>((resolve, reject) => {
    const request = indexedDB.deleteDatabase(IDB_NAME);
    request.addEventListener("success", () => resolve(true));
    request.addEventListener("error", () =>
      reject(
        request.error ?? new Error("Couldn't delete the playground database")
      )
    );
    request.addEventListener("blocked", () => resolve(false));
  });

const wait = (ms: number) =>
  // oxlint-disable-next-line promise/avoid-new -- a timer has no promise form in the browser
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });

const RETRY_MS = 50;
const DELETE_TIMEOUT_MS = 5000;

/**
 * Deletes the saved database, waiting for other tabs to close it. Gives up
 * after a few seconds rather than wait on a tab that never lets go.
 */
const deleteWhenFree = async (deadline = Date.now() + DELETE_TIMEOUT_MS) => {
  if (await deleteDatabase().catch(() => true)) {
    return;
  }
  if (Date.now() > deadline) {
    throw new Error(
      "The playground database is open in another tab. Close it and try again."
    );
  }
  await wait(RETRY_MS);
  await deleteWhenFree(deadline);
};

/** How long one start may take before the playground gives up on it. */
const START_TIMEOUT_MS = 60_000;

class StartTimeoutError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StartTimeoutError";
  }
}

/**
 * Creates a database, or rejects once `START_TIMEOUT_MS` passes, so a start
 * that never settles shows an error instead of loading forever. A database
 * that turns up after that is closed.
 */
const createWithin = (create: () => Promise<PGlite>) => {
  const created = create();
  let timer: ReturnType<typeof setTimeout> | undefined;
  // oxlint-disable-next-line promise/avoid-new -- a timer has no promise form in the browser
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(
        new StartTimeoutError(
          `It didn't finish starting within ${START_TIMEOUT_MS / 1000} seconds.`
        )
      );
      created.then((db) => db.close()).catch(() => null);
    }, START_TIMEOUT_MS);
  });
  return Promise.race([created, timeout]).finally(() => clearTimeout(timer));
};

const describeError = (error: unknown) =>
  error instanceof Error && error.message ? error.message : String(error);

/**
 * Starts PGlite with the chosen extensions, saved to IndexedDB. If the saved
 * database can't open (say, an extension it used is now off), it starts over
 * with a fresh one, and falls back to memory when IndexedDB isn't there.
 */
const startPlayground = async (
  available: PlaygroundExtension[],
  enabled: string[]
) => {
  const [{ PGlite: Database }, { Repl }] = await Promise.all([
    import("@electric-sql/pglite"),
    import("@electric-sql/pglite-repl"),
  ]);
  const chosen = available.filter((extension) =>
    enabled.includes(extension.name)
  );
  const loaded = await Promise.all(
    chosen.map(async (extension) => {
      const load = EXTENSION_LOADERS[extension.importName];
      return load ? ([extension.importName, await load()] as const) : null;
    })
  );
  const extensions = Object.fromEntries(
    loaded.filter((entry) => entry !== null)
  );
  const options = {
    extensions,
    startParams: [
      ...Database.defaultStartParams,
      "-c",
      "application_name=PGlite REPL Playground",
    ],
  };
  const open = () =>
    createWithin(() =>
      Database.create({ ...options, dataDir: `idb://${DB_NAME}` })
    );
  let db: PGlite;
  try {
    db = await open();
  } catch (error) {
    // A start that hangs won't go better on a second try.
    if (error instanceof StartTimeoutError) {
      throw error;
    }
    console.error("Couldn't open the saved playground database:", error);
    try {
      // While a delete is blocked it holds up every later open, so only
      // reopen IndexedDB once the delete has gone through.
      if (!(await deleteDatabase())) {
        throw new Error("The saved playground database is still open.", {
          cause: error,
        });
      }
      db = await open();
    } catch (error_) {
      if (error_ instanceof StartTimeoutError) {
        throw error_;
      }
      console.error("Starting the playground in memory instead:", error_);
      db = await createWithin(() => Database.create(options));
    }
  }
  return { Repl, db };
};

const plural = (count: number) =>
  `${count} ${count === 1 ? "extension" : "extensions"}`;

/** The loading message, or what went wrong and how to get going again. */
const StartProblem = ({
  enabledCount,
  error,
  failed,
  onRetry,
  onStartWithout,
}: {
  enabledCount: number;
  error: string | null;
  failed: boolean;
  onRetry: () => void;
  onStartWithout: () => void;
}) => {
  if (!failed) {
    return (
      <div className="text-muted-foreground flex h-full items-center justify-center font-mono text-sm">
        Loading…
      </div>
    );
  }
  return (
    <div
      className="flex h-full flex-col items-center justify-center gap-4 p-6 text-center"
      role="alert"
    >
      <div className="flex max-w-lg flex-col gap-2">
        <p className="text-foreground text-sm font-medium">
          {enabledCount > 0
            ? `Couldn't start PGlite with ${plural(enabledCount)}.`
            : "Couldn't start PGlite."}
        </p>
        {error ? (
          <p className="text-muted-foreground font-mono text-xs break-words">
            {error}
          </p>
        ) : null}
        <p className="text-muted-foreground text-xs">
          Try again, turn some extensions off, or clear the playground database.
        </p>
      </div>
      <div className="flex flex-wrap justify-center gap-2">
        <Button onClick={onRetry} size="sm">
          <ArrowClockwiseIcon aria-hidden="true" />
          Try again
        </Button>
        {enabledCount > 0 ? (
          <Button onClick={onStartWithout} size="sm" variant="outline">
            Start without extensions
          </Button>
        ) : null}
      </div>
    </div>
  );
};

export const ReplPlayground = ({
  extensions,
}: {
  extensions: PlaygroundExtension[];
}) => {
  const [enabled, setEnabled] = useState<string[]>(DEFAULT_EXTENSIONS);
  const [loadedWith, setLoadedWith] = useState<string[]>([]);
  const [status, setStatus] = useState<Status>("loading");
  const [showOptions, setShowOptions] = useState(false);
  const [session, setSession] = useState<{
    db: PGlite;
    Repl: ComponentType<ReplProps>;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const current = useRef<PGlite | null>(null);
  /** Bumped by every start and on unmount, so only the latest start counts. */
  const generation = useRef(0);
  /**
   * Starts run one after another. Two at once would open the same IndexedDB
   * database twice, and React's Strict Mode mounts the page twice in dev.
   */
  const queue = useRef<Promise<void>>(Promise.resolve());
  const { resolvedTheme } = useTheme();

  const closeCurrent = useCallback(async () => {
    await current.current?.close().catch(() => null);
    current.current = null;
  }, []);

  /** Closes the running database, then runs `before` and starts PGlite. */
  const start = useCallback(
    (choice: string[], before?: () => Promise<void>) => {
      generation.current += 1;
      const id = generation.current;
      const isLatest = () => id === generation.current;
      setStatus("loading");
      setError(null);
      setSession(null);
      const run = async () => {
        if (!isLatest()) {
          return;
        }
        await closeCurrent();
        try {
          await before?.();
          const next = await startPlayground(extensions, choice);
          if (!isLatest()) {
            await next.db.close().catch(() => null);
            return;
          }
          current.current = next.db;
          setSession(next);
          setLoadedWith(choice);
          setStatus("ready");
        } catch (error_) {
          console.error("Couldn't start the REPL playground:", error_);
          if (isLatest()) {
            setError(describeError(error_));
            setStatus("failed");
          }
        }
      };
      queue.current = queue.current.then(run);
      return queue.current;
    },
    [closeCurrent, extensions]
  );

  // Read the saved choice, then start once.
  useEffect(() => {
    const choice = readEnabled();
    // localStorage only exists in the browser, so the saved choice arrives after hydration.
    // oxlint-disable-next-line react/set-state-in-effect
    setEnabled(choice);
    start(choice).catch(() => null);
    return () => {
      // Drops a start still in flight; it closes its database when it lands.
      generation.current += 1;
      queue.current = queue.current.then(closeCurrent);
    };
  }, [closeCurrent, start]);

  const choose = (next: string[]) => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    setEnabled(next);
  };

  const toggle = (name: string) => {
    choose(
      enabled.includes(name)
        ? enabled.filter((item) => item !== name)
        : [...enabled, name]
    );
  };

  const clear = () => start(enabled, () => deleteWhenFree());

  const startWithout = () => {
    choose([]);
    start([]).catch(() => null);
  };

  const needsRestart =
    status === "ready" &&
    (enabled.some((name) => !loadedWith.includes(name)) ||
      loadedWith.some((name) => !enabled.includes(name)));

  return (
    <div className="relative flex min-h-0 min-w-0 flex-1">
      <aside
        aria-label="REPL options"
        className={cn(
          "border-border bg-background absolute inset-y-0 left-0 z-20 flex w-80 max-w-[85vw] flex-col border-r transition-transform md:static md:translate-x-0",
          showOptions ? "translate-x-0" : "-translate-x-full"
        )}
      >
        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-5">
          <div>
            <h1 className="text-foreground text-lg font-medium">
              REPL playground
            </h1>
            <p className="text-muted-foreground mt-2 text-sm leading-relaxed">
              Try PGlite with a database saved in your browser&apos;s IndexedDB.
              The psql <code className="font-mono">\d</code> commands work, and
              autocomplete knows your schema.
            </p>
          </div>
          <fieldset className="flex min-w-0 flex-col gap-1">
            <legend className="eyebrow mb-2">Extensions</legend>
            {extensions.map((extension) => (
              <label
                className="hover:bg-accent flex cursor-pointer gap-3 px-2 py-1.5"
                key={extension.name}
                title={extension.description}
              >
                <input
                  checked={enabled.includes(extension.name)}
                  className="accent-primary mt-1 size-3.5 shrink-0"
                  onChange={() => toggle(extension.name)}
                  type="checkbox"
                />
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="text-foreground font-mono text-xs">
                    {extension.name}
                  </span>
                  <span className="text-muted-foreground truncate text-xs">
                    {extension.description}
                  </span>
                </span>
              </label>
            ))}
          </fieldset>
        </div>
        <div className="border-border border-t p-4">
          <Button
            className="w-full min-w-0"
            onClick={clear}
            title="Clear the playground database"
            variant="outline"
          >
            <TrashIcon aria-hidden="true" />
            {/* Short enough for the 320px sidebar in uppercase; still truncates if squeezed. */}
            <span className="min-w-0 truncate">Clear database</span>
          </Button>
        </div>
      </aside>
      {showOptions ? (
        <button
          aria-label="Close the options"
          className="bg-background/60 absolute inset-0 z-10 md:hidden"
          onClick={() => setShowOptions(false)}
          type="button"
        />
      ) : null}
      <section aria-label="REPL" className="flex min-w-0 flex-1 flex-col">
        <div className="border-border flex h-11 shrink-0 items-center justify-between gap-3 border-b px-4">
          <Button
            className="md:hidden"
            onClick={() => setShowOptions((open) => !open)}
            size="sm"
            variant="ghost"
          >
            <SlidersHorizontalIcon aria-hidden="true" />
            Options
          </Button>
          <p
            aria-live="polite"
            className="text-muted-foreground min-w-0 flex-1 truncate font-mono text-xs"
            title={status === "ready" ? loadedWith.join(", ") : undefined}
          >
            {status === "loading" && "Starting PGlite…"}
            {status === "failed" && "Couldn't start PGlite."}
            {status === "ready" &&
              (loadedWith.length > 0
                ? `Running with ${loadedWith.join(", ")}`
                : "Running with no extensions")}
          </p>
          {needsRestart ? (
            <Button onClick={() => start(enabled)} size="sm">
              <ArrowClockwiseIcon aria-hidden="true" />
              Restart to apply
            </Button>
          ) : (
            <span />
          )}
        </div>
        <div className="min-h-0 flex-1">
          {session ? (
            <session.Repl
              pg={session.db}
              theme={resolvedTheme === "light" ? "light" : "dark"}
            />
          ) : (
            <StartProblem
              enabledCount={enabled.length}
              error={error}
              failed={status === "failed"}
              onRetry={() => start(enabled)}
              onStartWithout={startWithout}
            />
          )}
        </div>
      </section>
    </div>
  );
};
