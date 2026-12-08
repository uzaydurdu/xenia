defmodule Xenia.EventLog do
  @moduledoc """
  A server-side report for local development: a LiveView event that was
  handled, but changed no assigns. Then nothing re-renders, and no island
  gets new props. It's the lifecycle guard's "stale state", the one problem
  the browser can't see.

  LiveView already logs every event in development (`HANDLE EVENT`, its
  parameters and how long it took). This adds only what that log doesn't
  say: that the event changed nothing.

  Turn it on in your application's `start/2`, for development only.
  Phoenix 1.8 sets `dev_routes` only in `config/dev.exs`:

      if Application.get_env(:my_app, :dev_routes), do: Xenia.EventLog.attach()

  A report names the event and the LiveView, never the parameters, once
  per LiveView and event:

      [Xenia] stale state: event "filter_changed" in MyAppWeb.ProductsLive was handled, but no assigns changed.
        So nothing re-rendered, and no island got new props. Reported once per LiveView and event.
        Possible causes:
        - the handler worked out a new value but never assigned it;
        - it assigned the value the assign already had;
        - it's intended: the event only replies (ctx.call), sends a command (Xenia.push_to/4), or its change arrives later (a message, PubSub, start_async).

  It's an info message, because an event that only replies or sends a
  command changes nothing on purpose. A navigation is never reported.
  Events a LiveComponent handles (`phx-target`) aren't checked.

  It listens to LiveView's `[:phoenix, :live_view, :handle_event, :stop]`
  telemetry event, whose socket lists the assigns the handler changed.
  """

  require Logger

  @handler_id {__MODULE__, :handle_event_stop}
  @event [:phoenix, :live_view, :handle_event, :stop]
  @reported {__MODULE__, :reported}

  @doc """
  Starts the reports. Calling it again changes nothing.
  """
  @spec attach() :: :ok
  def attach do
    case :telemetry.attach(@handler_id, @event, &__MODULE__.handle_stop/4, nil) do
      :ok -> :ok
      {:error, :already_exists} -> :ok
    end
  end

  @doc """
  Stops the reports, and forgets which events were reported.
  """
  @spec detach() :: :ok
  def detach do
    :telemetry.detach(@handler_id)
    :persistent_term.erase(@reported)
    :ok
  end

  # The telemetry handler. It must never raise: telemetry detaches a handler
  # that does.
  @doc false
  def handle_stop(_event, _measurements, %{socket: socket, event: event}, _config) do
    with %{redirected: nil, view: view, assigns: %{__changed__: changed}} <- socket,
         true <- changed == %{},
         true <- first_report?({view, event}) do
      Logger.info(fn -> report(view, event) end)
    end

    :ok
  end

  def handle_stop(_event, _measurements, _metadata, _config), do: :ok

  # Read and written once per LiveView and event, so :persistent_term's
  # costly writes are rare.
  defp first_report?(key) do
    reported = :persistent_term.get(@reported, MapSet.new())

    if MapSet.member?(reported, key) do
      false
    else
      :persistent_term.put(@reported, MapSet.put(reported, key))
      true
    end
  end

  defp report(view, event) do
    """
    [Xenia] stale state: event #{inspect(event)} in #{inspect(view)} was handled, but no assigns changed.
      So nothing re-rendered, and no island got new props. Reported once per LiveView and event.
      Possible causes:
      - the handler worked out a new value but never assigned it;
      - it assigned the value the assign already had;
      - it's intended: the event only replies (ctx.call), sends a command (Xenia.push_to/4), \
    or its change arrives later (a message, PubSub, start_async).\
    """
  end
end
