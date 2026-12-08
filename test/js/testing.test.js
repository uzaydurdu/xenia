/**
 * "xenia/testing" (0.3.0): mountAdapter runs an adapter as a page would,
 * through the same hook and controller, with the kit standing in for
 * LiveView. These tests check it keeps Xenia's rules, so an app's adapter
 * tests built on it can trust what they see.
 */

import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";

import { mountAdapter } from "../../assets/testing.js";

let dom;
let errors;
const originalError = console.error;

beforeEach(() => {
  dom = new JSDOM("<!doctype html><html><body></body></html>");
  errors = [];
  console.error = (...args) => errors.push(args.join(" "));
});

afterEach(() => {
  console.error = originalError;
  dom.window.close();
});

const options = (more = {}) => ({ document: dom.window.document, ...more });

/** A small adapter that records what Xenia asks of it. */
function recorder(extra = {}) {
  const log = [];
  const adapter = {
    mount(el, props, ctx) {
      log.push(["mount", { ...props }]);
      el.textContent = props.label ?? "";
      return { el, ctx, label: props.label };
    },
    destroy(instance) {
      log.push(["destroy", instance.label]);
    },
    props: {
      label(instance, value) {
        log.push(["label", value]);
        instance.label = value;
        instance.el.textContent = value ?? "";
      },
    },
    events: { change: {}, typed: { debounce: 300 }, search: {} },
    commands: {
      clear(instance, args) {
        log.push(["clear", args]);
        instance.el.textContent = "";
      },
    },
    ...extra,
  };
  return { adapter, log };
}

test("mounts the adapter in the container the server would render, with its props", async () => {
  const { adapter, log } = recorder();
  const island = await mountAdapter(
    adapter,
    options({ props: { label: "a" } }),
  );

  assert.deepEqual(log, [["mount", { label: "a" }]]);
  assert.equal(island.instance.label, "a");
  assert.equal(island.el.parentElement, island.container);
  assert.equal(island.el.textContent, "a");
  assert.equal(island.alive, true);
  assert.ok(island.container.querySelector(":scope > [data-xenia-call]"));
});

test("emitted events: the logical name, the LiveView event the page bound, the payload", async () => {
  const { adapter } = recorder();
  const island = await mountAdapter(
    adapter,
    options({ events: { change: "label_changed" } }),
  );

  island.ctx.emit("change", { value: "b" });
  await island.flush();

  assert.deepEqual(island.emitted, [
    { name: "change", event: "label_changed", payload: { value: "b" } },
  ]);
});

test("without events, every declared event is bound under its own name; an unbound one is dropped", async () => {
  const { adapter } = recorder();
  const bound = await mountAdapter(adapter, options());
  bound.ctx.emit("change", { value: 1 });

  const unbound = await mountAdapter(adapter, options({ events: {} }));
  unbound.ctx.emit("change", { value: 1 });
  await bound.flush();

  assert.deepEqual(bound.emitted, [
    { name: "change", event: "change", payload: { value: 1 } },
  ]);
  assert.deepEqual(unbound.emitted, []);
});

test("a debounced event waits, last write wins, and flush() sends it at once", async () => {
  const { adapter } = recorder();
  const island = await mountAdapter(adapter, options());

  island.ctx.emit("typed", { text: "h" });
  island.ctx.emit("typed", { text: "hi" });
  assert.deepEqual(island.emitted, []);

  await island.flush();
  assert.deepEqual(island.emitted, [
    { name: "typed", event: "typed", payload: { text: "hi" } },
  ]);
});

test("setProps: only changed props reach their handlers; a prop set to undefined is removed", async () => {
  const { adapter, log } = recorder();
  const island = await mountAdapter(
    adapter,
    options({ props: { label: "a", size: 1 } }),
  );

  await island.setProps({ size: 2 });
  assert.equal(island.instance.size, 2, "the default handler assigns it");
  assert.deepEqual(log.slice(1), [], "label didn't change");

  await island.setProps({ label: "b" });
  await island.setProps({ label: undefined });
  assert.deepEqual(log.slice(1), [
    ["label", "b"],
    ["label", undefined],
  ]);
});

test("a remount asked by a prop handler gives a new instance with the latest props, once it has mounted", async () => {
  const log = [];
  const adapter = {
    // A library that loads: setProps waits for the new instance.
    async mount(_el, props) {
      await new Promise((done) => setTimeout(done, 20));
      log.push(["mount", { ...props }]);
      return { kind: props.kind };
    },
    destroy: (instance) => log.push(["destroy", instance.kind]),
    props: { kind: (_instance, _value, ctx) => ctx.remount() },
  };
  const island = await mountAdapter(
    adapter,
    options({ props: { kind: "bar" } }),
  );
  const first = island.instance;

  await island.setProps({ kind: "line" });

  assert.notEqual(island.instance, first);
  assert.equal(island.instance.kind, "line");
  assert.deepEqual(log, [
    ["mount", { kind: "bar" }],
    ["destroy", "bar"],
    ["mount", { kind: "line" }],
  ]);
});

test("commands reach the instance, as Xenia.push_to/4 would send them", async () => {
  const { adapter, log } = recorder();
  const island = await mountAdapter(
    adapter,
    options({ props: { label: "a" } }),
  );

  await island.command("clear", { all: true });

  assert.deepEqual(log.at(-1), ["clear", { all: true }]);
  assert.equal(island.el.textContent, "");
});

