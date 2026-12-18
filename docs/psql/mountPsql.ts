import { acceptCompletion, autocompletion } from '@codemirror/autocomplete'
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands'
import { PostgreSQL, sql } from '@codemirror/lang-sql'
import { Compartment, EditorState } from '@codemirror/state'
import { EditorView, keymap, lineNumbers } from '@codemirror/view'
import { githubDarkInit } from '@uiw/codemirror-theme-github'
import {
  Psql,
  parseConnectionString,
  type PsqlResult,
} from '@electric-sql/psql-websockets'

// Where Neon has its WebSocket endpoint
const defaultWebSocketUrl = (connectionString: string) =>
  `wss://${parseConnectionString(connectionString).host}/v2`

/** Runs the page in `root`. Returns a function that cleans up. */
export function mountPsql(root: HTMLElement): () => void {
  const find = <T extends HTMLElement>(selector: string) =>
    root.querySelector(selector) as T

  const form = find<HTMLFormElement>('.connect')
  const connectionInput = find<HTMLInputElement>('#connection-string')
  const webSocketUrlInput = find<HTMLInputElement>('#websocket-url')
  const connectButton = form.querySelector('button')!
  const outputEl = find('.repl-output')
  const promptEl = find('.repl-prompt')

  let psql: Psql | undefined
  let unmounted = false
  let prompt = ''

  // ---- output ----

  function span(className: string, text: string) {
    const el = document.createElement('span')
    el.className = className
    el.textContent = text
    return el
  }

  function addEntry(query?: string) {
    const entry = document.createElement('div')
    entry.className = 'repl-entry'
    if (query !== undefined) {
      const pre = document.createElement('pre')
      pre.className = 'query'
      pre.append(span('prompt', prompt), query)
      entry.append(pre)
    }
    outputEl.append(entry)
    scrollToEnd()
    return entry
  }

  function addText(entry: HTMLElement, stream: string, text: string) {
    const pre = document.createElement('pre')
    pre.className = stream
    pre.textContent = text.replace(/\n+$/, '')
    entry.append(pre)
    scrollToEnd()
  }

  function scrollToEnd() {
    outputEl.scrollTop = outputEl.scrollHeight
  }

  function showResult(entry: HTMLElement, result: PsqlResult) {
    for (const { stream, text } of result.output) {
      addText(entry, stream, text)
    }
    if (result.exitCode !== undefined) {
      addText(entry, 'prompt', `psql exited with code ${result.exitCode}`)
      disconnected()
    } else {
      setPrompt(result.prompt)
    }
  }

  function setPrompt(value: string) {
    prompt = value
    promptEl.textContent = value
  }

  // ---- input ----

  const commandHistory: string[] = []
  let historyPos = -1
  let draft = ''

  function setInput(view: EditorView, text: string) {
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: text },
      selection: { anchor: text.length },
    })
  }

  function moveInHistory(view: EditorView, step: 1 | -1) {
    const pos = historyPos + step
    if (pos < -1 || pos >= commandHistory.length) return true
    if (historyPos === -1) draft = view.state.doc.toString()
    historyPos = pos
    setInput(view, pos === -1 ? draft : commandHistory.at(-1 - pos)!)
    return true
  }

  const cursorLine = ({ state }: EditorView) =>
    state.doc.lineAt(state.selection.main.head).number

  function submit(view: EditorView) {
    const query = view.state.doc.toString()
    if (!psql || query.trim() === '') return true
    commandHistory.push(query)
    historyPos = -1
    draft = ''
    setInput(view, '')
    void execute(psql, query)
    return true
  }

  async function execute(session: Psql, query: string) {
    const entry = addEntry(query)
    setEditable(false)
    promptEl.textContent = 'Running…'
    try {
      const result = await session.run(query)
      setEditable(true)
      showResult(entry, result)
    } catch (e) {
      addText(entry, 'stderr', (e as Error).message)
      disconnected()
    }
    if (psql) editor.focus()
  }

  const editable = new Compartment()

  function setEditable(value: boolean) {
    editor.dispatch({
      effects: editable.reconfigure(EditorView.editable.of(value)),
    })
  }

  const editor = new EditorView({
    parent: find('.repl-input'),
    state: EditorState.create({
      extensions: [
        keymap.of([
          { key: 'Enter', run: submit },
          { key: 'Tab', run: acceptCompletion },
          {
            key: 'ArrowUp',
            run: (view) => cursorLine(view) === 1 && moveInHistory(view, 1),
          },
          {
            key: 'ArrowDown',
            run: (view) =>
              cursorLine(view) === view.state.doc.lines &&
              moveInHistory(view, -1),
          },
          // Shift-Enter inserts a new line
          ...defaultKeymap.filter(({ key }) => key !== 'Enter'),
          {
            key: 'Shift-Enter',
            run: (view) => {
              view.dispatch(view.state.replaceSelection('\n'))
              return true
            },
          },
          ...historyKeymap,
        ]),
        history(),
        lineNumbers(),
        autocompletion({ defaultKeymap: false }),
        sql({ dialect: PostgreSQL }),
        githubDarkInit({
          settings: {
            background: '#161618',
            gutterBackground: '#161618',
            lineHighlight: 'transparent',
            caret: '#f6f95c',
          },
        }),
        editable.of(EditorView.editable.of(false)),
      ],
    }),
  })

  // ---- demo query, typed out until the user takes over ----

  const DEMO_QUERY = 'SELECT * FROM now();'
  const sleep = (ms: number) =>
    new Promise((resolve) => setTimeout(resolve, ms))

  async function typeDemoQuery(session: Psql) {
    let stopped = false
    const stop = () => {
      stopped = true
      setInput(editor, '')
    }
    editor.contentDOM.addEventListener('focus', stop, { once: true })
    await sleep(500)
    for (let i = 1; i <= DEMO_QUERY.length; i++) {
      if (stopped || psql !== session) return
      setInput(editor, DEMO_QUERY.slice(0, i))
      await sleep(50)
    }
    if (stopped || psql !== session) return
    editor.contentDOM.removeEventListener('focus', stop)
    submit(editor)
  }

  // ---- connection ----

  function disconnected() {
    psql = undefined
    setPrompt('')
    setEditable(false)
    form.hidden = false
  }

  form.addEventListener('submit', async (event) => {
    event.preventDefault()
    connectButton.disabled = true
    promptEl.textContent = 'Connecting…'
    const entry = addEntry()
    const connectionString = connectionInput.value
    const webSocketUrl = webSocketUrlInput.value.trim()
    try {
      const { psql: session, greeting } = await Psql.connect({
        connectionString,
        webSocketUrl: webSocketUrl || defaultWebSocketUrl(connectionString),
      })
      if (unmounted) {
        session.close()
        return
      }
      psql = session
      connectionInput.value = ''
      form.hidden = true
      setEditable(true)
      showResult(entry, greeting)
      void typeDemoQuery(session)
    } catch (e) {
      const { message } = e as Error
      addText(entry, 'stderr', message)
      // Without an answer from Postgres, the default URL is likely wrong
      if (
        !webSocketUrl &&
        /connection to server/.test(message) &&
        !/(FATAL|ERROR):/.test(message)
      ) {
        addText(
          entry,
          'prompt',
          'If this is not a Neon database, fill in the WebSocket URL of a proxy for it.',
        )
      }
      disconnected()
    } finally {
      connectButton.disabled = false
    }
  })

  return () => {
    unmounted = true
    psql?.close()
    psql = undefined
    editor.destroy()
  }
}
