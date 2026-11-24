// Problem reports (the lifecycle guard, Stage B). Piece 2: category 2,
// missing binding. An adapter emits an event the page didn't bind; Xenia
// drops it (CLAUDE.md §4), silently with debugging off, and with
// debugging on reports it once per island and event.

import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";

import { Controller } from "../../assets/core/controller.js";
import { setDebug } from "../../assets/core/debug.js";

// -----------------------------------------------------------------------------
// A tab: sessionStorage for the switch, window.liveSocket for LiveView's
// debug flag, and a console.warn and console.info that record.
// -----------------------------------------------------------------------------

let liveViewDebug;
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
  liveViewDebug = false;
  setGlobal("window", {
    liveSocket: { isDebugEnabled: () => liveViewDebug },
    // The controller listens for LiveView's navigation start on window.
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

/** Mounts an island whose page binds only `change`. */
async function island(t, { id = "sales", adapterName = "Chart" } = {}) {
  const dom = new JSDOM(
    `<div id="${id}" data-xenia-adapter="${adapterName}" data-xenia-props="{}"` +
      ` data-xenia-events='{"change":"chart_changed"}'></div>`,
  );
  globalThis.document = dom.window.document;
  t.after(() => dom.window.close());

  const pushes = [];
  const hook = {
    el: dom.window.document.getElementById(id),
    pushEvent: (event, payload) => pushes.push([event, payload]),
  };
  const adapter = {
    mount: () => ({}),
    events: { change: {}, click: {}, hover: {} },
  };

  const controller = new Controller(hook, adapter);
  await controller.mount();
  return { controller, ctx: controller.ctx, pushes };
}

// Printed with console.info: an unbound event is often intended.
const reports = () => infos.filter((w) => w.includes("missing binding"));

// -----------------------------------------------------------------------------
// OFF: SILENT, AS BEFORE
// -----------------------------------------------------------------------------

test("with debugging off, an unbound event is dropped silently", async (t) => {
  const { ctx, pushes } = await island(t);

  ctx.emit("click", { index: 2 });

  assert.deepEqual(warnings, []);
  assert.deepEqual(infos, []);
  assert.deepEqual(pushes, []);
});

test("setDebug(false) keeps it silent while LiveView's debugging is on", async (t) => {
  liveViewDebug = true;
  setDebug(false);
  const { ctx } = await island(t);

  ctx.emit("click", {});

  assert.deepEqual(reports(), []);
});

// -----------------------------------------------------------------------------
// ON: ONE REPORT PER ISLAND AND EVENT
// -----------------------------------------------------------------------------

test("with debugging on, it's reported in the spec's format, and still dropped", async (t) => {
  setDebug(true);
  const { ctx, pushes } = await island(t);

  ctx.emit("click", { index: 2 });

  assert.equal(reports().length, 1);
  assert.deepEqual(warnings, [], "an info, not a warning: often intended");
  const report = reports()[0];
  assert.match(report, /^\[Xenia\] missing binding: /, "the category first");
  assert.match(report, /island "sales" \(adapter "Chart"\)/, "which island");
  assert.match(report, /emitted "click"/, "what was observed");
  assert.match(report, /server never heard it/, "the effect");
  assert.match(report, /Possible causes:/, "causes, as possibilities");
  assert.match(report, /on_click="\.\.\."/, "the attribute to add");
  assert.match(report, /binds "change"/, "what the island does bind");
  assert.match(report, /it's intended/, "leaving it unbound is allowed");
  assert.deepEqual(pushes, [], "still not sent");
});

test("the trace level reports it too", async (t) => {
  setDebug("trace");
  const { ctx } = await island(t);

  ctx.emit("click", {});

  assert.equal(reports().length, 1);
});

test("unset, it follows LiveView's debugging", async (t) => {
  liveViewDebug = true;
  const { ctx } = await island(t);

  ctx.emit("click", {});

  assert.equal(reports().length, 1);
});

test("once per island and event, however often it's emitted", async (t) => {
  setDebug(true);
  const { ctx } = await island(t);

  for (let i = 0; i < 5; i++) ctx.emit("click", { i });
  ctx.emit("hover", {});
  ctx.emit("hover", {});

  assert.equal(reports().length, 2);
  assert.match(reports()[0], /"click"/);
  assert.match(reports()[1], /"hover"/);
});

test("each island reports its own", async (t) => {
  setDebug(true);
  const first = await island(t, { id: "a" });
  const second = await island(t, { id: "b" });

  first.ctx.emit("click", {});
  second.ctx.emit("click", {});

  assert.equal(reports().length, 2);
  assert.match(reports()[0], /island "a"/);
  assert.match(reports()[1], /island "b"/);
});

test("an emit while debugging was off doesn't use up the report", async (t) => {
  const { ctx } = await island(t);

  ctx.emit("click", {});
  assert.equal(reports().length, 0);

  setDebug(true);
  ctx.emit("click", {});
  assert.equal(reports().length, 1);
});

test("a bound event is sent and never reported", async (t) => {
  setDebug(true);
  const { ctx, pushes } = await island(t);

  ctx.emit("change", { value: 1 });

  assert.deepEqual(reports(), []);
  assert.deepEqual(pushes, [["chart_changed", { value: 1 }]]);
});

test("an undeclared event keeps its own warning, not this report", async (t) => {
  setDebug(true);
  const { ctx } = await island(t);

  ctx.emit("clik", {});

  assert.deepEqual(reports(), []);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /Undeclared event: "clik"/);
});
