/**
 * How events reach LiveView (M5 finding, CLAUDE.md §6; one transport since
 * 0.3.0).
 *
 * LiveView locks the element an event is pushed from until the server
 * replies. Pushing from the container (`hook.pushEvent`) let LiveView
 * restore a stale copy of the container when several events overlapped,
 * reverting `data-xenia-props` (seen in a browser with Shoelace's rating).
 * So every event, call, shortcut and crash report is pushed from the hidden
 * XeniaCall element the server renders inside every container, and its
 * `pushEvent` Promise tells Xenia whether the server acknowledged it
 * (category 3 of the lifecycle guard). These tests pin that down.
 */

import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import {
  Controller,
  adapterHook,
  createHooks,
} from "../../assets/core/controller.js";
import { setDebug } from "../../assets/core/debug.js";

const hooks = createHooks({});

let warnings;
let infos;
const originalWarn = console.warn;
const originalInfo = console.info;
const originalDocument = globalThis.document;

function setGlobal(name, value) {
  Object.defineProperty(globalThis, name, {
    value,
    configurable: true,
    writable: true,
  });
}

beforeEach(() => {
  const items = new Map();
  setGlobal("sessionStorage", {
    getItem: (key) => (items.has(key) ? items.get(key) : null),
    setItem: (key, value) => items.set(key, String(value)),
    removeItem: (key) => items.delete(key),
  });
  setGlobal("window", {
    liveSocket: { isDebugEnabled: () => false },
    addEventListener() {},
    removeEventListener() {},
  });
  warnings = [];
  infos = [];
  console.warn = (...args) => warnings.push(args.join(" "));
  console.info = (...args) => infos.push(args.join(" "));
});

afterEach(() => {
  delete globalThis.sessionStorage;
  delete globalThis.window;
  console.warn = originalWarn;
  console.info = originalInfo;
  globalThis.document = originalDocument;
});

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

/**
 * A container binding `change` and `save`, with the server's XeniaCall
 * element inside it (unless `withCallElement: false`), its hook mounted
 * unless `withCallHook: false`. Each push is recorded with where it came
 * from; `outcome` decides how the server answers.
 */
function setup(t, { withCallElement = true, withCallHook = true } = {}) {
  const dom = new JSDOM(
    `<!doctype html><html><body>
      <div id="c" data-xenia-adapter="Chart" data-xenia-props="{}"
           data-xenia-events='{"change":"changed","save":"saved"}'
           data-xenia-crash="island_crashed">
        ${withCallElement ? '<span id="c-xenia-call" hidden data-xenia-call></span>' : ""}
      </div>
    </body></html>`,
  );
  globalThis.document = dom.window.document;
  t.after(() => dom.window.close());

  const container = dom.window.document.getElementById("c");
  const pushes = []; // [from, event, payload]
  const state = { outcome: () => Promise.resolve(null) };
  const pushFrom = (from) => (event, payload) => {
    pushes.push([from, event, payload]);
    return state.outcome(event);
  };

  const hook = { el: container, pushEvent: pushFrom("container") };
  const callEl = container.querySelector("[data-xenia-call]");
  const callHook = { el: callEl, pushEvent: pushFrom("call element") };
  const mountCallHook = () => hooks.XeniaCall.mounted.call(callHook);
  if (withCallElement && withCallHook) mountCallHook();

  const adapter = {
    mount: () => ({}),
    destroy() {},
    events: { change: { debounce: 300 }, save: {} },
    props: { kind: (_i, _v, ctx) => ctx.remount() },
  };

  return { hook, adapter, container, pushes, state, mountCallHook };
}

test("events are pushed from the XeniaCall element, never from the container", async (t) => {
  const { hook, adapter, pushes } = setup(t);
  const controller = new Controller(hook, adapter);
  await controller.mount();

  controller.ctx.emit("save", { value: 4 });

  assert.deepEqual(pushes, [["call element", "saved", { value: 4 }]]);
});

