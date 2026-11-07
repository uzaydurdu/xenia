defmodule Xenia.Contract.Events do
  @moduledoc false
  # Experimental (0.3.0, typed contracts, step 2): typed event handlers
  # for a LiveView. A contract casts the payload before your function
  # sees it.

  defmacro __using__(_opts) do
    quote do
      import Xenia.Contract.Events, only: [typed_event: 3]
      require Logger
    end
  end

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
