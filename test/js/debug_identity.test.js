// Category 5, identity change (the lifecycle guard, Stage B, piece 4): an
// island destroyed and mounted again in one LiveView patch, where an update
// was probably meant, most often because its id changes on every render.
// Reports only, with debugging on; Xenia never rewrites an id or remounts.
// Also LiveView's own duplicate-id diagnostic, with the islands named.
//
// A "patch" here is what LiveView does in one: mounted() for the new
// element and destroyed() for the old one, synchronously, before any
// microtask (CLAUDE.md §6 "Lifecycle integrity").

import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";

import { adapterHook } from "../../assets/core/controller.js";
import { setDebug } from "../../assets/core/debug.js";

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

// Identity reports print as info (a new id is often intended); duplicate
// ids, which never are, as a warning.
const reports = () => infos.filter((line) => line.includes("identity change"));
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

/** A page: `#slot` and `#other` parents, and LiveView's hooks for islands. */
function page(t) {
  const dom = new JSDOM(
    `<!doctype html><body><div id="slot"></div><div id="other"></div></body>`,
  );
  globalThis.document = dom.window.document;
  setGlobal("window", dom.window);
  t.after(() => dom.window.close());

  const mounts = [];
  const adapters = {};
  const adapterFor = (name) =>
    (adapters[name] ??= adapterHook(
      {
        mount: (el) => {
          mounts.push(el.parentElement.id); // the island's container
          return {};
        },
        destroy() {},
      },
      name,
    ));

  /** Adds an island and runs its hook's mounted(), as LiveView would. */
  function mount(id, { parent = "slot", adapter = "Chart" } = {}) {
    const el = dom.window.document.createElement("div");
    el.id = id;
    el.setAttribute("data-xenia-adapter", adapter);
    el.setAttribute("data-xenia-props", "{}");
    dom.window.document.getElementById(parent).append(el);

    const hook = {
      ...adapterFor(adapter),
      el,
      handleEvent: (name, callback) => ({ name, callback }),
      removeHandleEvent() {},
    };
    hook.mounted();
    return hook;
  }

  /** Removes an island and runs its hook's destroyed(), as LiveView would. */
  function destroy(hook) {
    hook.el.remove();
    hook.destroyed();
  }

  return { dom, mount, destroy, mounts };
}

// -----------------------------------------------------------------------------
// ONE ISLAND REPLACED BY ANOTHER IN ONE PATCH
// -----------------------------------------------------------------------------

test("with debugging off, a replaced island is not reported", async (t) => {
  const { mount, destroy } = page(t);
  const old = mount("chart-1");
  await settle();

  mount("chart-2");
  destroy(old);
  await settle();

  assert.deepEqual(warnings, []);
  assert.deepEqual(infos, []);
});

