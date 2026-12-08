defmodule Xenia.Contract do
  @moduledoc """
  One declaration of the fields that cross between Elixir and JavaScript,
  used in both directions.

  Without a contract, every island converts values by hand: a `Date` sent
  as a prop has to become a string, the `"3"` a form sends back has to
  become a number again, and an event's `"2026-11-07"` has to be parsed
  before the LiveView can use it. A contract says once what each field is,
  with Ecto types, and Xenia does the converting:

      @booking Xenia.Contract.new(
                 [day: :date, guests: :integer, room: {:enum, [:single, :double]}],
                 required: [:day]
               )

  | Direction | Where | What happens |
  |---|---|---|
  | Props, Elixir → JavaScript | `contract:` on a declared tag, or `<.xenia contract={...}>` | the props it declares are dumped (`dump/2`): `~D[2026-11-07]` becomes `"2026-11-07"`, `:double` becomes `"double"`; a form's `"3"` is cast first, so it arrives as the number 3 |
  | A description, for the adapter | the same tag | `data-xenia-contract`, read in JavaScript as `ctx.contract`: build a `<select>` from `ctx.contract.room.values` instead of listing the rooms again |
  | Events and calls, JavaScript → Elixir | `typed_event/3` (`Xenia.Contract.Events`) | the payload is cast (`cast/2`) before your function sees it, or refused with the reasons |

  On a declared tag:

      use Xenia.Components

      component :room_picker, adapter: "RoomPicker", contract: @booking do
        prop :day, :any
        prop :room, :any
        event :check
      end

  Ecto does the casting, so the app needs it (`{:ecto, "~> 3.12"}`); a
  Phoenix app usually has it. An Ecto schema works too, with the fields that
  cross to JavaScript listed, so nothing else is exposed:

      Xenia.Contract.new(MyApp.Booking, only: [:day, :guests, :room])

  Integers beyond ±(2^53 - 1) are refused both ways: JavaScript numbers
  can't hold them exactly. Send such ids as strings.
  """

  # A keyword list of Ecto types, or an Ecto schema with the fields listed
  # in `only:` (schema fields reach JavaScript only when selected).

  # Ecto is optional: an app without it compiles this, and never calls it.
  @compile {:no_warn_undefined, [Ecto.Changeset, Ecto.ParameterizedType, Ecto.Type, Decimal]}

  # JavaScript numbers are exact only up to ±(2^53 - 1): larger integers are
  # refused both ways (decided 2026-11-06).
  @max_safe_integer 9_007_199_254_740_991

  defstruct [:types, :data, required: [], normalize: nil]

  @doc """
  Builds a contract from a keyword list of Ecto types, or from an Ecto schema
  and the fields that cross to JavaScript (`only:`).

  Options:

    * `only:` the schema's fields that cross to JavaScript (required for a
      schema);
    * `required:` fields that must be present when casting;
    * `normalize:` a function that reshapes the incoming params before
      they're cast. In a contract kept in a module attribute, write it as
      `&MyModule.fun/1`: a module attribute can't hold an anonymous `fn`.

  Types are Ecto's (`:string`, `:integer`, `:date`, `{:array, :string}`,
  a custom `Ecto.Type`, ...), plus `{:enum, values}`, which is `Ecto.Enum`:
  an unknown value is an error, and no atom is created for it.

      iex> contract = Xenia.Contract.new(day: :date, room: {:enum, [:single, :double]})
      iex> Xenia.Contract.types(contract).day
      :date
  """
  def new(fields_or_schema, opts \\ [])

  def new(fields, opts) when is_list(fields) do
    ensure_ecto!()
    build(Map.new(fields, fn {name, type} -> {name, type(type)} end), %{}, opts)
  end

  def new(schema, opts) when is_atom(schema) do
    ensure_ecto!()

    only =
      Keyword.get(opts, :only) ||
        raise ArgumentError,
              "list the fields of #{inspect(schema)} that cross to JavaScript, e.g. only: [:day]"

    known = schema.__schema__(:fields)

    types =
      Map.new(only, fn field ->
        field in known || raise ArgumentError, "#{inspect(schema)} has no field #{inspect(field)}"
        {field, schema.__schema__(:type, field)}
      end)

    build(types, struct(schema), opts)
  end

  defp build(types, data, opts) do
    %__MODULE__{
      types: types,
      data: data,
      required: Keyword.get(opts, :required, []),
      normalize: Keyword.get(opts, :normalize)
    }
  end

  # {:enum, values} is Ecto.Enum: unknown values are errors, no atom is created.
  defp type({:enum, values}), do: Ecto.ParameterizedType.init(Ecto.Enum, values: values)
  defp type({:array, type}), do: {:array, type(type)}
  defp type(type), do: type

  @doc """
  The contract's fields and their Ecto types.

      iex> Xenia.Contract.new(day: :date, guests: :integer) |> Xenia.Contract.types()
      %{day: :date, guests: :integer}
  """
  def types(%__MODULE__{types: types}), do: types

  @doc """
  Casts a payload from JavaScript (string keys, JSON values) to the declared
  types. Unknown keys are ignored. Returns `{:ok, map}` with atom keys, or
  `{:error, [{field, message}]}`.

      iex> contract = Xenia.Contract.new(day: :date, guests: :integer)
      iex> Xenia.Contract.cast(contract, %{"day" => "2026-11-07", "guests" => "2"})
      {:ok, %{day: ~D[2026-11-07], guests: 2}}
      iex> Xenia.Contract.cast(contract, %{"guests" => "many"})
      {:error, [guests: "is invalid"]}
  """
  def cast(%__MODULE__{} = contract, params) when is_map(params) do
    params = if contract.normalize, do: contract.normalize.(params), else: params
    fields = Map.keys(contract.types)

    {contract.data, contract.types}
    |> Ecto.Changeset.cast(params, fields)
    |> Ecto.Changeset.validate_required(contract.required)
    |> validate_safe_integers(contract.types)
    |> Ecto.Changeset.apply_action(:cast)
    |> case do
      {:ok, data} -> {:ok, Map.take(data, fields)}
      {:error, changeset} -> {:error, for({f, {msg, _}} <- changeset.errors, do: {f, msg})}
    end
  end

  @doc """
  The keys of a payload the contract doesn't declare, after `normalize:`.
  `cast/2` ignores them; `typed_event` logs them at debug level.

      iex> contract = Xenia.Contract.new(guests: :integer)
      iex> Xenia.Contract.unknown_fields(contract, %{"guests" => "2", "gusts" => "3"})
      ["gusts"]
  """
  def unknown_fields(%__MODULE__{} = contract, params) when is_map(params) do
    params = if contract.normalize, do: contract.normalize.(params), else: params
    names = for field <- Map.keys(contract.types), do: Atom.to_string(field)

    params
    |> Map.keys()
    |> Enum.map(&to_string/1)
    |> Enum.reject(&(&1 in names))
    |> Enum.sort()
  end

  defp validate_safe_integers(changeset, types) do
    for {field, :integer} <- types, reduce: changeset do
      changeset ->
        Ecto.Changeset.validate_number(changeset, field,
          greater_than_or_equal_to: -@max_safe_integer,
          less_than_or_equal_to: @max_safe_integer,
          message: "is beyond JavaScript's safe integers"
        )
    end
  end

  @doc """
  Dumps Elixir values to JSON-safe values with string keys, for props:
  dates and times become ISO 8601 strings, decimals strings, enums strings.
  A value is cast first, so the string a form submitted (`"4"`) dumps like
  the value it stands for. Raises `ArgumentError` on a value that doesn't
  fit its type, or on an integer beyond ±(2^53 - 1).

      iex> contract = Xenia.Contract.new(day: :date, room: {:enum, [:single, :double]})
      iex> Xenia.Contract.dump(contract, %{day: ~D[2026-11-07], room: :double})
      %{"day" => "2026-11-07", "room" => "double"}
  """
  def dump(%__MODULE__{types: types}, value) when is_map(value) do
    for {field, type} <- types, into: %{} do
      {Atom.to_string(field), dump_value(type, Map.get(value, field), field)}
    end
  end

  defp dump_value(_type, nil, _field), do: nil

  defp dump_value({:array, type}, list, field) when is_list(list),
    do: Enum.map(list, &dump_value(type, &1, field))

  # Cast first: a form field's value comes back from phx-change as the
  # submitted string ("4"), not the Elixir value.
  defp dump_value(type, value, field) do
    case Ecto.Type.cast(type, value) do
      {:ok, cast} -> json_value(type, cast, field)
      _error -> invalid!(field, type, value)
    end
  end

  defp json_value(:integer, n, field) when abs(n) > @max_safe_integer,
    do: raise(ArgumentError, "#{field}: #{n} is beyond JavaScript's safe integers (±2^53 - 1)")

  defp json_value(:decimal, decimal, _field), do: Decimal.to_string(decimal, :normal)

  defp json_value(type, value, field) do
    case dump_json(type, value) do
      {:ok, dumped} -> to_json(dumped)
      _error -> invalid!(field, type, value)
    end
  end

  # A custom type (a module) becomes what Ecto stores in a JSON column:
  # Ecto.UUID its string, not the 16 bytes the database gets.
  defp dump_json(type, value) when is_atom(type) do
    if Ecto.Type.primitive?(type),
      do: Ecto.Type.dump(type, value),
      else: Ecto.Type.embedded_dump(type, value, :json)
  end

  defp dump_json(type, value), do: Ecto.Type.dump(type, value)

  @doc """
  Describes the contract for JavaScript: each field's type, enum values
  and whether it's required. JSON-safe; rendered as `data-xenia-contract`.

      iex> contract = Xenia.Contract.new([day: :date, room: {:enum, [:single, :double]}], required: [:day])
      iex> Xenia.Contract.metadata(contract)
      %{
        "day" => %{"type" => "date", "required" => true},
        "room" => %{"type" => "enum", "values" => ["single", "double"]}
      }
  """
  def metadata(%__MODULE__{types: types, required: required}) do
    for {field, type} <- types, into: %{} do
      description = describe(type)

      description =
        if field in required, do: Map.put(description, "required", true), else: description

      {Atom.to_string(field), description}
    end
  end

  defp describe({:array, type}), do: %{"type" => "array", "of" => describe(type)}

  defp describe({:parameterized, {Ecto.Enum, %{mappings: mappings}}}),
    do: %{"type" => "enum", "values" => Keyword.values(mappings)}

  defp describe(:id), do: %{"type" => "integer"}
  defp describe(:binary_id), do: %{"type" => "string"}

  defp describe(type) when is_atom(type) do
    if Ecto.Type.primitive?(type),
      do: %{"type" => Atom.to_string(type)},
      # A custom Ecto type (a module): JavaScript gets its dumped value as it is.
      else: %{"type" => "custom"}
  end

  defp describe(_type), do: %{"type" => "custom"}

  defp to_json(%Date{} = date), do: Date.to_iso8601(date)
  defp to_json(%Time{} = time), do: Time.to_iso8601(time)
  defp to_json(%NaiveDateTime{} = datetime), do: NaiveDateTime.to_iso8601(datetime)
  defp to_json(%DateTime{} = datetime), do: DateTime.to_iso8601(datetime)
  defp to_json(value), do: value

  defp invalid!(field, type, value),
    do: raise(ArgumentError, "#{field}: #{inspect(value)} is not a valid #{inspect(type)}")

  defp ensure_ecto! do
    Code.ensure_loaded?(Ecto.Changeset) ||
      raise ArgumentError, ~s|Xenia.Contract needs Ecto: add {:ecto, "~> 3.12"} to your deps|
  end
end
