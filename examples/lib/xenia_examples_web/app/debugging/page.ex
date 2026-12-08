defmodule XeniaExamplesWeb.App.DebuggingPage do
  @moduledoc """
  `/debugging`: what Xenia reports when an island misbehaves. Each section
  makes one mistake on purpose, and the page copies Xenia's console
  messages into its own list, so they show without the browser's console.

  The reports are on by default in local development (LiveView turns its
  own debugging on for `localhost`, and Xenia follows it). The server-side
  one comes from `Xenia.EventLog`, attached in this app's `application.ex`.
  """
  use XeniaExamplesWeb, :live_view
  use Xenia.Page
  use Xenia.Components

  component :probe, adapter: ".Probe" do
    prop :label, :string, default: ""
    event :ping
    event :save
  end

  @impl true
  def mount(_params, _session, socket) do
    # Xenia.EventLog reports each LiveView event once per server run, so
    # section 5's event gets a new name on every visit, and every visit
    # shows its report.
    nothing = "change_nothing_#{System.unique_integer([:positive])}"
    {:ok, assign(socket, page_title: "Debugging", renders: 0, label: "Ready", nothing: nothing)}
  end

  @impl true
  def handle_event("rerender", _params, socket),
    do: {:noreply, update(socket, :renders, &(&1 + 1))}

  # On purpose: assigns what the assign already holds, so nothing changes,
  # and Xenia.EventLog reports it in the server log.
  def handle_event("change_nothing_" <> _visit, _params, socket),
    do: {:noreply, assign(socket, :label, socket.assigns.label)}

  # On purpose, there is no clause for "save_file": the third island's
  # "save" crashes this LiveView, which then rejoins.

  @impl true
  def render(assigns) do
    ~H"""
    <h1 class="text-2xl font-semibold">Debugging</h1>
    <p>
      Each section below makes one mistake on purpose. Xenia reports it in the browser console, and this page copies those reports into the list at the bottom, so you can see them here.
    </p>
    <p class="text-sm opacity-70">
      The reports are on in local development. Turn them on anywhere with <code>setDebug(true)</code>
      from <code>"xenia"</code>, or <code>sessionStorage.setItem("xenia:debug", "true")</code>
      in the console.
    </p>

    <section class="space-y-2">
      <h2 class="text-lg font-semibold">1. An event the page didn't bind</h2>
      <p>
        The island emits <code>ping</code>, and the tag has no <code>on_ping</code>. Xenia drops it, and says so.
      </p>
      <div><.probe id="unbound" label="Emits ping" /></div>
    </section>

    <section class="space-y-2">
      <h2 class="text-lg font-semibold">2. An id that changes on every update</h2>
      <p>
        This island's id has a counter in it, so every update replaces it: its library starts over.
      </p>
      <div><.probe id={"counted-#{@renders}"} label={"Mounted for update #{@renders}"} /></div>
      <button id="rerender" phx-click="rerender" class="btn btn-sm">Update the page</button>
    </section>

    <section class="space-y-2">
      <h2 class="text-lg font-semibold">3. An event the LiveView can't handle</h2>
      <p>
        The island's <code>save</code>
        is bound to <code>save_file</code>, and this LiveView has no clause for it. It crashes and rejoins, which the page doesn't show; Xenia notices the event was never acknowledged.
      </p>
      <div><.probe id="unhandled" label="Emits save" on_save="save_file" /></div>
    </section>

    <section class="space-y-2">
      <h2 class="text-lg font-semibold">4. An island removed by other JavaScript</h2>
      <p>
        The button removes the island with <code>element.remove()</code>. LiveView never hears of it; Xenia destroys the island after the next update. LiveView puts it back, as a new island, when it re-renders it: here its label counts the updates.
      </p>
      <div><.probe id="removable" label={"Remove me (update #{@renders})"} /></div>
      <button id="remove" phx-hook=".RemoveIsland" class="btn btn-sm">
        Remove it with JavaScript
      </button>
    </section>

    <section class="space-y-2">
      <h2 class="text-lg font-semibold">5. An event that changes nothing</h2>
      <p>
        The handler assigns the value the assign already holds, so nothing re-renders. The browser can't see that;
        <code>Xenia.EventLog</code>
        reports it in the server log.
      </p>
      <button id="change-nothing" phx-click={@nothing} class="btn btn-sm">
        Send an event that changes nothing
      </button>
    </section>

    <h2 class="text-lg font-semibold">Xenia's reports</h2>
    <ol
      id="reports"
      phx-update="ignore"
      phx-hook=".Reports"
      class="list-decimal space-y-1 pl-6 font-mono text-sm"
    >
    </ol>

    <h2 class="text-lg font-semibold">How it's made</h2>
    <.snippet title="Turning the reports on, in app.js or the console" code={switch_snippet()} />
    <.snippet title="The server-side report, in application.ex" code={event_log_snippet()} />
    <.snippet title="The fix for section 2: an id from data" code={id_snippet()} />

    <script :type={Phoenix.LiveView.ColocatedHook} name=".Probe">
      import { adapterHook } from "xenia"

      // A small island with a button that emits its event.
      export default adapterHook({
        mount(el, props, ctx) {
          const button = el.appendChild(document.createElement("button"))
          button.type = "button"
          button.className = "btn btn-sm btn-outline"
          button.textContent = props.label
          button.onclick = () => {
            if (ctx.id === "unbound") ctx.emit("ping", {})
            if (ctx.id === "unhandled") ctx.emit("save", { at: Date.now() })
          }
          return { button }
        },
        destroy() {},
        props: {
          label: ({ button }, label) => (button.textContent = label),
        },
        events: { ping: {}, save: {} },
      })
    </script>

    <script :type={Phoenix.LiveView.ColocatedHook} name=".RemoveIsland">
      // Only for this demo: what a library or app code might do.
      export default {
        mounted() {
          this.el.addEventListener("click", () => {
            document.getElementById("removable")?.remove()
            // Any update will do; LiveView sends one after every event.
            this.pushEvent("rerender", {})
          })
        },
      }
    </script>

    <script :type={Phoenix.LiveView.ColocatedHook} name=".Reports">
      // Only for this demo: copies the first line of each of Xenia's
      // console messages into the list. Section 5's report is the
      // server's: in development Phoenix also shows it in the console,
      // marked 📡, but from its live-reload frame's own console, so it
      // never passes through here.
      export default {
        mounted() {
          this.originals = {}
          for (const level of ["info", "warn", "log"]) {
            const original = console[level]
            this.originals[level] = original
            console[level] = (...args) => {
              original.apply(console, args)
              const text = args.map(String).join(" ")
              const line = text.split("\n")[0]
              const xenia = line.indexOf("[Xenia]")
              if (xenia === -1 || line.includes("[Xenia] trace")) return
              const item = this.el.appendChild(document.createElement("li"))
              item.textContent = line.slice(xenia)
            }
          }
        },
        destroyed() {
          Object.assign(console, this.originals)
        },
      }
    </script>
    """
  end

  # The code on the page: how this example is made.
  defp switch_snippet,
    do: ~S"""
    import { setDebug } from "xenia"

    setDebug(true)    // on, wherever the page is served from
    setDebug("trace") // on, plus a line for every message
    setDebug(false)   // off, on localhost too

    // Or in the browser console, for this tab:
    sessionStorage.setItem("xenia:debug", "true")
    """

  defp event_log_snippet,
    do: ~S"""
    def start(_type, _args) do
      if Application.get_env(:my_app, :dev_routes), do: Xenia.EventLog.attach()
      # ...
    end
    """

  defp id_snippet,
    do: ~S"""
    <%!-- Replaced on every update: --%>
    <.chart id={"chart-#{@renders}"} data={@data} />

    <%!-- Kept, and updated in place: --%>
    <.chart :for={row <- @rows} id={"chart-#{row.id}"} data={row.data} />
    """
end
