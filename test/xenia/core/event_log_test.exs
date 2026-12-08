defmodule Xenia.EventLogTest do
  @moduledoc """
  Tests for `Xenia.EventLog` (lib/xenia/core/event_log.ex): the server-side
  report, for local development, of a LiveView event that was handled but
  changed no assigns (the lifecycle guard's category 4, stale state). They
  run a real LiveView through `live_isolated/3`, on a minimal endpoint.

  LiveView's `[:phoenix, :live_view, :handle_event, :stop]` telemetry event
  carries the socket the handler returned; its `assigns.__changed__` names
  the assigns the event changed (checked on /integrity, 2026-12-02).
  """

  # A telemetry handler and the set of reported events are global.
  use ExUnit.Case, async: false

  # LiveView's own debug logs, shown only for a failing test.
  @moduletag :capture_log

  import ExUnit.CaptureLog
  import Phoenix.ConnTest, only: [build_conn: 0]
  import Phoenix.LiveViewTest

  defmodule Endpoint do
    use Phoenix.Endpoint, otp_app: :xenia
    socket("/live", Phoenix.LiveView.Socket)
  end

  Application.put_env(:xenia, Endpoint,
    secret_key_base: String.duplicate("x", 64),
    live_view: [signing_salt: "xenia-event-log"]
  )

  @endpoint Endpoint

  defmodule ShopLive do
    use Phoenix.LiveView

    def mount(_params, _session, socket) do
      {:ok, socket |> assign(filter: "all") |> stream(:rows, [])}
    end

    def render(assigns) do
      ~H"""
      <p id="filter">{@filter}</p>
      <ul id="rows" phx-update="stream">
        <li :for={{id, row} <- @streams.rows} id={id}>{row.name}</li>
      </ul>
      """
    end

    # The bug this report exists for: worked out, never assigned.
    def handle_event("filter_changed", %{"value" => value}, socket) do
      _rows = [value]
      {:noreply, socket}
    end

    def handle_event("filter_set", %{"value" => value}, socket),
      do: {:noreply, assign(socket, filter: value)}

    # A reply changes no assigns, on purpose (ctx.call).
    def handle_event("search", %{"query" => query}, socket),
      do: {:reply, %{results: [query]}, socket}

    def handle_event("add_row", %{"id" => id}, socket),
      do: {:noreply, stream_insert(socket, :rows, %{id: id, name: "Row #{id}"})}

    def handle_event("leave", _params, socket),
      do: {:noreply, push_navigate(socket, to: "/elsewhere")}
  end

  setup_all do
    start_supervised!(Endpoint)
    :ok
  end

  setup do
    Xenia.EventLog.detach()
    on_exit(&Xenia.EventLog.detach/0)

    {:ok, view, _html} = live_isolated(build_conn(), ShopLive)
    %{view: view}
  end

  defp stale_reports(log), do: Regex.scan(~r/\[Xenia\] stale state: .*/, log)

  # Xenia's reports, whole (up to the blank line after each log message).
  # LiveView's own debug lines print the parameters; Xenia's never do.
  defp xenia_text(log),
    do: ~r/\[Xenia\][\s\S]*?(?=\n\n|\z)/ |> Regex.scan(log) |> Enum.join("\n")

  test "nothing is reported until attach/0", %{view: view} do
    log = capture_log(fn -> render_click(view, "filter_changed", %{"value" => "books"}) end)
    assert stale_reports(log) == []
  end

  test "an event that changed no assigns is reported as info, naming the event and the LiveView",
       %{view: view} do
    assert Xenia.EventLog.attach() == :ok
    log = capture_log(fn -> render_click(view, "filter_changed", %{"value" => "books"}) end)

    assert [[line]] = stale_reports(log)

    assert line ==
             ~s([Xenia] stale state: event "filter_changed" in Xenia.EventLogTest.ShopLive ) <>
               "was handled, but no assigns changed."

    assert log =~ "[info]"
    assert log =~ "So nothing re-rendered, and no island got new props."
    assert log =~ "Reported once per LiveView and event."
    assert log =~ "Possible causes:"
    assert log =~ "- the handler worked out a new value but never assigned it;"
    assert log =~ "- it assigned the value the assign already had;"
    assert log =~ "- it's intended: the event only replies (ctx.call)"
  end

  test "the parameters are never printed, only the event's name", %{view: view} do
    Xenia.EventLog.attach()

    log =
      capture_log(fn ->
        render_click(view, "filter_changed", %{"value" => "a secret the user typed"})
      end)

    assert [_] = stale_reports(log)
    assert xenia_text(log) =~ "Possible causes:"
    refute xenia_text(log) =~ "secret"
  end

  test "once per LiveView and event; another event gets its own report", %{view: view} do
    Xenia.EventLog.attach()

    log =
      capture_log(fn ->
        render_click(view, "filter_changed", %{"value" => "books"})
        render_click(view, "filter_changed", %{"value" => "games"})
        render_hook(view, "search", %{"query" => "el"})
      end)

    assert [[first], [second]] = stale_reports(log)
    assert first =~ ~s(event "filter_changed")
    assert second =~ ~s(event "search")
  end

  test "an event that changed an assign isn't reported; the same value again is",
       %{view: view} do
    Xenia.EventLog.attach()

    changed = capture_log(fn -> render_click(view, "filter_set", %{"value" => "books"}) end)
    assert stale_reports(changed) == []
    assert render(view) =~ "books"

    same = capture_log(fn -> render_click(view, "filter_set", %{"value" => "books"}) end)
    assert [[line]] = stale_reports(same)
    assert line =~ ~s(event "filter_set")
  end

  test "a stream insert counts as a change", %{view: view} do
    Xenia.EventLog.attach()

    log = capture_log(fn -> render_click(view, "add_row", %{"id" => 1}) end)
    assert stale_reports(log) == []
    assert render(view) =~ "Row 1"
  end

  test "a navigation is never reported", %{view: view} do
    Xenia.EventLog.attach()

    log =
      capture_log(fn ->
        assert {:error, {:live_redirect, %{to: "/elsewhere"}}} = render_click(view, "leave")
      end)

    assert stale_reports(log) == []
  end

  test "attach/0 twice adds one handler, not two", %{view: view} do
    assert Xenia.EventLog.attach() == :ok
    assert Xenia.EventLog.attach() == :ok

    log = capture_log(fn -> render_click(view, "filter_changed", %{"value" => "books"}) end)
    assert [_] = stale_reports(log)
  end

  test "detach/0 stops the reports and forgets what was reported", %{view: view} do
    Xenia.EventLog.attach()
    first = capture_log(fn -> render_click(view, "filter_changed", %{"value" => "a"}) end)
    assert [_] = stale_reports(first)

    assert Xenia.EventLog.detach() == :ok
    off = capture_log(fn -> render_click(view, "filter_changed", %{"value" => "b"}) end)
    assert stale_reports(off) == []

    Xenia.EventLog.attach()
    again = capture_log(fn -> render_click(view, "filter_changed", %{"value" => "c"}) end)
    assert [_] = stale_reports(again)
  end

  test "detach/0 without attach/0 is fine" do
    assert Xenia.EventLog.detach() == :ok
  end

  # telemetry detaches a handler that raises, and logs an error each time.
  test "the handler never raises, whatever the metadata" do
    for metadata <- [%{}, %{socket: :not_a_socket, event: "x"}, %{event: "x"}] do
      assert Xenia.EventLog.handle_stop(
               [:phoenix, :live_view, :handle_event, :stop],
               %{},
               metadata,
               nil
             ) ==
               :ok
    end
  end
end
