defmodule Xenia.Components do
  @moduledoc """
  Defines typed Phoenix function components for Xenia adapters.

  ## Example

      defmodule MyAppWeb.Components do
        use Xenia.Components

        component :chart,
          adapter: "Chart",
          doc: "Renders an interactive chart." do

          prop :type, :string, required: true
          prop :data, :map, default: %{}
          event :click
        end
      end

  The generated component can be used in HEEx:

      <.chart
        id="sales"
        type="bar"
        data={@sales}
        on_click="bar_clicked"
      />

  Each declaration generates a normal Phoenix function component:

    * `prop name, type, opts` becomes a Phoenix `attr` and is
      passed to the JavaScript adapter as a prop.

    * Optional props that are absent are omitted. Explicit
      defaults are included.

    * `event name` becomes `attr :on_<name>, :string`.
      Events without a binding are omitted.

    * Components normally require `id`. Declarations with `form_value: :prop`
      also accept `field={@form[:name]}`, using the field's id by default.

    * With `contract:` (a `Xenia.Contract`), the props it declares are
      dumped to JSON-safe values, and the tag renders the contract's
      description for JavaScript.

    * Every component supports global HTML attributes, `shortcuts`,
      `on_crash`, and the `<:loading>` and `<:error>` slots (see
      `Xenia.Component`).

  The tag renders the same container as `Xenia.Component.xenia/1`, with one
  `data-xenia-prop-<name>` attribute per prop instead of one
  `data-xenia-props` object, so a change to one prop sends only that prop
  over the wire. The adapter sees no difference.

  The adapter must be registered separately in JavaScript
  using `createHooks()`.
  """

  # Attributes owned by the generated component.
  @reserved [
    :id,
    :adapter,
    :field,
    :rest,
    :inner_block,
    :xenia_adapter,
    :xenia_props,
    :xenia_events,
    :shortcuts,
    :on_crash,
    :lazy,
    :loading,
    :error,
    :xenia_contract
  ]

  @component_options [:adapter, :form_value, :contract, :doc]

  @identifier_pattern ~r/^[a-z][a-z0-9_]*$/

  @doc """
  Enables the Xenia component declaration DSL.
  """
  defmacro __using__(_opts) do
    # Provides Phoenix attr/3, assign/3 and ~H support, unless the module
    # already has it. Apps often declare components in a module that already
    # does `use Phoenix.Component` (or `use MyAppWeb, :html`), and using it
    # twice defines its verification callback twice: a compile warning, and
    # an error under --warnings-as-errors.
    #
    # The check: has `use Phoenix.Component` already replaced `def` with
    # Phoenix's? Imports are lexical, so this is known at expansion time
    # (module attributes set by an earlier `use` are not). It is also exactly
    # what the generated function relies on (see `function_ast` below).
    already_phoenix_component? =
      {:macro, Phoenix.Component.Declarative} in Macro.Env.lookup_import(__CALLER__, {:def, 2})

    phoenix_component =
      unless already_phoenix_component? do
        quote do: use(Phoenix.Component)
      end

    quote do
      unquote(phoenix_component)

      # Exposes component declarations to the calling module.
      import Xenia.Components, only: [component: 3]
    end
  end

  @doc """
  Generates a typed Phoenix function component.

  ## Options

    * `:adapter` - required JavaScript adapter registration name, or a
      co-located adapter's `".Name"`, defined in this module (see
      `Xenia.Component.colocated/1`).
    * `:form_value` - optional declared prop name used as a Phoenix form value.
    * `:contract` - optional, a `Xenia.Contract` whose props it
      declares are dumped to JSON-safe values, and whose description the
      tag renders for JavaScript. Built once, when the module compiles.
    * `:doc` - optional documentation string.

  ## Supported declarations

      prop :name, :string
      prop :data, :map, default: %{}
      prop :type, :string, required: true
      event :change

  Invalid declarations raise ArgumentError during compilation.
  """
  defmacro component(name, opts, do: block) do
    # Validate the component name and declaration options.
    validate_component!(name, opts)

    # Read the JavaScript adapter name; ".Chart" is co-located in this module.
    adapter = fetch_adapter!(name, opts, __CALLER__.module)

    # Extract prop and event declarations from the block AST.
    {props, events} = parse_declarations!(name, block)

    # Ensure declarations cannot generate conflicting attributes.
    validate_names!(name, props, events)

    # A form-enabled component must point to an actual declared prop.
    form_value_key = validate_form_value!(name, Keyword.fetch(opts, :form_value), props)

    # Map event :click to the generated attribute :on_click.
    event_bindings =
      Enum.map(events, fn event ->
        {event, event_attr(event)}
      end)

    # Generate component documentation, if supplied.
    doc_ast =
      case Keyword.get(opts, :doc) do
        nil ->
          nil

        doc ->
          quote do
            @doc unquote(doc)
          end
      end

    # Generate a Phoenix attr declaration for each adapter prop.
    prop_attrs =
      for {prop_name, type, options} <- props do
        # A form-enabled prop may be supplied by `field` instead of directly.
        # Phoenix cannot express "required either prop OR field" in attr/3.
        # We enforce that conditional requirement in the function below.
        attr_options =
          if prop_name == form_value_key do
            Keyword.delete(options, :required)
          else
            options
          end

        quote do
          attr(unquote(prop_name), unquote(type), unquote(attr_options))
        end
      end

    form_value_required? =
      Enum.any?(props, fn {prop_name, _type, options} ->
        prop_name == form_value_key and Keyword.get(options, :required, false)
      end)

    # Generate the field attribute only for components that opt in.
    id_and_field_attrs =
      if form_value_key do
        quote do
          attr(:id, :string,
            default: nil,
            doc: "Stable DOM id; defaults to field.id"
          )

          attr(:field, Phoenix.HTML.FormField,
            default: nil,
            doc: "Phoenix form field for this component"
          )
        end
      else
        quote do
          attr(:id, :string,
            required: true,
            doc: "Stable DOM id used for adapter commands"
          )
        end
      end

    # A contract is built once, when the module compiles: the attribute below
    # is read when the private function after it is defined, so each
    # component in a module gets its own (like @doc). The template reaches it
    # through that function, never through an assign or a variable: an
    # expression without assigns is rendered once, and one with a variable
    # on every render (LiveView's change tracking).
    contract_fun = :"__xenia_contract_#{name}__"

    contract_ast =
      if Keyword.has_key?(opts, :contract) do
        quote do
          @xenia_contract unquote(Keyword.fetch!(opts, :contract))
          defp unquote(contract_fun)(), do: @xenia_contract
        end
      end

    # Generate a Phoenix attr for each declared adapter event.
    event_attrs =
      for {event, attr_name} <- event_bindings do
        event_doc =
          "LiveView event triggered when the adapter emits #{inspect(event)}."

        quote do
          attr(unquote(attr_name), :string,
            default: nil,
            doc: unquote(event_doc)
          )
        end
      end

    # The container, rendered here rather than through <.xenia>: one
    # data-xenia-prop-<name> attribute per prop, each referring to its own
    # assign, so LiveView's change tracking sends only the props that
    # changed. A props map would be sent whole on every change (CLAUDE.md §6
    # "Large data").
    template =
      island_template(name, adapter, props, form_value_key, contract_ast && contract_fun)

    template_ast =
      quote do
        sigil_H(unquote({:<<>>, [line: __CALLER__.line], [template]}), [])
      end

    # Optional props without a default are absent from assigns when the
    # page leaves them out. The template refers to every prop, so they get
    # a marker that renders no attribute.
    absent_props =
      for {prop_name, _type, options} <- props,
          not Keyword.has_key?(options, :default),
          prop_name == form_value_key or not Keyword.get(options, :required, false),
          do: prop_name

    # Generate the actual Phoenix function component.
    #
    # var!(assigns) avoids macro hygiene conflicts with ~H,
    # which expects a variable named `assigns`.
    #
    # `use Phoenix.Component` replaces `def` with its own macro, which marks
    # the function as a component so the `attr`s above attach to it. Inside
    # this quote, macro hygiene would bind `def` to Kernel.def at this
    # module's definition site, and Phoenix would reject the attrs as
    # misplaced. Dropping the import metadata makes `def` resolve in the
    # calling module instead, where `use Phoenix.Component` put Phoenix's.
    function_ast =
      quote do
        def unquote(name)(var!(assigns)) do
          # A required form-value prop may be supplied through `field`.
          if unquote(form_value_required?) and
               is_nil(Map.get(var!(assigns), :field)) and
               not Map.has_key?(var!(assigns), unquote(form_value_key)) do
            raise ArgumentError,
                  "Xenia component #{unquote(name)} requires " <>
                    "#{unquote(form_value_key)} or field"
          end

          var!(assigns) =
            var!(assigns)
            |> Xenia.Components.__absent__(unquote(absent_props))
            |> Xenia.Component.__island__(%{
              id: var!(assigns).id,
              field: Map.get(var!(assigns), :field),
              adapter: unquote(adapter),
              props: %{},
              # on_click="bar_clicked" becomes %{click: "bar_clicked"},
              # unbound events left out.
              events:
                Xenia.Components.__bound_events__(
                  var!(assigns),
                  unquote(Macro.escape(event_bindings))
                ),
              shortcuts: var!(assigns).shortcuts,
              on_crash: var!(assigns).on_crash,
              # Rendered by the template itself (see contract_ast).
              contract: nil,
              rest: var!(assigns).rest
            })

          unquote(template_ast)
        end
      end
      |> Macro.update_meta(&Keyword.drop(&1, [:imports, :context]))

    quote do
      # Before the attrs, so the private function can't take them.
      unquote(contract_ast)

      # Non-form components still require an id; form components accept field.
      unquote(id_and_field_attrs)

      # Add all declared adapter props.
      unquote_splicing(prop_attrs)

      # Add all declared on_* event bindings.
      unquote_splicing(event_attrs)

      attr(:shortcuts, :map,
        default: %{},
        doc: ~s|Key combination => LiveView event, while focus is inside (see Xenia.Shortcuts)|
      )

      attr(:on_crash, :string,
        default: nil,
        doc: "LiveView event sent if the adapter throws (see Xenia.Component)"
      )

      attr(:lazy, :string,
        default: nil,
        values: [nil, "visible"],
        doc: ~s|"visible": mount when the island scrolls into view. nil mounts at once.|
      )

      # Allow class, style, aria-*, data-* and other global attrs.
      attr(:rest, :global)

      slot(:loading, doc: "Shown until the island's first mount finishes")
      slot(:error, doc: "Shown if the adapter throws; data-xenia-retry starts it again")

      # Documentation belongs immediately before the function.
      unquote(doc_ast)

      unquote(function_ast)
    end
  end

  @doc false
  def __bound_events__(assigns, bindings) do
    # Only configured events are passed to the controller.
    #
    # For example:
    #   %{on_click: "clicked"} + [click: :on_click]
    # becomes:
    #   %{click: "clicked"}
    #
    # Missing and nil bindings are omitted.
    for {event, attr_name} <- bindings,
        binding = Map.get(assigns, attr_name),
        not is_nil(binding),
        into: %{} do
      {event, binding}
    end
  end

  @doc false
  def __absent__(assigns, props) do
    Enum.reduce(props, assigns, fn prop, assigns ->
      Phoenix.Component.assign_new(assigns, prop, fn -> :__xenia_absent__ end)
    end)
  end

  # The form_value prop: the field's value wins over the prop.
  @doc false
  def __form_value__(_value, %Phoenix.HTML.FormField{value: value}), do: form_prop(value)
  def __form_value__(value, _field), do: value

  # A submitted list holds "" for an empty list (Xenia.Component renders it,
  # so the form still sends the field). The adapter gets the list without
  # it, as Ecto's cast does.
  defp form_prop(values) when is_list(values), do: Enum.reject(values, &(&1 == ""))
  defp form_prop(value), do: value

  # The generated tag's HEEx, as text. Every expression refers to the
  # assigns it depends on and to nothing else (no variables), so LiveView
  # re-renders each attribute only when those change.
  defp island_template(name, adapter, props, form_value_key, contract_fun) do
    tag = inspect("<.#{name}>")
    contract = if contract_fun, do: "#{contract_fun}()", else: "nil"

    prop_attributes =
      for {prop_name, _type, _options} <- props do
        value =
          if prop_name == form_value_key,
            do: "Xenia.Components.__form_value__(@#{prop_name}, @field)",
            else: "@#{prop_name}"

        "  data-xenia-prop-#{prop_name}={Xenia.Component.__prop_json__(" <>
          "#{value}, #{inspect(prop_name)}, #{contract}, #{tag})}\n"
      end

    contract_attribute =
      if contract_fun,
        do: "  data-xenia-contract={Xenia.Component.__contract_json__(#{contract}, #{tag})}\n",
        else: ""

    field = if form_value_key, do: "@field", else: "nil"

    """
    <div
      id={@xenia_id}
      {@xenia_bindings}
      data-xenia-adapter={#{inspect(adapter)}}
    #{Enum.join(prop_attributes)}#{contract_attribute}  data-xenia-events={@xenia_events_json}
      data-xenia-shortcuts={@xenia_shortcuts_json}
      data-xenia-crash={@on_crash}
      data-xenia-lazy={@lazy}
      {@xenia_rest}
    >
      <Xenia.Component.Contents.contents
        id={@xenia_id}
        field={#{field}}
        field_values={@xenia_field_values}
        form_value={@xenia_form_value}
        loading={@loading}
        error={@error}
        call_hook={@xenia_call_hook}
      />
    </div>
    """
  end

  # `form_value: :value` must refer to a declared adapter prop.
  defp validate_form_value!(_component, :error, _props), do: nil

  defp validate_form_value!(component, {:ok, key}, props) do
    declared? = Enum.any?(props, fn {prop_name, _, _} -> prop_name == key end)

    unless is_atom(key) and not is_nil(key) and declared? do
      raise ArgumentError,
            "form_value for Xenia component #{inspect(component)} " <>
              "must name a declared prop, got: #{inspect(key)}"
    end

    key
  end

  # ------------------------------------------------------------
  # Compile-time validation
  # ------------------------------------------------------------

  # Validate the function name and component-level options.
  defp validate_component!(name, opts) do
    validate_identifier!(name, "component name", name)

    unless Keyword.keyword?(opts) do
      raise ArgumentError,
            "options for Xenia component #{inspect(name)} " <>
              "must be a keyword list"
    end

    # Reject unknown component options. (Not `keys -- allowed`: list
    # subtraction removes one occurrence only, so a repeated :adapter would
    # be reported as unknown instead of as a duplicate.)
    unknown =
      opts
      |> Keyword.keys()
      |> Enum.reject(&(&1 in @component_options))
      |> Enum.uniq()

    if unknown != [] do
      raise ArgumentError,
            "unknown options for Xenia component #{inspect(name)}: " <>
              "#{inspect(unknown)}. Allowed: #{inspect(@component_options)}"
    end

    # Reject duplicate options, including repeated :adapter.
    duplicates = duplicate_names(Keyword.keys(opts))

    if duplicates != [] do
      raise ArgumentError,
            "duplicate options for Xenia component #{inspect(name)}: " <>
              inspect(duplicates)
    end

    # Validate optional documentation.
    case Keyword.fetch(opts, :doc) do
      :error ->
        :ok

      {:ok, doc} when is_binary(doc) ->
        :ok

      {:ok, other} ->
        raise ArgumentError,
              "doc for Xenia component #{inspect(name)} " <>
                "must be a string, got: #{inspect(other)}"
    end
  end

  # Require a literal adapter name. A co-located one (".Chart") is resolved
  # here, at compile time, to the name LiveView's ColocatedHook gives it in
  # this module: the generated component renders <.xenia> at runtime, which
  # can't know the module.
  defp fetch_adapter!(name, opts, module) do
    case Keyword.fetch(opts, :adapter) do
      {:ok, "." <> _ = adapter} ->
        Xenia.Component.colocated_name!(adapter, module)

      {:ok, adapter} when is_binary(adapter) ->
        if String.trim(adapter) == "" do
          raise ArgumentError,
                "adapter for Xenia component #{inspect(name)} " <>
                  "must not be empty"
        end

        adapter

      {:ok, other} ->
        raise ArgumentError,
              "adapter for Xenia component #{inspect(name)} " <>
                "must be a literal string, got: " <>
                Macro.to_string(other)

      :error ->
        raise ArgumentError,
              "Xenia component #{inspect(name)} " <>
                "is missing the required :adapter option"
    end
  end

  # Read declarations from the macro's do block.
  defp parse_declarations!(name, block) do
    {props, events} =
      block
      |> block_expressions()
      |> Enum.reduce({[], []}, fn
        # prop :type, :string
        {:prop, _, [prop_name, type]}, {props, events} ->
          validate_prop!(name, prop_name, type, [])

          {[{prop_name, type, []} | props], events}

        # prop :data, :map, default: %{}
        {:prop, _, [prop_name, type, options]}, {props, events} ->
          validate_prop!(name, prop_name, type, options)

          {[{prop_name, type, options} | props], events}

        # event :click
        {:event, _, [event_name]}, {props, events} ->
          validate_identifier!(event_name, "event name", name)

          {props, [event_name | events]}

        # Reject expressions outside the supported DSL.
        other, _acc ->
          raise ArgumentError,
                "invalid declaration in Xenia component #{inspect(name)}: " <>
                  "#{Macro.to_string(other)}. " <>
                  "Expected prop/2, prop/3 or event/1."
      end)

    # Restore the original declaration order.
    {Enum.reverse(props), Enum.reverse(events)}
  end

  defp block_expressions(nil), do: []

  defp block_expressions({:__block__, _, expressions}),
    do: expressions

  defp block_expressions(expression), do: [expression]

  # Validate each property declaration.
  defp validate_prop!(component, name, type, options) do
    validate_identifier!(name, "prop name", component)

    # Phoenix accepts built-in attr types such as :string,
    # :map, :integer, :boolean, :list and :any.
    #
    # The actual type compatibility is also checked by
    # Phoenix.Component.attr/3 when code is generated.
    unless is_atom(type) do
      raise ArgumentError,
            "type for prop #{inspect(name)} in Xenia component " <>
              "#{inspect(component)} must be a literal atom"
    end

    unless Keyword.keyword?(options) do
      raise ArgumentError,
            "options for prop #{inspect(name)} in Xenia component " <>
              "#{inspect(component)} must be a keyword list"
    end
  end

  # Validate duplicate, reserved and colliding attributes.
  defp validate_names!(component, props, events) do
    prop_names = Enum.map(props, &elem(&1, 0))
    event_attrs = Enum.map(events, &event_attr/1)

    # The generated attributes share one namespace.
    attr_names = prop_names ++ event_attrs

    # Reject repeated declarations and prop/event collisions.
    duplicates = duplicate_names(attr_names)

    if duplicates != [] do
      raise ArgumentError,
            "Xenia component #{inspect(component)} " <>
              "declares duplicate attributes: #{inspect(duplicates)}"
    end

    # Reject reserved framework and internal attribute names.
    reserved = Enum.filter(attr_names, &(&1 in @reserved))

    if reserved != [] do
      raise ArgumentError,
            "Xenia component #{inspect(component)} " <>
              "uses reserved attribute names: #{inspect(reserved)}. " <>
              "Reserved: #{inspect(@reserved)}"
    end

    # Prevent a prop from conflicting with a declared event.
    #
    # Example:
    #   prop :on_click, :string
    #   event :click
    #
    # Both would generate an :on_click attribute.
    :ok
  end

  # Count attribute/option occurrences and return duplicates.
  defp duplicate_names(names) do
    names
    |> Enum.frequencies()
    |> Enum.filter(fn {_name, count} -> count > 1 end)
    |> Enum.map(fn {name, _count} -> name end)
  end

  # Only support ordinary lowercase identifiers.
  #
  # Examples:
  #   :chart
  #   :font_size
  #   :on_change
  #
  # Invalid:
  #   :"click event"
  #   :"Chart"
  #   :"some-name"
  defp validate_identifier!(value, role, component) do
    unless is_atom(value) and
             String.match?(
               Atom.to_string(value),
               @identifier_pattern
             ) do
      raise ArgumentError,
            "#{role} #{inspect(value)} in Xenia component " <>
              "#{inspect(component)} must be a lowercase identifier"
    end
  end

  # Generate Phoenix-style on_* attribute names.
  defp event_attr(event), do: :"on_#{event}"
end