test("any payload goes the same way, a string or a list too", async (t) => {
  const { hook, adapter, pushes } = setup(t);
  const controller = new Controller(hook, adapter);
  await controller.mount();

  controller.ctx.emit("save", "just a string");
  controller.ctx.emit("save", [1, 2]);

  assert.deepEqual(pushes, [
    ["call element", "saved", "just a string"],
    ["call element", "saved", [1, 2]],
  ]);
});

test("events emitted during mount wait for the XeniaCall hook, in order, and a call goes after them", async (t) => {
  const { hook, adapter, pushes, mountCallHook } = setup(t, {
    withCallHook: false,
  });
  adapter.events.search = {};
  hook.el.setAttribute(
    "data-xenia-events",
    '{"change":"changed","save":"saved","search":"searched"}',
  );

  let calling;
  adapter.mount = (_el, _props, ctx) => {
    ctx.emit("save", { n: 1 });
    ctx.emit("save", { n: 2 });
    calling = ctx.call("search", { q: "a" });
    return {};
  };

  const controller = new Controller(hook, adapter);
  const mounting = controller.mount();
  assert.deepEqual(pushes, [], "nothing pushed from the container meanwhile");
  mountCallHook(); // LiveView mounts it in the same pass, just after the container's
  await mounting;
  await calling;

  assert.deepEqual(pushes, [
    ["call element", "saved", { n: 1 }],
    ["call element", "saved", { n: 2 }],
    ["call element", "searched", { q: "a" }],
  ]);
});

test("without a XeniaCall element (markup Xenia didn't render), the container's hook pushes", async (t) => {
  const { hook, adapter, pushes } = setup(t, { withCallElement: false });
  const controller = new Controller(hook, adapter);
  await controller.mount();

  controller.ctx.emit("save", { value: 4 });

  assert.deepEqual(pushes, [["container", "saved", { value: 4 }]]);
});

test("a XeniaCall element whose hook never mounts falls back to the container after a microtask", async (t) => {
  const { hook, adapter, pushes } = setup(t, { withCallHook: false });
  const controller = new Controller(hook, adapter);
  await controller.mount();

  controller.ctx.emit("save", { value: 4 });
  assert.deepEqual(pushes, []);
  await Promise.resolve();

  assert.deepEqual(pushes, [["container", "saved", { value: 4 }]]);
});

test("a shortcut and a crash report go the same way", async (t) => {
  const { hook, adapter, container, pushes } = setup(t);
  container.setAttribute("data-xenia-shortcuts", '{"alt+k":"save_file"}');
  const controller = new Controller(hook, adapter);
  await controller.mount();

  const KeyboardEvent = container.ownerDocument.defaultView.KeyboardEvent;
  controller.el.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "k",
      code: "KeyK",
      altKey: true,
      bubbles: true,
      cancelable: true,
    }),
  );
  controller.crash("command", new Error("boom"), () => {});

  assert.deepEqual(
    pushes.map(([from, event]) => [from, event]),
    [
      ["call element", "save_file"],
      ["call element", "island_crashed"],
    ],
  );
});

test("the container's destroy still flushes from the XeniaCall element, whose hook LiveView destroyed first", async (t) => {
  const { hook, adapter, pushes } = setup(t);
  const controller = new Controller(hook, adapter);
  await controller.mount();

  controller.ctx.emit("change", { value: "typed" }); // debounced
  hooks.XeniaCall.destroyed?.call({
    el: hook.el.querySelector("[data-xenia-call]"),
  });
  controller.flushEvents(); // what destroy does while the view is connected

  assert.deepEqual(pushes, [["call element", "changed", { value: "typed" }]]);
});

// --- Category 3: an event the server never acknowledged --------------------

test("with debugging off, a rejected event is never reported, and never unhandled", async (t) => {
  const { hook, adapter, state } = setup(t);
  state.outcome = () =>
    Promise.reject(new Error("Failed to push hook event: push timeout"));
  const controller = new Controller(hook, adapter);
  await controller.mount();

  controller.ctx.emit("save", {});
  await tick();

  assert.deepEqual([...warnings, ...infos], []);
});

