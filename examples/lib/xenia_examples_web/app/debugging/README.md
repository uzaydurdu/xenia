# Debugging

What Xenia reports when an island misbehaves. Open it at `/debugging`.

**Try it:** press each section's button. The reports appear in the
browser console, and the page copies them into its list at the bottom.

1. **An event the page didn't bind.** The island emits `ping`, and its tag
   has no `on_ping`: Xenia drops it, and reports a *missing binding*.
2. **An id that changes on every update.** `id={"counted-#{@renders}"}`:
   each update replaces the island, so its library starts over. Xenia
   reports an *identity change*.
3. **An event the LiveView can't handle.** `on_save="save_file"`, and the
   LiveView has no `handle_event("save_file", ...)`. It crashes and
   rejoins, which the page doesn't show; Xenia reports an *unacknowledged
   event*.
4. **An island removed by other JavaScript.** `element.remove()` from a
   button: LiveView never hears of it. After the next update, Xenia
   destroys the island and reports a *cleanup gap*. LiveView puts it back,
   as a new island, the next time it re-renders it (its label counts the
   updates, so here that's at once).
5. **An event that changes nothing.** The handler assigns what the assign
   already holds. The browser can't see that: `Xenia.EventLog` reports
   *stale state* in the server log (and Phoenix's dev server streams it
   into the browser console, marked 📡).

## The files

| File | What it does |
|---|---|
| [`page.ex`](page.ex) | The page, its five mistakes, the island (co-located), and the list that copies the console. |
| [`application.ex`](../../../xenia_examples/application.ex) | `Xenia.EventLog.attach()`, in development only. |

## How it works

| What | How |
|---|---|
| **When the reports are on** | By default, Xenia follows LiveView's own debugging, which LiveView turns on for pages served from `localhost`. So they're on in local development and off in production. `setDebug(true)`, `setDebug(false)` or `setDebug("trace")` from `"xenia"` decides instead, for the browser tab. |
| **Info or warning** | Leaving an event unbound and changing an id can be intended (paging through records, tabs), so they're info. An unacknowledged event and a cleanup gap are warnings. |
| **Once** | Each report is printed once per island and event (or place on the page), so a busy island doesn't flood the console. |
| **On the server** | `Xenia.EventLog.attach()` in `application.ex` listens to LiveView's telemetry, and logs an event that changed no assigns, once per LiveView and event. Never its parameters. |

The [troubleshooting guide](../../../../../guides/troubleshooting.md) goes
through each report: what you see, why, and the fix.

The browser test ([`assets/e2e/debugging.test.mjs`](../../../../assets/e2e/debugging.test.mjs))
presses every button and checks each report arrives.
