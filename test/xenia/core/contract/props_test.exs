defmodule Xenia.Contract.PropsTest.Booking do
  use Ecto.Schema

  embedded_schema do
    field(:day, :date)
    field(:room, Ecto.Enum, values: [:single, :double])
    field(:secret_note, :string)
  end
end

defmodule Xenia.Contract.PropsTest.Islands do
  # Fixture: declared tags with contracts, two in one module, the way an app
  # declares them.
  use Xenia.Components

  @booking Xenia.Contract.new(
             [day: :date, guests: :integer, room: {:enum, [:single, :double]}],
             required: [:day]
           )

  component :booking_picker, adapter: "BookingPicker", contract: @booking do
    prop :day, :any
    prop :guests, :integer
    prop :room, :atom
    prop :label, :string
    event :change
  end

  component :stars,
    adapter: "Stars",
    form_value: :rating,
    contract: Xenia.Contract.new(rating: :integer) do
    prop :rating, :integer
  end

  component :schema_card,
    adapter: "SchemaCard",
    contract: Xenia.Contract.new(Xenia.Contract.PropsTest.Booking, only: [:day, :room]) do
    prop :day, :any
    prop :room, :atom
  end
end

defmodule Xenia.Contract.PropsTest do
  @moduledoc """
  Typed props (experimental, 0.3.0 typed contracts step 3): with a
  contract, `<.xenia>` and declared tags dump the props the contract
  declares to JSON-safe values, and render its description as
  `data-xenia-contract` for JavaScript.
  """

  use ExUnit.Case, async: true

  import Phoenix.Component, only: [sigil_H: 2]
  import Phoenix.LiveViewTest, only: [rendered_to_string: 1, render_component: 2]
  import Xenia.Component

  alias Xenia.Contract.PropsTest.Islands

  @contract Xenia.Contract.new(
              [day: :date, room: {:enum, [:single, :double]}],
              required: [:day]
            )

  defp find(html, id), do: html |> LazyHTML.from_fragment() |> LazyHTML.query("##{id}")

  defp attr(element, name) do
    case LazyHTML.attribute(element, name) do
      [value] -> value
      [] -> nil
    end
  end

  # The props the adapter gets: <.xenia>'s data-xenia-props, or a declared
  # tag's data-xenia-prop-<name> attributes (Xenia.Test merges both).
  defp props(element),
    do: element |> LazyHTML.attributes() |> hd() |> Xenia.Test.__decode_props__()

  defp json(element, name), do: element |> attr(name) |> Jason.decode!()

  defp island(assigns) do
    ~H"""
    <.xenia id="trip" adapter="Trip" contract={@contract} props={@props} />
    """
  end

  defp render_island(props, contract \\ @contract) do
    island(%{contract: contract, props: props}) |> rendered_to_string() |> find("trip")
  end

  test "the contract's props are dumped; other props pass as they are" do
    trip = render_island(%{day: ~D[2026-11-07], room: :double, label: "Trip"})

    assert json(trip, "data-xenia-props") == %{
             "day" => "2026-11-07",
             "room" => "double",
             "label" => "Trip"
           }
  end

  test "the contract is described for JavaScript" do
    trip = render_island(%{day: ~D[2026-11-07]})

    assert json(trip, "data-xenia-contract") == %{
             "day" => %{"type" => "date", "required" => true},
             "room" => %{"type" => "enum", "values" => ["single", "double"]}
           }
  end

  test "an absent prop stays absent, and string keys don't duplicate" do
    assert json(render_island(%{label: "x"}), "data-xenia-props") == %{"label" => "x"}

    assert json(render_island(%{"day" => ~D[2026-11-07]}), "data-xenia-props") ==
             %{"day" => "2026-11-07"}
  end

  test "a prop that doesn't fit its type raises, naming the island and the field" do
    assert_raise ArgumentError, ~r/Xenia component "trip": room: :penthouse is not a valid/, fn ->
      render_island(%{room: :penthouse})
    end
  end

  test "without a contract, nothing changes" do
    trip = render_island(%{day: ~D[2026-11-07]}, nil)
    assert attr(trip, "data-xenia-contract") == nil
    assert attr(trip, "data-xenia-props") == ~s|{"day":"2026-11-07"}|
  end

  test "a declared tag with contract: dumps its props and describes them" do
    picker =
      render_component(&Islands.booking_picker/1,
        id: "p",
        day: ~D[2026-11-07],
        room: :single,
        label: "Pick"
      )
      |> find("p")

    assert props(picker) ==
             %{"day" => "2026-11-07", "room" => "single", "label" => "Pick"}

    assert json(picker, "data-xenia-contract")["guests"] == %{"type" => "integer"}
  end

  test "each tag in a module keeps its own contract; schema fields only when listed" do
    card = render_component(&Islands.schema_card/1, id: "c", day: ~D[2026-11-07]) |> find("c")

    assert json(card, "data-xenia-contract") == %{
             "day" => %{"type" => "date"},
             "room" => %{"type" => "enum", "values" => ["single", "double"]}
           }

    refute attr(card, "data-xenia-contract") =~ "secret_note"
  end

  test "arrays and custom types are described" do
    contract = Xenia.Contract.new(days: {:array, :date}, money: Ecto.UUID)

    assert Xenia.Contract.metadata(contract) == %{
             "days" => %{"type" => "array", "of" => %{"type" => "date"}},
             "money" => %{"type" => "custom"}
           }
  end

  test "a typed form field: the string phx-change sends back is dumped as its value" do
    # After a phx-change, the form holds the submitted param, "4", not 4.
    form = Phoenix.Component.to_form(%{"rating" => "4"}, as: :review)
    stars = render_component(&Islands.stars/1, field: form[:rating]) |> find("review_rating")

    assert props(stars) == %{"rating" => 4}
  end
end