test("with debugging on, an event the server didn't acknowledge is a warning, once per island and event", async (t) => {
  setDebug(true);
  const { hook, adapter, state } = setup(t);
  state.outcome = () =>
    Promise.reject(
      new Error(
        'Failed to push hook event: failed with reason: {"reason":"crash"}',
      ),
    );
  const controller = new Controller(hook, adapter);
  await controller.mount();

  controller.ctx.emit("save", {});
  controller.ctx.emit("save", {});
  await tick();

  assert.equal(warnings.length, 1);
  assert.match(
    warnings[0],
    /^\[Xenia\] unacknowledged event: island "c" \(adapter "Chart"\) sent "save" \(sent as "saved"\), but the server never acknowledged it/,
  );
  assert.match(warnings[0], /no handle_event clause for "saved"/);
  assert.deepEqual(infos, []);
});

test("an event dropped while disconnected is info, not a warning", async (t) => {
  setDebug(true);
  const { hook, adapter, state } = setup(t);
  state.outcome = () =>
    Promise.reject(
      new Error("unable to push hook event. LiveView not connected"),
    );
  const controller = new Controller(hook, adapter);
  await controller.mount();

  controller.ctx.emit("save", {});
  await tick();

  assert.deepEqual(warnings, []);
  assert.equal(infos.length, 1);
  assert.match(
    infos[0],
    /couldn't send "save" \(sent as "saved"\): its LiveView wasn't connected/,
  );
});

test("a disconnect reports an event still waiting at once, and its later rejection adds nothing", async (t) => {
  setDebug(true);
  const { hook, adapter, state } = setup(t);
  let fail;
  state.outcome = () => new Promise((_resolve, reject) => (fail = reject));
  const controller = new Controller(hook, adapter);
  await controller.mount();

  controller.ctx.emit("save", {});
  await tick();
  controller.noteDisconnected(); // adapterHook's disconnected()

  assert.equal(warnings.length, 1);
  assert.match(
    warnings[0],
    /its LiveView disconnected or crashed before replying/,
  );

  fail(new Error("Failed to push hook event: push timeout"));
  await tick();
  assert.equal(warnings.length, 1);
});

test("an acknowledged event isn't in flight any more, so a disconnect reports nothing", async (t) => {
  setDebug(true);
  const { hook, adapter } = setup(t);
  const controller = new Controller(hook, adapter);
  await controller.mount();

  controller.ctx.emit("save", {});
  await tick();
  controller.noteDisconnected();

  assert.deepEqual(warnings, []);
});

test("a rejection after the island is gone is no news", async (t) => {
  setDebug(true);
  const { hook, adapter, state } = setup(t);
  let fail;
  state.outcome = () => new Promise((_resolve, reject) => (fail = reject));
  const controller = new Controller(hook, adapter);
  await controller.mount();

  controller.ctx.emit("save", {});
  controller.destroy();
  fail(new Error("Failed to push hook event: push timeout"));
  await tick();

  assert.deepEqual(warnings, []);
});

test("LiveView's disconnected() on the island's hook is what reports an event still waiting", async (t) => {
  setDebug(true);
  const { hook, adapter, state } = setup(t);
  state.outcome = () => new Promise(() => {}); // the reply never comes
  Object.assign(hook, { handleEvent: (name) => name, removeHandleEvent() {} });

  const hookObject = adapterHook(adapter, "Chart");
  hookObject.mounted.call(hook);
  await tick();
  hook._xeniaController.ctx.emit("save", {});
  await tick();

  hookObject.disconnected.call(hook);

  assert.equal(warnings.length, 1);
  assert.match(
    warnings[0],
    /sent "save" \(sent as "saved"\), but the server never acknowledged it \(its LiveView disconnected or crashed before replying\)/,
  );
});