test("a new id where the old one left, in one patch, is reported", async (t) => {
  setDebug(true);
  const { mount, destroy } = page(t);
  const old = mount("chart-1");
  await settle();

  mount("chart-2"); // LiveView mounts the new root first,
  destroy(old); //     then destroys the old one, in the same patch
  await settle();

  assert.equal(reports().length, 1);
  const report = reports()[0];
  assert.match(
    report,
    /^\[Xenia\] identity change: island "chart-2" \(adapter "Chart"\)/,
  );
  assert.match(report, /was mounted where island "chart-1" was destroyed/);
  assert.match(report, /adapter started over/);
  assert.match(report, /its id changed from "chart-1" to "chart-2"/);
  assert.match(report, /it's intended/);
  // Often intended (paging through records, tabs), so not a warning.
  assert.deepEqual(warnings, []);
});

test("the same id destroyed and mounted again says the element was rebuilt", async (t) => {
  setDebug(true);
  const { mount, destroy } = page(t);
  const old = mount("chart");
  await settle();

  destroy(old);
  mount("chart");
  await settle();

  assert.equal(reports().length, 1);
  assert.match(
    reports()[0],
    /was destroyed and mounted again in one LiveView update/,
  );
  assert.match(reports()[0], /element around it was rebuilt/);
});

test("Xenia only reports: the new island keeps its id and mounts once", async (t) => {
  setDebug(true);
  const { mount, destroy, mounts } = page(t);
  const old = mount("chart-1");
  await settle();
  mounts.length = 0;

  const fresh = mount("chart-2");
  destroy(old);
  await settle();

  assert.equal(fresh.el.id, "chart-2");
  assert.deepEqual(mounts, ["chart-2"], "one mount, the new island's own");
});

// -----------------------------------------------------------------------------
// WHAT STAYS QUIET
// -----------------------------------------------------------------------------

test("neighbours of the same adapter that stay don't matter", async (t) => {
  setDebug(true);
  const { mount, destroy } = page(t);
  mount("stable");
  mount("victim");
  const old = mount("unstable-1");
  await settle();

  mount("unstable-2");
  destroy(old);
  await settle();

  assert.equal(reports().length, 1);
  assert.match(reports()[0], /"unstable-1" to "unstable-2"/);
});

test("a list growing or shrinking is quiet", async (t) => {
  setDebug(true);
  const { mount, destroy } = page(t);
  const first = mount("row-1");
  await settle();

  mount("row-2");
  mount("row-3");
  await settle();
  destroy(first);
  await settle();

  assert.deepEqual(reports(), []);
});

test("two leaving and two arriving at once is quiet", async (t) => {
  setDebug(true);
  const { mount, destroy } = page(t);
  const a = mount("a");
  const b = mount("b");
  await settle();

  mount("c");
  mount("d");
  destroy(a);
  destroy(b);
  await settle();

  assert.deepEqual(reports(), []);
});

test("a different adapter arriving, or another parent, is quiet", async (t) => {
  setDebug(true);
  const { mount, destroy } = page(t);
  const chart = mount("chart");
  const map = mount("map", { adapter: "Map" });
  await settle();

  mount("editor", { adapter: "Monaco" }); // same parent, another adapter
  destroy(chart);
  await settle();

  mount("map-2", { parent: "other", adapter: "Map" }); // another parent
  destroy(map);
  await settle();

  assert.deepEqual(reports(), []);
});

test("a destroy and a mount in different patches (a navigation) are quiet", async (t) => {
  setDebug(true);
  const { mount, destroy } = page(t);
  const old = mount("chart-1");
  await settle();

  destroy(old);
  await settle(); // LiveView destroys at navigation start, mounts later
  mount("chart-2");
  await settle();

  assert.deepEqual(reports(), []);
});

// -----------------------------------------------------------------------------
// AN ID THAT CHANGES ON EVERY RENDER
// -----------------------------------------------------------------------------

test("a new id in 3 updates in a row: reported once more, as an id that changes every render", async (t) => {
  setDebug(true);
  const { mount, destroy } = page(t);
  let current = mount("unstable-0");
  await settle();

  for (let render = 1; render <= 6; render++) {
    const next = mount(`unstable-${render}`);
    destroy(current);
    current = next;
    await settle();
  }

  assert.equal(
    reports().length,
    2,
    "the first swap, then the pattern, once each",
  );
  assert.match(reports()[1], /has had a new id in each of the last 3 updates/);
  assert.match(reports()[1], /"unstable-1", "unstable-2", "unstable-3"/);
  assert.match(reports()[1], /changes on every render/);
});

test("tabs going back and forth between two islands never look like a changing id", async (t) => {
  setDebug(true);
  const { mount, destroy } = page(t);
  let current = mount("tab-a");
  await settle();

  for (let click = 1; click <= 8; click++) {
    const next = mount(click % 2 ? "tab-b" : "tab-a");
    destroy(current);
    current = next;
    await settle();
  }

  assert.equal(reports().length, 1, "only the first swap");
});

// -----------------------------------------------------------------------------
// LIVEVIEW'S DUPLICATE-ID DIAGNOSTIC
// -----------------------------------------------------------------------------

function duplicateId(dom, id, elements, code = "dom.duplicate-id") {
  dom.window.dispatchEvent(
    new dom.window.CustomEvent("phx:live-view:diagnostic", {
      detail: { version: 1, level: "error", code, metadata: { id, elements } },
    }),
  );
}

test("LiveView's duplicate-id report gets the islands named", async (t) => {
  setDebug(true);
  const { dom, mount } = page(t);
  const first = mount("sales");
  const second = mount("sales", { parent: "other", adapter: "Map" });
  await settle();
  warnings.length = 0;

  duplicateId(dom, "sales", [first.el, second.el]);

  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /Multiple IDs detected: sales/);
  assert.match(
    warnings[0],
    /island "sales" \(adapter "Chart"\) and island "sales" \(adapter "Map"\)/,
  );
  assert.match(warnings[0], /Commands sent to "sales" reach every island/);
});

test("a duplicate id on plain elements, another code, or debugging off: nothing", async (t) => {
  const { dom, mount } = page(t);
  const island = mount("sales");
  await settle();
  const plain = dom.window.document.createElement("p");

  duplicateId(dom, "sales", [island.el, plain]); // debugging off
  setDebug(true);
  duplicateId(dom, "x", [plain, plain]);
  duplicateId(dom, "sales", [island.el], "dom.invalid-stream");

  assert.deepEqual(warnings, []);
});

test("the listener is added once per window, however many islands", async (t) => {
  setDebug(true);
  const { dom, mount } = page(t);
  const a = mount("a");
  mount("b");
  mount("c");
  await settle();
  warnings.length = 0;

  duplicateId(dom, "a", [a.el, a.el]);

  assert.equal(warnings.length, 1);
});
