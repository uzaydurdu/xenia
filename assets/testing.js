/**
 * "xenia/testing": runs an adapter in a test the way Xenia runs it in a
 * page, without Phoenix or a server.
 *
 * `mountAdapter` builds the container the server would render, mounts the
 * adapter through the same hook and controller a page uses, and stands in
 * for LiveView: it records the events the adapter sends, answers its calls,
 * and delivers props and commands as the server would. So a test checks the
 * adapter against Xenia's rules (props only when they change, commands
 * after a pending mount, destroy once), not against a stub.
 *
 *   import { mountAdapter } from "xenia/testing"
 *
 *   const island = await mountAdapter(datePicker, {
 *     props: { value: "2026-12-03" },
 *     events: { change: "date_picked" },
 *     field: "booking[day]",
 *   })
 *   // the user picks a date in island.el ...
 *   assert.deepEqual(island.emitted, [
 *     { name: "change", event: "date_picked", payload: { value: "2026-12-04" } },
 *   ])
 *   assert.equal(island.formValue, "2026-12-04")
 *
 *   await island.setProps({ value: "2026-12-24" })
 *   await island.command("clear")
 *   await island.destroy()
 *
 * It needs a DOM: run it in jsdom (or happy-dom), or in a browser test.
 * It bundles its own copy of Xenia's core, so a provider value is passed as
 * a prop (`props: { theme: "dark" }`): an explicit prop wins anyway.
 */

import { adapterHook, createHooks } from "./core/controller.js";

const { XeniaCall } = createHooks({});

// The LiveView event the kit binds on_crash to, so crashes are recorded
// apart from the adapter's own events.
const CRASH_EVENT = "xenia:testing:crash";

let islands = 0;

/**
 * Mounts `adapter` in a fresh container and waits until the mount has
 * finished (or failed: see `crashes`).
 *
 * @param {object} adapter  The adapter object, as given to createHooks().
 * @param {object} [options]
 * @param {object} [options.props]   The props the server renders. Default {}.
 * @param {object} [options.events]  Logical event => LiveView event, as the
 *   page binds them (`on_change="date_picked"`). Default: each event the
 *   adapter declares, under its own name.
 * @param {string} [options.field]   A form field's name (`"booking[day]"`):
 *   the container gets the server's hidden input, so `ctx.setFormValue`
 *   works, and `formValue` reads it.
 * @param {string|string[]} [options.formValue]  The field's value as the
 *   server renders it; a list for a list field. Default "".
 * @param {object} [options.replies]  Replies to `ctx.call`, by logical or
 *   LiveView event name: a value, or a function of the payload (may be
 *   async). `{ xenia_refused: {...} }` is what a refused typed event
 *   replies. A call without one resolves with null.
 * @param {string} [options.id]       The island's id. Default: a fresh one.
 * @param {string} [options.name]     The adapter's name in messages.
 * @param {Document} [options.document]  Default: the global `document`.
 * @param {number} [options.timeout]  How long to wait for a mount, in ms.
 *   Default 2000.
 */
