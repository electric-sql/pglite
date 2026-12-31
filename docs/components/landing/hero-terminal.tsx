"use client";

import type { PGlite } from "@electric-sql/pglite";
import { useCallback, useEffect, useRef, useState } from "react";
import type { FormEvent, KeyboardEvent } from "react";

import { TerminalWindow } from "@/components/landing/terminal-window";
import {
  HERO_PROMPT,
  HERO_STATEMENTS,
  HERO_TRANSCRIPT,
} from "@/lib/hero-session";
import type { TranscriptEntry } from "@/lib/hero-session";
import { formatResult, splitStatements } from "@/lib/psql-format";
import { cn } from "@/lib/utils";

type Status = "idle" | "starting" | "ready" | "failed";

/** Keeps the window from growing without end in a long session. */
const MAX_ENTRIES = 40;
const IDLE_TIMEOUT_MS = 2500;

const STATUS_LABEL: Record<Status, string> = {
  failed: "Couldn't start",
  idle: "Waiting",
  ready: "Live",
  starting: "Starting",
};

const errorMessage = (error: unknown) =>
  `ERROR:  ${error instanceof Error ? error.message : String(error)}`;

/** Starts PGlite in this tab and runs the opening statements for real. */
const startDatabase = async () => {
  const { PGlite: Database } = await import("@electric-sql/pglite");
  const db = await Database.create();
  for (const sql of HERO_STATEMENTS) {
    // The transcript already shows what these print.
    // oxlint-disable-next-line no-await-in-loop -- statements run in order
    await db.query(sql);
  }
  return db;
};

/**
 * The hero's psql session. The server renders the opening transcript; once
 * the browser is idle, or the visitor reaches for the prompt, PGlite starts
 * in the tab, replays it, and the prompt runs whatever they type.
 */
export const HeroTerminal = () => {
  const [entries, setEntries] = useState<TranscriptEntry[]>(HERO_TRANSCRIPT);
  const [status, setStatus] = useState<Status>("idle");
  const [input, setInput] = useState("");
  const db = useRef<Promise<PGlite> | null>(null);
  const history = useRef<string[]>([]);
  const historyIndex = useRef(-1);
  const scroller = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const ensureDatabase = useCallback(() => {
    if (!db.current) {
      setStatus("starting");
      db.current = startDatabase();
      db.current
        .then(() => setStatus("ready"))
        .catch(() => setStatus("failed"));
    }
    return db.current;
  }, []);

  // Start once the page has settled, so PGlite never competes with the first paint.
  useEffect(() => {
    const start = () => {
      ensureDatabase().catch(() => null);
    };
    if ("requestIdleCallback" in window) {
      const handle = window.requestIdleCallback(start, {
        timeout: IDLE_TIMEOUT_MS,
      });
      return () => window.cancelIdleCallback(handle);
    }
    const timeout = setTimeout(start, IDLE_TIMEOUT_MS);
    return () => clearTimeout(timeout);
  }, [ensureDatabase]);

  // Close the database when the hero goes away.
  useEffect(
    () => () => {
      db.current?.then((database) => database.close()).catch(() => null);
    },
    []
  );

  // Follow the output as it grows.
  useEffect(() => {
    const element = scroller.current;
    if (element && entries.length > HERO_TRANSCRIPT.length) {
      element.scrollTop = element.scrollHeight;
    }
  }, [entries]);

  const run = async (script: string) => {
    const statements = splitStatements(script);
    if (statements.length === 0) {
      return;
    }
    let database: PGlite;
    try {
      database = await ensureDatabase();
    } catch (error) {
      const output = errorMessage(error);
      setEntries((previous) => [...previous, { output, sql: script }]);
      return;
    }
    const results: TranscriptEntry[] = [];
    for (const sql of statements) {
      try {
        // oxlint-disable-next-line no-await-in-loop -- statements run in order
        const result = await database.query(sql);
        results.push({ output: formatResult(sql, result), sql });
      } catch (error) {
        results.push({ output: errorMessage(error), sql });
        break;
      }
    }
    setEntries((previous) => [...previous, ...results].slice(-MAX_ENTRIES));
  };

  const onSubmit = async (event: FormEvent) => {
    event.preventDefault();
    const script = input.trim();
    if (!script) {
      return;
    }
    history.current = [...history.current, script];
    historyIndex.current = -1;
    setInput("");
    if (script === "\\clear" || script.toLowerCase() === "clear") {
      setEntries([]);
      return;
    }
    await run(script);
  };

  // Up and Down walk through what was typed before, like psql.
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    const past = history.current;
    if (event.key === "ArrowUp" && past.length > 0) {
      event.preventDefault();
      historyIndex.current =
        historyIndex.current === -1
          ? past.length - 1
          : Math.max(0, historyIndex.current - 1);
      setInput(past[historyIndex.current] ?? "");
    } else if (event.key === "ArrowDown" && historyIndex.current !== -1) {
      event.preventDefault();
      historyIndex.current += 1;
      if (historyIndex.current >= past.length) {
        historyIndex.current = -1;
        setInput("");
      } else {
        setInput(past[historyIndex.current] ?? "");
      }
    }
  };

  return (
    <TerminalWindow
      status={
        <span className="text-muted-foreground flex items-center gap-1.5 font-mono text-xs">
          <span
            aria-hidden="true"
            className={cn(
              "size-1.5",
              status === "ready" && "bg-brand-ink",
              status === "starting" && "bg-muted-foreground animate-pulse",
              status === "idle" && "bg-faint",
              status === "failed" && "bg-destructive"
            )}
          />
          <span aria-live="polite">{STATUS_LABEL[status]}</span>
        </span>
      }
      title="psql · PGlite in this tab"
    >
      {/* Clicking anywhere in the session puts the cursor in the prompt. */}
      {/* oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions -- the input inside takes the keyboard */}
      <div
        className="text-nav h-96 overflow-y-auto p-5 font-mono leading-relaxed"
        onClick={() => inputRef.current?.focus()}
        ref={scroller}
      >
        <div aria-live="polite" className="break-words whitespace-pre-wrap">
          {entries.map((entry, index) => (
            // Entries only grow at the end, so positions are stable keys.
            // oxlint-disable-next-line react/no-array-index-key
            <div className="mb-4" key={index}>
              <span className="text-brand-ink">{HERO_PROMPT}</span> {entry.sql}
              {"\n"}
              <span
                className={cn(
                  entry.output.startsWith("ERROR:")
                    ? "text-destructive"
                    : "text-muted-foreground"
                )}
              >
                {entry.output}
              </span>
            </div>
          ))}
        </div>
        <form className="flex items-baseline gap-2" onSubmit={onSubmit}>
          <label className="text-brand-ink shrink-0" htmlFor="hero-sql">
            {HERO_PROMPT}
            <span className="sr-only"> Type SQL and press Enter</span>
          </label>
          <input
            autoCapitalize="off"
            autoComplete="off"
            autoCorrect="off"
            className="text-foreground placeholder:text-faint min-w-0 flex-1 bg-transparent outline-none"
            id="hero-sql"
            onChange={(event) => setInput(event.target.value)}
            onFocus={() => {
              ensureDatabase().catch(() => null);
            }}
            onKeyDown={onKeyDown}
            placeholder="select * from todo where not done;"
            ref={inputRef}
            spellCheck={false}
            value={input}
          />
        </form>
      </div>
    </TerminalWindow>
  );
};
