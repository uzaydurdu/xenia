defmodule Xenia.ContractTest do
  @moduledoc """
  Xenia.Contract (experimental, 0.3.0 typed contracts, step 1): one
  declaration of the fields that cross the Elixir/JavaScript boundary.
  `cast/2` turns a JSON payload into the declared types; `dump/2` turns
  Elixir values into JSON-safe ones.
  """
  use ExUnit.Case, async: true

  alias Xenia.Contract

  doctest Xenia.Contract

  defmodule Booking do
    use Ecto.Schema

    embedded_schema do
      field(:day, :date)
      field(:guests, :integer)
      field(:room, Ecto.Enum, values: [:single, :double])
      field(:price, :decimal)
      field(:secret_note, :string)
    end
  end

  @contract Contract.new(
              day: :date,
              guests: :integer,
              room: {:enum, [:single, :double]},
              tags: {:array, :string}
            )

  test "a keyword list casts JSON to the declared types, and ignores unknown keys" do
    params = %{
      "day" => "2026-11-07",
      "guests" => "2",
      "room" => "double",
      "tags" => ["a"],
      "other" => 1
    }

    assert Contract.cast(@contract, params) ==
             {:ok, %{day: ~D[2026-11-07], guests: 2, room: :double, tags: ["a"]}}
  end

  test "an unknown enum value is an error, and creates no atom" do
    assert {:error, [room: "is invalid"]} = Contract.cast(@contract, %{"room" => "penthouse_qz7"})

    # Had the cast created the atom, it would exist now. (Counting all atoms
    # isn't reliable: other tests run at the same time.)
    assert_raise ArgumentError, fn -> String.to_existing_atom("penthouse_qz7") end
  end

  test "required: reports a missing field" do
    contract = Contract.new([guests: :integer], required: [:guests])
    assert Contract.cast(contract, %{}) == {:error, [guests: "can't be blank"]}
  end

  test "an integer beyond JavaScript's safe range is refused, at the limit it isn't" do
    contract = Contract.new(guests: :integer)

    assert Contract.cast(contract, %{"guests" => 9_007_199_254_740_993}) ==
             {:error, [guests: "is beyond JavaScript's safe integers"]}

    assert Contract.cast(contract, %{"guests" => 9_007_199_254_740_991}) ==
             {:ok, %{guests: 9_007_199_254_740_991}}
  end

  test "an Ecto schema: only the listed fields cross, and only: is required" do
    contract = Contract.new(Booking, only: [:day, :room, :price])

    params = %{
      "day" => "2026-11-07",
      "room" => "single",
      "price" => "12.50",
      "secret_note" => "x"
    }

    assert Contract.cast(contract, params) ==
             {:ok, %{day: ~D[2026-11-07], room: :single, price: Decimal.new("12.50")}}

    assert_raise ArgumentError, ~r/only:/, fn -> Contract.new(Booking) end
    assert_raise ArgumentError, ~r/no field :nope/, fn -> Contract.new(Booking, only: [:nope]) end
  end

  test "normalize: reshapes the params before casting" do
    contract = Contract.new([day: :date], normalize: fn params -> %{"day" => params["date"]} end)
    assert Contract.cast(contract, %{"date" => "2026-11-07"}) == {:ok, %{day: ~D[2026-11-07]}}
  end

  test "dump gives JSON-safe values that cast gives back, and raises on bad values" do
    contract = Contract.new(Booking, only: [:day, :room, :price, :guests])
    value = %{day: ~D[2026-11-07], room: :double, price: Decimal.new("12.50"), guests: 3}

    dumped = Contract.dump(contract, value)

    assert dumped == %{
             "day" => "2026-11-07",
             "room" => "double",
             "price" => "12.50",
             "guests" => 3
           }

    assert Jason.encode!(dumped)
    assert Contract.cast(contract, dumped) == {:ok, value}

    assert Contract.dump(contract, %{}) ==
             %{"day" => nil, "room" => nil, "price" => nil, "guests" => nil}

    assert_raise ArgumentError, ~r/safe integers/, fn ->
      Contract.dump(contract, %{guests: 2 ** 60})
    end

    assert_raise ArgumentError, ~r/not a valid/, fn ->
      Contract.dump(contract, %{room: :penthouse})
    end
  end

  test "arrays and datetimes dump element by element, as ISO 8601" do
    contract = Contract.new(days: {:array, :date}, at: :utc_datetime)
    value = %{days: [~D[2026-11-07], ~D[2026-11-08]], at: ~U[2026-11-07 10:00:00Z]}

    assert Contract.dump(contract, value) ==
             %{"days" => ["2026-11-07", "2026-11-08"], "at" => "2026-11-07T10:00:00Z"}
  end

  test "dump casts first: the strings a form submits dump like their values" do
    contract =
      Contract.new(
        guests: :integer,
        day: :date,
        room: {:enum, [:single, :double]},
        ids: {:array, :integer}
      )

    assert Contract.dump(contract, %{
             guests: "4",
             day: "2026-11-07",
             room: "double",
             ids: ["1", 2]
           }) ==
             %{"guests" => 4, "day" => "2026-11-07", "room" => "double", "ids" => [1, 2]}

    assert_raise ArgumentError, ~r/guests: "many" is not a valid :integer/, fn ->
      Contract.dump(contract, %{guests: "many"})
    end
  end

  test "a custom type dumps to its JSON form: Ecto.UUID's string, not its 16 bytes" do
    uuid = "6b0b5f8e-2c1d-4a8e-9f3a-1d2c3b4a5f6e"
    dumped = Contract.dump(Contract.new(id: Ecto.UUID), %{id: uuid})

    assert dumped == %{"id" => uuid}
    assert Jason.encode!(dumped) == ~s|{"id":"#{uuid}"}|
  end

  test "unknown_fields lists the keys cast ignores, after normalize" do
    rename = fn params ->
      Map.new(params, fn
        {"date", v} -> {"day", v}
        kv -> kv
      end)
    end

    contract = Contract.new([day: :date], normalize: rename)

    assert Contract.unknown_fields(contract, %{"date" => "2026-11-07", "gusts" => 2}) == ["gusts"]
    assert Contract.unknown_fields(Contract.new(day: :date), %{day: "2026-11-07"}) == []
  end
end
