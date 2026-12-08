defmodule Xenia.Component.Contents do
  @moduledoc false
  # Its own module, so `import Xenia.Component` doesn't bring it into apps.
  # A component's name can't start with an underscore.

  use Phoenix.Component

  # What the server renders inside the container: the form inputs, the
  # <:loading> placeholder, the <:error> template and the XeniaCall element.
  # The adapter's own element is added by the JS core, next to them.
  def contents(assigns) do
    ~H"""
    <%!-- A list: one input per value, so Phoenix submits post[tags][] as a list. --%>
    <input
      :for={value <- @field_values || []}
      type="text"
      hidden
      autocomplete="off"
      data-xenia-field
      name={@field.name <> "[]"}
      value={value}
    />
    <input
      :if={@field && is_nil(@field_values)}
      type="text"
      hidden
      autocomplete="off"
      data-xenia-field
      name={@field.name}
      value={@form_value}
    />
    <div :if={@loading != []} data-xenia-loading style="height: 100%">
      {render_slot(@loading)}
    </div>
    <template :if={@error != []} data-xenia-error>{render_slot(@error)}</template>
    <span id={"#{@id}-xenia-call"} hidden data-xenia-call {@call_hook}></span>
    """
  end
end
