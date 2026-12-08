defmodule Xenia.Contract.EventsTest do
  @moduledoc """
  `typed_event/3` (lib/xenia/core/contract/events.ex, experimental, 0.3.0
  typed contracts step 2): a `handle_event` clause that casts the payload
  with a contract before the LiveView's own function sees it. Run on a real
  LiveView through `live_isolated/3`.
  """

  use ExUnit.Case, async: true

  import ExUnit.CaptureLog
  import Phoenix.ConnTest, only: [build_conn: 0]
  import Phoenix.LiveViewTest

  defmodule Endpoint do
    use Phoenix.Endpoint, otp_app: :xenia
    socket("/live", Phoenix.LiveView.Socket)
  end

  Application.put_env(:xenia, Endpoint,
    secret_key_base: String.duplicate("x", 64),
    live_view: [signing_salt: "xenia-contract-events"]
  )

  @endpoint Endpoint

  defmodule BookingLive do
    use Phoenix.LiveView
    use Xenia.Contract.Events

    @booking Xenia.Contract.new(
               [day: :date, guests: :integer, room: {:enum, [:single, :double]}],
               required: [:day]
             )

    @impl true
    def mount(_params, _session, socket), do: {:ok, assign(socket, booking: nil, cancelled: 0)}

    @impl true
    def handle_event("cancel", _params, socket),
      do: {:noreply, update(socket, :cancelled, &(&1 + 1))}

    typed_event "booking_changed", @booking, :booking_changed
    typed_event "guests_asked", Xenia.Contract.new(guests: :integer), :guests_asked

    defp booking_changed(booking, socket), do: {:noreply, assign(socket, booking: booking)}

    defp guests_asked(%{guests: guests}, socket),
      do: {:reply, %{rooms_needed: div(guests + 1, 2)}, socket}

    @impl true
    def render(assigns), do: ~H"<p id='state'>{inspect({@booking, @cancelled})}</p>"
  end

  # The other order: typed events first, then a plain clause.
  defmodule TypedFirstLive do
    use Phoenix.LiveView
    use Xenia.Contract.Events

    @impl true
    def mount(_params, _session, socket), do: {:ok, assign(socket, guests: nil, plain: false)}

    typed_event "pick", Xenia.Contract.new(guests: :integer), :pick

    @impl true
    def handle_event("plain", _params, socket), do: {:noreply, assign(socket, plain: true)}

    defp pick(%{guests: guests}, socket), do: {:noreply, assign(socket, guests: guests)}

    @impl true
    def render(assigns), do: ~H"<p id='state'>{inspect({@guests, @plain})}</p>"
  end

  setup_all do
    start_supervised!(Endpoint)
    :ok
  end

  defp state(view), do: view |> element("#state") |> render()

  test "a valid payload reaches the LiveView's function, cast to the contract's types" do
    {:ok, view, _html} = live_isolated(build_conn(), BookingLive)

    render_hook(view, "booking_changed", %{
      "day" => "2026-11-07",
      "guests" => "2",
      "room" => "double"
    })

    # Each field on its own: a map's printed key order isn't guaranteed.
    html = state(view)
    assert html =~ "day: ~D[2026-11-07]"
    assert html =~ "guests: 2"
    assert html =~ "room: :double"
  end

  test "an invalid payload is logged and refused: the function isn't called" do
    {:ok, view, _html} = live_isolated(build_conn(), BookingLive)

    log = capture_log(fn -> render_hook(view, "booking_changed", %{"room" => "penthouse"}) end)

    assert state(view) =~ "{nil, 0}"

    assert log =~
             ~s|Xenia.Contract.EventsTest.BookingLive refused an invalid "booking_changed" payload: | <>
               "day can't be blank, room is invalid"

    # A reply, so an adapter's ctx.call rejects with the reasons.
    assert_reply(view, %{xenia_refused: %{"day" => "can't be blank", "room" => "is invalid"}})
  end

  test "fields the contract doesn't declare are logged at debug level; the rest goes through" do
    {:ok, view, _html} = live_isolated(build_conn(), BookingLive)

    log =
      capture_log([level: :debug], fn ->
        render_hook(view, "guests_asked", %{"guests" => "5", "gusts" => "1"})
      end)

    assert_reply(view, %{rooms_needed: 3})

    assert log =~
             ~s|BookingLive ignored fields the "guests_asked" contract doesn't declare: gusts|
  end

  test "a typed function can reply, for an adapter's ctx.call" do
    {:ok, view, _html} = live_isolated(build_conn(), BookingLive)

    render_hook(view, "guests_asked", %{"guests" => "5"})
    assert_reply(view, %{rooms_needed: 3})
  end

  test "typed and plain clauses work together, in either order" do
    {:ok, view, _html} = live_isolated(build_conn(), BookingLive)
    render_hook(view, "cancel", %{})
    assert state(view) =~ "{nil, 1}"

    {:ok, view, _html} = live_isolated(build_conn(), TypedFirstLive)
    render_hook(view, "pick", %{"guests" => 3})
    render_hook(view, "plain", %{})
    assert state(view) =~ "{3, true}"
  end
end
