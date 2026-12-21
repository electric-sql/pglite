<script setup>
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { mountPsql } from './mountPsql.ts'

const root = ref(null)
let unmount

onMounted(() => {
  unmount = mountPsql(root.value)
})

onBeforeUnmount(() => unmount?.())
</script>

<template>
  <div ref="root" class="psql-page">
    <h1>psql over WebSockets</h1>
    <form class="connect">
      <label for="connection-string">Connection string</label>
      <div class="row">
        <input
          id="connection-string"
          type="password"
          placeholder="postgresql://user:password@host/database"
          autocomplete="off"
          spellcheck="false"
          required
        />
      </div>
      <label for="websocket-url">WebSocket URL (optional)</label>
      <div class="row">
        <input
          id="websocket-url"
          type="text"
          placeholder="wss://<host>/v2"
          autocomplete="off"
          spellcheck="false"
        />
        <button type="submit">Connect</button>
      </div>
      <p class="hint">
        Without a WebSocket URL, the host of the connection string is used,
        which works for Neon. Other servers need a WebSocket proxy. The
        credentials stay in this page's memory and are only used to log in
        through the WebSocket.
      </p>
    </form>
    <div class="repl">
      <div class="repl-output" role="log"></div>
      <div class="repl-prompt"></div>
      <div class="repl-input"></div>
    </div>
  </div>
</template>

<style scoped>
.psql-page {
  --fg: #c9d1d9;
  --bg: #161618;
  --muted: #8b949e;
  --border: 1px solid rgba(201, 209, 217, 0.15);
  --brand: var(--vp-c-brand-1);
  --mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;

  color: var(--fg);
  display: flex;
  flex-direction: column;
  gap: 16px;
  height: calc(100dvh - var(--vp-nav-height));
  max-width: 1000px;
  margin: 0 auto;
  padding: 16px;
}

h1 {
  margin: 0;
  font-weight: bold;
  font-size: 1.25rem;
}

form[hidden] {
  display: none;
}

label {
  display: block;
  margin-bottom: 6px;
}

.row + label {
  margin-top: 12px;
}

.row {
  display: flex;
  gap: 8px;
}

input,
button {
  padding: 8px 12px;
  font: inherit;
  color: var(--fg);
  background: var(--bg);
  border: var(--border);
  border-radius: 8px;
}

input {
  flex: 1;
  min-width: 0;
}

button {
  color: #161618;
  background: var(--brand);
  cursor: pointer;
}

button:disabled {
  opacity: 0.5;
  cursor: default;
}

.hint {
  margin: 6px 0 0;
  font-size: 0.85rem;
  color: var(--muted);
}

.repl {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-height: 0;
  overflow: hidden;
  font-family: var(--mono);
  font-size: 14.5px;
  line-height: 1.4;
  background: var(--bg);
  border-radius: 12px;
}

.repl-output {
  flex: 1;
  padding: 0.5em;
  overflow-y: auto;
}

:deep(.repl-entry + .repl-entry) {
  padding-top: 0.5em;
  margin-top: 0.5em;
  border-top: var(--border);
}

:deep(.repl-output pre) {
  margin: 0;
  overflow-x: auto;
  font: inherit;
}

:deep(.repl-entry .query) {
  white-space: pre-wrap;
}

:deep(.repl-entry .prompt),
.repl-prompt {
  color: var(--muted);
}

:deep(.repl-entry .stderr) {
  color: #ff7b72;
  white-space: pre-wrap;
}

.repl-prompt {
  min-height: 1.9em;
  padding: 0.25em 0.5em;
  border-top: var(--border);
}

.repl-input {
  min-height: 60px;
  max-height: 50%;
  overflow: auto;
}

:deep(.repl-input .cm-editor.cm-focused) {
  outline: none;
}

:deep(.repl-input .cm-scroller) {
  font-family: var(--mono);
  line-height: 1.4;
}

:deep(.repl-input .cm-cursor) {
  border-left-width: 0.5em;
}
</style>
