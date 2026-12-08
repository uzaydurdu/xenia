# When an island misbehaves

Most island bugs fall into six kinds. Each section below starts from what
you see, then says why it happens and how to fix it. With Xenia's
debugging on (by default in local development, see the ownership guide's
"Debugging"), Xenia reports four of them in the browser console, and
`Xenia.EventLog` a fifth in the server log.

| What you see | Kind | Reported by |
|---|---|---|
| The server never hears about a change the user made | [Missing emit](#the-server-never-hears-about-a-change) | nobody: only the adapter knows |
| An event never reaches `handle_event` | [Missing binding](#an-event-never-reaches-handle_event) | the browser console |
| The LiveView restarts after an event | [Unacknowledged event](#the-liveview-restarts-after-an-event) | the browser console |
| Nothing updates after an event | [Stale state](#nothing-updates-after-an-event) | the server log (`Xenia.EventLog`) |
| The island starts over on every update | [Identity change](#the-island-starts-over-on-every-update) | the browser console |
| A library keeps running after its island is gone | [Cleanup gap](#a-library-keeps-running-after-its-island-is-gone) | the browser console |

## The server never hears about a change

**What you see.** The user clears a select, removes the last tag or
unticks every row, and the server still holds the old value.

**Why.** The adapter emits on some changes and not on others. Libraries
often report "added" and "removed" through different callbacks, or report
clearing through a callback of its own, and an adapter that listens to
only one of them misses the rest.

**Fix.** Follow one rule: every change the user makes emits the
**complete new state**, including empty and `null`, never only the change.

```js
// Wrong: the server can't tell "removed the last one" from "nothing happened".
select.on("item_add", (value) => ctx.emit("added", { value }));

// Right: the whole value, every time, whatever changed it.
select.on("change", () => ctx.emit("change", { value: select.getValue() }));
```

With the complete state, the server never has to replay a sequence of
changes, a lost or reordered event can't leave it wrong for good, and an
empty value is just another value. Two traps of the same kind:

- **An unticked checkbox** sends nothing in an HTML form. Phoenix's
  `<.input type="checkbox">` renders a hidden `false` input for that; a
  hand-written checkbox needs one too.
- **An empty list.** A form field whose value is a list submits `[""]` when
  it's empty, so removing the last value still reaches the server; Ecto's
  cast turns it into `[]`. Xenia's form fields do this for you.

To check an adapter for it, mount it in a test with `"xenia/testing"` (the
wrapping guide's "Testing an adapter"), clear it, and look at what it
emitted.

## An event never reaches `handle_event`

**What you see.** The island works, but the LiveView never gets its event.

**Why.** The page didn't bind it. An island sends only the events its page
binds: `on_change="..."` on a declared tag, or `events={%{change: "..."}}`
on `<.xenia>`. Anything else is dropped, like a `phx-click` that isn't
there.

**What Xenia reports** (info, once per island and event):

```text
[Xenia] missing binding: island "sales-chart" (adapter "Chart") emitted "click", but the page binds no LiveView event to it.
```

**Fix.** Add the binding, or check its spelling: the report lists the
events the island does bind.

## The LiveView restarts after an event

**What you see.** After the island sends an event, the page flickers, the
form's unsaved input is gone, or the LiveView's assigns are back to what
`mount` gave them. The server log shows a `FunctionClauseError` in
`handle_event/3`.

**Why.** The LiveView has no `handle_event` clause for the event (often a
misspelled name), or the handler raised. The LiveView process crashed and
LiveView rejoined: the browser shows no error, the islands stay, and the
server starts over from `mount`.

**What Xenia reports** (a warning, once per island and event): Xenia sends
every event from a small element of its own and waits for LiveView's
acknowledgement. One that never comes is reported:

```text
[Xenia] unacknowledged event: island "editor" (adapter "Monaco") sent "save" (sent as "save_file"), but the server never acknowledged it (its LiveView disconnected or crashed before replying).
```

An event lost while the connection is down is reported too, as info: it's
usually the network, not a bug.

**Fix.** Add the `handle_event` clause, with the exact name the page binds.
An island that must resend its state after a reconnect consumes
`"connection"` and sends it again when it becomes `"connected"`.

## Nothing updates after an event

**What you see.** The event reaches `handle_event` (it's in the log), but
neither the page nor the island changes.

**Why.** The handler changed no assigns: it worked out a new value and
didn't assign it, or assigned the value the assign already had. LiveView
only re-renders what changed, so nothing is sent.

**What Xenia reports**, in the server log, once `Xenia.EventLog.attach()`
runs in your application's `start/2` (for development only):

```text
[Xenia] stale state: event "filter_changed" in MyAppWeb.ProductsLive was handled, but no assigns changed.
```

It's info, because an event that only replies (`ctx.call`) or only sends a
command (`Xenia.push_to/4`) changes nothing on purpose.

**Fix.** Assign the new value. If the island should change without an
assign changing (it should redraw, say), send it a command instead.

## The island starts over on every update

**What you see.** A chart animates from zero on every update, an editor
loses its cursor and undo history, a grid loses its selection.

**Why.** Its `id` changes between renders. LiveView treats a new id as a
new element: it removes the old island and mounts a new one, so the
library starts over. Ids built from a counter, a timestamp, a random value
or a list's index do that.

**What Xenia reports** (info, once for each place on the page):

```text
[Xenia] identity change: island "chart-8" (adapter "Chart") was mounted where island "chart-7" was destroyed, in one LiveView update, where an update was probably meant.
```

Paging through records or switching tabs changes an id on purpose, which
is why this is info.

**Fix.** Build the id from data that stays the same, and never from the
position in a list:

```heex
<%!-- Wrong: inserting a row gives every row after it a new id. --%>
<.chart :for={{row, index} <- Enum.with_index(@rows)} id={"chart-#{index}"} data={row.data} />

<%!-- Right: each island keeps its id, whatever moves around it. --%>
<.chart :for={row <- @rows} id={"chart-#{row.id}"} data={row.data} />
```

LiveView's `:key` on a comprehension (`:for={row <- @rows} :key={row.id}`)
helps it send less when a list changes, but which element is which still
comes from the id. Two islands with the same id are always a mistake:
Xenia warns, because `Xenia.push_to/4` would reach both.

## A library keeps running after its island is gone

**What you see.** Listeners pile up, a timer keeps firing, or a tooltip
stays on the page after its island was removed.

**Why.** One of two things:

- **Something outside LiveView removed the island**: app code, or a
  library (`element.remove()`, `innerHTML`, a modal moving it). LiveView
  only destroys what a patch removes, so it never called the hook's
  `destroyed()`.
- **The adapter's `destroy` misses something**: a listener on `document`
  or `window`, a `fetch`, a timer, or DOM the library added outside `el`.

**What Xenia does and reports.** For the first, Xenia notices after the
next LiveView update, destroys the island through its usual teardown, and
warns:

```text
[Xenia] cleanup gap: island "map" (adapter "Leaflet") was removed from the page by JavaScript outside LiveView.
```

**Fix.** To remove an island, stop rendering it on the server (`:if`), and
LiveView destroys it. For the second, give listeners and fetches
`ctx.signal`, which Xenia aborts when the island goes, and undo everything
else in `destroy`:

```js
mount(el, props, ctx) {
  document.addEventListener("keydown", onKey, { signal: ctx.signal });
  fetch(props.url, { signal: ctx.signal }).then(/* ... */);
  // ...
}
```
