// "xenia/testing" as an app's adapter test would use it. Nothing here runs;
// tsc only checks it.

import type { Adapter } from "xenia";
import { mountAdapter } from "xenia/testing";

class Picker {
  value = "";
  destroy() {}
}

const picker: Adapter<
  Picker,
  { value: string },
  { change: { value: string } },
  { clear: {} }
> = {
  mount: () => new Picker(),
  destroy: (instance) => instance.destroy(),
  events: { change: {} },
  commands: { clear: (instance) => (instance.value = "") },
};

export async function example() {
  const island = await mountAdapter(picker, {
    props: { value: "2026-12-03" },
    events: { change: "date_picked" },
    field: "booking[day]",
    replies: {
      search: async (payload: { query: string }) => ({
        results: [payload.query],
      }),
    },
  });

  // The instance is the adapter's own type.
  const value: string | undefined = island.instance?.value;
  const names: string[] = island.emitted.map((event) => event.name);
  const phases: ("mount" | "update" | "command" | "remount")[] =
    island.crashes.map((c) => c.phase);

  await island.setProps({ value: "2026-12-24" });
  await island.command("clear");
  await island.destroy();

  // @ts-expect-error: formValue is read-only
  island.formValue = "x";

  // @ts-expect-error: an adapter needs mount and destroy
  await mountAdapter({ mount: () => 1 });

  // @ts-expect-error: field is a name, not a FormField
  await mountAdapter(picker, { field: { name: "booking[day]" } });

  return [value, names, phases];
}