test("a slow mount: mountAdapter waits for it, and props given meanwhile arrive after it", async () => {
  let resolve;
  const { adapter, log } = recorder({
    mount: (el, props) =>
      new Promise((done) => {
        log.push(["mount", { ...props }]);
        resolve = () => done({ el, label: props.label });
      }),
  });

  const mounting = mountAdapter(adapter, options({ props: { label: "a" } }));
  await new Promise((done) => setTimeout(done, 5));
  resolve();
  const island = await mounting;

  assert.equal(island.instance.label, "a");
  assert.equal(island.alive, true);
});

test("ctx.call gets the reply given for its event, as a value or from a function", async () => {
  const { adapter } = recorder();
  const island = await mountAdapter(
    adapter,
    options({
      events: { search: "search_countries", change: "changed" },
      replies: {
        search: async ({ query }) => ({ results: [`${query}!`] }),
        changed: { ok: true },
      },
    }),
  );

  assert.deepEqual(await island.ctx.call("search", { query: "eli" }), {
    results: ["eli!"],
  });
  assert.deepEqual(await island.ctx.call("change", {}), { ok: true });
  assert.deepEqual(
    island.emitted.map((event) => event.event),
    ["search_countries", "changed"],
  );
});

test("a refused reply makes ctx.call reject with the reasons, as a typed event does", async () => {
  const { adapter } = recorder();
  const island = await mountAdapter(
    adapter,
    options({
      replies: { search: { xenia_refused: { day: "can't be blank" } } },
    }),
  );

  await assert.rejects(island.ctx.call("search", {}), (error) => {
    assert.deepEqual(error.refused, { day: "can't be blank" });
    return true;
  });
});

test("a form field: the user's change fires one input event; the server's quiet write none", async () => {
  const { adapter } = recorder();
  const island = await mountAdapter(
    adapter,
    options({ field: "booking[day]", formValue: "2026-12-03" }),
  );
  assert.equal(island.formValue, "2026-12-03");

  island.ctx.setFormValue("2026-12-04");
  assert.equal(island.formValue, "2026-12-04");
  assert.equal(island.inputEvents, 1);

  island.ctx.setFormValue("2026-12-24", { notify: false });
  island.ctx.setFormValue("2026-12-24");
  assert.equal(island.formValue, "2026-12-24");
  assert.equal(island.inputEvents, 1, "quiet, then unchanged");
});

test("a list field reads as a list, and an empty one as []", async () => {
  const { adapter } = recorder();
  const island = await mountAdapter(
    adapter,
    options({ field: "post[tags]", formValue: ["a"] }),
  );
  assert.deepEqual(island.formValue, ["a"]);

  island.ctx.setFormValue(["a", "b"]);
  assert.deepEqual(island.formValue, ["a", "b"]);

  island.ctx.setFormValue([]);
  assert.deepEqual(island.formValue, []);
  assert.equal(island.inputEvents, 2);
});

test("without a field, setFormValue returns false and formValue is undefined", async () => {
  const { adapter } = recorder();
  const island = await mountAdapter(adapter, options());

  assert.equal(island.ctx.setFormValue("x"), false);
  assert.equal(island.formValue, undefined);
});

test("destroy: the adapter's destroy runs once, the instance is dead, its signal aborted", async () => {
  const { adapter, log } = recorder();
  const island = await mountAdapter(
    adapter,
    options({ props: { label: "a" } }),
  );
  const ctx = island.ctx;

  await island.destroy();

  assert.deepEqual(log.at(-1), ["destroy", "a"]);
  assert.equal(log.filter(([step]) => step === "destroy").length, 1);
  assert.equal(island.alive, false);
  assert.equal(ctx.isAlive(), false);
  assert.equal(ctx.signal.aborted, true);
  assert.equal(island.container.isConnected, false);
});

test("an adapter that throws is recorded in crashes, with its phase", async () => {
  const island = await mountAdapter(
    {
      mount() {
        throw new Error("no canvas");
      },
      destroy() {},
    },
    options(),
  );

  assert.equal(island.crashes.length, 1);
  assert.equal(island.crashes[0].phase, "mount");
  assert.match(island.crashes[0].message, /no canvas/);
  assert.equal(island.alive, false);
  assert.deepEqual(
    island.emitted,
    [],
    "a crash isn't one of the adapter's events",
  );
});

test("the connection value follows disconnect() and reconnect()", async () => {
  const seen = [];
  const island = await mountAdapter(
    {
      consumes: ["connection"],
      mount: (_el, props) => (seen.push(props.connection), {}),
      destroy() {},
      props: { connection: (_instance, value) => seen.push(value) },
    },
    options(),
  );

  await island.disconnect();
  await island.reconnect();

  assert.deepEqual(seen, ["connected", "disconnected", "connected"]);
});

test("ctx.upload is recorded", async () => {
  const { adapter } = recorder();
  const island = await mountAdapter(adapter, options());
  const file = new dom.window.File(["hello"], "hello.txt");

  assert.equal(island.ctx.upload("avatar", [file]), true);
  assert.deepEqual(
    island.uploads.map(({ name, files }) => [name, files.length]),
    [["avatar", 1]],
  );
});

test("without a DOM, a clear error", async () => {
  const { adapter } = recorder();
  await assert.rejects(
    mountAdapter(adapter, { document: undefined }),
    /mountAdapter needs a DOM/,
  );
});
