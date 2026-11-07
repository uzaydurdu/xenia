defmodule XeniaExamplesWeb.App.ContractsPage do
  @moduledoc """
  `/contracts`: typed contracts (experimental, coming in 0.3.0).

  One declaration of the fields that cross between Elixir and JavaScript.
  The server dumps the props it sends with it, and casts what an island
  sends back with it. Both adapters live in this page (co-located).
  """
  use XeniaExamplesWeb, :live_view
  use Xenia.Page
  use Xenia.Components
  use Xenia.Contract.Events

  # Declared once: what a booking is, on both sides.
  @booking Xenia.Contract.new(
             [day: :date, guests: :integer, room: {:enum, [:single, :double]}],
             required: [:day]
           )

  component :guests_field,
    adapter: ".Guests",
    form_value: :guests,
    contract: Xenia.Contract.new(guests: :integer) do
    prop :guests, :integer
  end

  component :room_picker, adapter: ".Rooms", contract: @booking do
    prop :day, :any
    prop :room, :any
    event :check
  end

  @impl true
  def mount(_params, _session, socket) do
    {:ok,
     assign(socket,
       page_title: "Typed contracts",
       form: to_form(%{"guests" => 2}, as: :booking),
       day: ~D[2026-11-07],
       room: :single,
       checked: nil
     )}
  end

  @impl true
  def handle_event("validate", %{"booking" => params}, socket) do
    {:noreply, assign(socket, form: to_form(params, as: :booking))}
  end

  # The payload arrives cast: a Date and an atom, or the call is refused.
  typed_event "check_room", @booking, :check_room

  defp check_room(%{day: day, room: room} = booking, socket) do
    reply = %{available: room == :double, day: Date.to_iso8601(day)}
    {:reply, reply, assign(socket, checked: booking)}
  end

  @impl true
  def render(assigns) do
    ~H"""
    <h1 class="text-2xl font-semibold">
      Typed contracts <span class="badge badge-outline align-middle">experimental</span>
    </h1>
    <p>
      One declaration of the fields that cross between Elixir and JavaScript. The server dumps the props it sends with it, and casts what an island sends back.
    </p>

    <h2 class="text-lg font-semibold">A typed form field</h2>
    <p>
      Press +. The form sends back the text "3", and the island still gets the number 3.
    </p>
    <.form for={@form} id="booking-form" phx-change="validate">
      <.guests_field field={@form[:guests]} />
    </.form>
    <p id="server-guests">The form holds: {inspect(@form[:guests].value)}</p>

    <h2 class="text-lg font-semibold">Calls checked by the contract</h2>
    <p>
      The rooms come from the contract. "Check" asks the server; "Check without a day" sends a payload the contract refuses.
    </p>
    <.room_picker id="rooms" day={@day} room={@room} on_check="check_room" />
    <p id="checked">The server checked: {inspect(@checked)}</p>

    <script :type={Phoenix.LiveView.ColocatedHook} name=".Guests">
      import { adapterHook } from "xenia"

      export default adapterHook({
        mount(el, props, ctx) {
          el.innerHTML = `
            <button type="button" id="guests-plus" class="btn btn-sm">+</button>
            <span id="guests-shown" class="ml-2"></span>`
          const state = { el, value: props.guests }
          el.querySelector("#guests-plus").onclick = () => ctx.setFormValue(state.value + 1)
          show(state, props.guests)
          return state
        },
        destroy() {},
        props: {
          // A number, even after the form sent "3": the contract dumps it.
          guests(state, value, ctx) {
            show(state, value)
            ctx.setFormValue(value, { notify: false })
          },
        },
      })

      function show(state, value) {
        state.value = value
        state.el.querySelector("#guests-shown").textContent = `${value} guests (a ${typeof value})`
      }
    </script>

    <script :type={Phoenix.LiveView.ColocatedHook} name=".Rooms">
      import { adapterHook } from "xenia"

      export default adapterHook({
        mount(el, props, ctx) {
          el.className = "flex flex-wrap items-center gap-2"

          // The contract's enum values: not repeated in JavaScript.
          const select = el.appendChild(document.createElement("select"))
          select.className = "select select-sm w-auto"
          for (const room of ctx.contract.room.values) select.add(new Option(room, room))
          select.value = props.room

          const answer = document.createElement("output")
          answer.id = "answer"

          const ask = async (payload) => {
            try {
              const reply = await ctx.call("check", payload)
              if (ctx.isAlive()) answer.textContent = `${reply.day}: ${reply.available ? "available" : "taken"}`
            } catch (error) {
              // A refused call rejects, with the reasons by field.
              if (ctx.isAlive()) answer.textContent = "Refused: " + JSON.stringify(error.refused)
            }
          }

          const button = (id, label, payload) => {
            const b = el.appendChild(document.createElement("button"))
            Object.assign(b, { type: "button", id, textContent: label, className: "btn btn-sm" })
            b.onclick = () => ask(payload())
          }

          button("check", "Check", () => ({ day: props.day, room: select.value }))
          button("check-empty", "Check without a day", () => ({ day: "", room: select.value }))
          el.appendChild(answer)
          return { select }
        },
        destroy() {},
        events: { check: {} },
      })
    </script>

    <h2 class="text-lg font-semibold">How it's made</h2>
    <.snippet title="The contract, the tags and the typed event, in page.ex" code={server_snippet()} />
    <.snippet title="The room picker's adapter, also in page.ex" code={adapter_snippet()} />
    """
  end

  # The code on the page: how this example is made.
  defp server_snippet,
    do: ~S"""
    use Xenia.Components
    use Xenia.Contract.Events

    @booking Xenia.Contract.new(
               [day: :date, guests: :integer, room: {:enum, [:single, :double]}],
               required: [:day]
             )

    component :room_picker, adapter: ".Rooms", contract: @booking do
      prop :day, :any
      prop :room, :any
      event :check
    end

    # The payload arrives cast (a Date, an atom), or the call is refused.
    typed_event "check_room", @booking, :check_room

    defp check_room(%{day: day, room: room}, socket),
      do: {:reply, %{available: room == :double, day: Date.to_iso8601(day)}, socket}
    """

  defp adapter_snippet,
    do: ~S"""
    mount(el, props, ctx) {
      const select = el.appendChild(document.createElement("select"))
      for (const room of ctx.contract.room.values) select.add(new Option(room, room))

      button("Check", async () => {
        try {
          const reply = await ctx.call("check", { day: props.day, room: select.value })
          show(reply.available ? "available" : "taken")
        } catch (error) {
          show("Refused: " + JSON.stringify(error.refused)) // {"day":"can't be blank"}
        }
      })
    }
    """
end
