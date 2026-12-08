defmodule Xenia.Contract.Events do
  @moduledoc """
  Typed event handlers for a LiveView: a `Xenia.Contract` casts an event's
  payload before your function sees it.

      use Xenia.Contract.Events

      @booking Xenia.Contract.new([day: :date, room: {:enum, [:single, :double]}],
                 required: [:day]
               )

      typed_event "check_room", @booking, :check_room

      defp check_room(%{day: day, room: room}, socket) do
        # day is a Date, room an atom
        {:reply, %{available: room == :double}, socket}
      end

  `typed_event/3` defines a `handle_event/3` clause for the event. The
  function gets the cast payload (atom keys) and the socket, and returns
  what `handle_event/3` returns.

  A payload the contract refuses never reaches the function:

    * the server logs it, with the fields and the reasons;
    * the event gets the reply `%{xenia_refused: %{"day" => "can't be blank"}}`,
      so an adapter's `ctx.call` rejects with an error whose `refused` holds
      those reasons. A plain `ctx.emit` ignores replies.

  Fields the contract doesn't declare are ignored, and logged at debug
  level, so a misspelled field (`"gusts"`) shows up in development.
  """

  @doc false
  defmacro __using__(_opts) do
    quote do
      import Xenia.Contract.Events, only: [typed_event: 3]
      require Logger
    end
  end

  @doc """
  Defines `handle_event(name, params, socket)`: casts `params` with
  `contract`, then calls the private or public function `callback/2` with
  the result and the socket.
  """
  defmacro typed_event(name, contract, callback) when is_binary(name) and is_atom(callback) do
    quote do
      @impl true
      def handle_event(unquote(name), params, socket) do
        contract = unquote(contract)

        # cast/2 ignores them; a typo ("gusts") would otherwise go unnoticed.
        case Xenia.Contract.unknown_fields(contract, params) do
          [] ->
            :ok

          fields ->
            Logger.debug(
              "[Xenia] #{inspect(__MODULE__)} ignored fields the \"#{unquote(name)}\" contract " <>
                "doesn't declare: " <> Enum.join(fields, ", ")
            )
        end

        case Xenia.Contract.cast(contract, params) do
          {:ok, typed} ->
            unquote(callback)(typed, socket)

          {:error, errors} ->
            Logger.warning(
              "[Xenia] #{inspect(__MODULE__)} refused an invalid \"#{unquote(name)}\" payload: " <>
                Enum.map_join(errors, ", ", fn {field, message} -> "#{field} #{message}" end)
            )

            # A reply, so an adapter's ctx.call rejects with the reasons
            # instead of resolving with null. Plain events ignore it.
            refused = Map.new(errors, fn {field, message} -> {Atom.to_string(field), message} end)
            {:reply, %{xenia_refused: refused}, socket}
        end
      end
    end
  end
end