export async function mountAdapter(adapter, options = {}) {
  const {
    props = {},
    field,
    formValue = "",
    replies = {},
    id = `xenia-testing-${++islands}`,
    name = "TestAdapter",
    document = globalThis.document,
    timeout = 2000,
  } = options;

  if (!document?.createElement) {
    throw new Error(
      "[Xenia] mountAdapter needs a DOM: run the test in jsdom, or in a browser",
    );
  }

  const events =
    options.events ??
    Object.fromEntries(
      Object.keys(adapter?.events ?? {}).map((event) => [event, event]),
    );
  const logicalName = new Map(
    Object.entries(events).map(([event, serverEvent]) => [serverEvent, event]),
  );

  // What the server renders: the container, its form input and its call
  // element (Xenia.Component).
  const container = document.createElement("div");
  container.id = id;
  container.setAttribute("data-xenia-adapter", name);
  container.setAttribute("data-xenia-props", JSON.stringify(props));
  container.setAttribute("data-xenia-events", JSON.stringify(events));
  container.setAttribute("data-xenia-crash", CRASH_EVENT);

  if (field !== undefined) {
    const values = Array.isArray(formValue) ? formValue : [formValue];
    for (const value of values.length > 0 ? values : [""]) {
      const input = document.createElement("input");
      input.type = "text";
      input.hidden = true;
      input.setAttribute("autocomplete", "off");
      input.setAttribute("data-xenia-field", "");
      input.name = Array.isArray(formValue) ? `${field}[]` : field;
      input.value = String(value);
      container.append(input);
    }
  }

  const callElement = document.createElement("span");
  callElement.id = `${id}-xenia-call`;
  callElement.hidden = true;
  callElement.setAttribute("data-xenia-call", "");
  container.append(callElement);

  document.body.append(container);

  const island = {
    container,
    /** [{ name, event, payload }]: each event, as it reached "the server". */
    emitted: [],
    /** [{ id, phase, message }]: each time the adapter threw. */
    crashes: [],
    /** [{ name, files }]: each ctx.upload. */
    uploads: [],
    /** How many `input` events the form field fired (ctx.setFormValue). */
    inputEvents: 0,
  };

  container.addEventListener("input", () => island.inputEvents++);

  // Stands in for LiveView's pushEvent: records, and replies.
  const pushEvent = (serverEvent, payload) => {
    if (serverEvent === CRASH_EVENT) {
      island.crashes.push(payload);
      return Promise.resolve(null);
    }

    const event = logicalName.get(serverEvent) ?? serverEvent;
    island.emitted.push({ name: event, event: serverEvent, payload });

    const reply =
      event in replies
        ? replies[event]
        : serverEvent in replies
          ? replies[serverEvent]
          : null;
    return Promise.resolve(
      typeof reply === "function" ? reply(payload) : reply,
    ).then((value) => value ?? null);
  };

  XeniaCall.mounted.call({ el: callElement, pushEvent });

  const commandHandlers = new Map();
  const hookObject = adapterHook(adapter, name);
  const hook = {
    el: container,
    pushEvent,
    handleEvent(event, callback) {
      const ref = Symbol(event);
      commandHandlers.set(ref, callback);
      return ref;
    },
    removeHandleEvent(ref) {
      commandHandlers.delete(ref);
    },
    upload(uploadName, files) {
      island.uploads.push({ name: uploadName, files });
    },
  };

  const controller = () => hook._xeniaController;
  const settle = () => settled(controller, timeout);

  Object.defineProperties(island, {
    /** The adapter's current instance (a new one after a remount). */
    instance: { get: () => controller()?.instance },
    /** The element the adapter owns, inside the container. */
    el: { get: () => controller()?.el },
    /** The current instance's ctx. */
    ctx: { get: () => controller()?.ctx },
    /** True while the instance is alive (ctx.isAlive()). */
    alive: { get: () => controller()?.ctx?.isAlive() ?? false },
    /** The form field's value as it would be submitted; a list for a list field. */
    formValue: {
      get() {
        const inputs = [
          ...container.querySelectorAll(":scope > input[data-xenia-field]"),
        ];
        if (inputs.length === 0) return undefined;
        if (!inputs[0].name.endsWith("[]")) return inputs[0].value;
        // As Ecto casts it: the "" that keeps an empty list in the form goes.
        return inputs.map((input) => input.value).filter((v) => v !== "");
      },
    },
  });

  /**
   * Re-renders the props as the server would, merged into the current ones
   * (a key set to undefined is removed), then waits for the handlers, or
   * the remount, to finish.
   */
  island.setProps = async (changes) => {
    const current = JSON.parse(container.getAttribute("data-xenia-props"));
    container.setAttribute(
      "data-xenia-props",
      JSON.stringify({ ...current, ...changes }),
    );
    hookObject.updated.call(hook);
    await settle();
  };

  /** Sends a command, as `Xenia.push_to(socket, id, name, args)` would. */
  island.command = async (command, args = {}) => {
    for (const callback of [...commandHandlers.values()]) {
      callback({ command, args });
    }
    await settle();
  };

  /** Sends the events still waiting for their debounce now. */
  island.flush = async () => {
    controller()?.flushEvents();
    await settle();
  };

  /** LiveView lost its connection (the `"connection"` value). */
  island.disconnect = async () => {
    hookObject.disconnected.call(hook);
    await settle();
  };

  /** LiveView joined again. */
  island.reconnect = async () => {
    hookObject.reconnected.call(hook);
    await settle();
  };

  /** Removes the island, as a LiveView patch would. */
  island.destroy = async () => {
    container.remove();
    hookObject.destroyed.call(hook);
    await settle();
  };

  hookObject.mounted.call(hook);
  await settle();

  return island;
}

/**
 * Waits a tick, then until no mount is in progress. A remount has started
 * by then (it runs in a microtask), and is "mounting" too.
 */
async function settled(controller, timeout) {
  const deadline = Date.now() + timeout;
  for (;;) {
    await new Promise((resolve) => setTimeout(resolve, 0));
    if (controller()?.state !== "mounting") return;
    if (Date.now() > deadline) {
      throw new Error(
        `[Xenia] the adapter's mount didn't finish within ${timeout} ms`,
      );
    }
  }
}
