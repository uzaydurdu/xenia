# Typed contracts (experimental)

One declaration of the fields that cross between Elixir and JavaScript,
used both ways. Open it at `/contracts`.

**Experimental:** `Xenia.Contract` is coming in 0.3.0 and isn't public API
yet. It needs Ecto (`{:ecto, "~> 3.12"}`), which this app depends on.

**Try it:**
- Press **+**. The form sends back the text `"3"`, and the island still
  shows "3 guests (a number)".
- Pick a room and press **Check**: the server answers.
- Press **Check without a day**: the server refuses the payload, and the
  island shows why.

## The files

| File | What it does |
|---|---|
| [`page.ex`](page.ex) | The contract, the two tags, the typed event, and both adapters (co-located). |

## How it works

The contract is declared once, in Elixir:

```elixir
@booking Xenia.Contract.new(
           [day: :date, guests: :integer, room: {:enum, [:single, :double]}],
           required: [:day]
         )
```

| Direction | What happens |
|---|---|
| **Props, Elixir to JavaScript** | `component ..., contract: @booking` dumps the props it declares: a `Date` becomes `"2026-11-07"`, `:single` becomes `"single"`. A form's `"3"` is cast first, so an integer prop arrives as the number 3. |
| **The contract, for the adapter** | The tag also renders the contract's description, which the adapter reads as `ctx.contract`. The room picker builds its `<select>` from `ctx.contract.room.values`, so the rooms aren't listed twice. |
| **Events and calls, JavaScript to Elixir** | `typed_event "check_room", @booking, :check_room` casts the payload before `check_room/2` sees it: a `Date` and an atom. A payload the contract refuses never reaches it: the server logs why, and replies with the reasons, so the adapter's `ctx.call` rejects with them in `error.refused`. |

The browser test ([`assets/e2e/contracts.test.mjs`](../../../../assets/e2e/contracts.test.mjs))
checks all three: the number after a form round trip, the rooms from the
contract, and an answered and a refused call. The server-side test is in
[`test/xenia_examples_web/islands_test.exs`](../../../../test/xenia_examples_web/islands_test.exs).
