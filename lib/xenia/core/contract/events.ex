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
        case Xenia.Contract.cast(unquote(contract), params) do
          {:ok, typed} ->
            unquote(callback)(typed, socket)

          {:error, errors} ->
            Logger.warning(
              "[Xenia] #{inspect(__MODULE__)} refused an invalid \"#{unquote(name)}\" payload: " <>
                Enum.map_join(errors, ", ", fn {field, message} -> "#{field} #{message}" end)
            )

            {:noreply, socket}
        end
      end
    end
  end
end
