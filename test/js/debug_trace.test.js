// The "trace" level (the lifecycle guard, Stage B, piece 3): one line per
// event and call between an island and the server, with the payload's
// shape but never its values, and `xenia:<id>:<step>` measures in the
// browser's Performance panel. Nothing of it at `true` or `false`.

import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";

import { Controller } from "../../assets/core/controller.js";
import { setDebug, shapeOf } from "../../assets/core/debug.js";

// -----------------------------------------------------------------------------
// A tab with the switch, a console that records, and an island.
// -----------------------------------------------------------------------------

let lines;
const originalLog = console.log;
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
  lines = [];
  console.log = (...args) => lines.push(args.join(" "));
  performance.clearMeasures();
});

afterEach(() => {
  delete globalThis.sessionStorage;
  delete globalThis.window;
  console.log = originalLog;
  globalThis.document = originalDocument;
});

const traces = () => lines.filter((line) => line.startsWith("[Xenia] trace:"));
const measures = () =>
  performance.getEntriesByType("measure").map((entry) => entry.name);

/**
 * An island "sales" whose page binds `change` (debounced 50 ms), `click`
 * and `search`, and whose adapter has a `highlight` command and a `data`
 * prop handler.
 */
async function island(t, { reply } = {}) {
  const dom = new JSDOM(
    `<div id="sales" data-xenia-adapter="Chart" data-xenia-props='{"data":[1,2]}'` +
      ` data-xenia-events='{"change":"chart_changed","click":"bar_clicked","search":"search_countries"}'></div>`,
  );
  globalThis.document = dom.window.document;
  t.after(() => dom.window.close());

  const pushes = [];
  const container = dom.window.document.getElementById("sales");
  const hook = {
    el: container,
    pushEvent: (event, payload) => {
      pushes.push([event, payload]);
      return reply ? reply(event, payload) : undefined;
    },
  };
  const adapter = {
    mount: () => ({ highlighted: [] }),
    events: { change: { debounce: 50 }, click: {}, search: {} },
    props: { data() {} },
    commands: {
      highlight(instance, { index }) {
        instance.highlighted.push(index);
      },
    },
  };

  const controller = new Controller(hook, adapter);
  await controller.mount();
  return { controller, ctx: controller.ctx, container, pushes };
}

// -----------------------------------------------------------------------------
// shapeOf
// -----------------------------------------------------------------------------

test("shapeOf gives keys and types, one level deep, never values", () => {
  assert.equal(
    shapeOf({ value: "secret", rows: [1, 2], at: null, n: 3, more: { a: 1 } }),
    "{value: string, rows: array(2), at: null, n: number, more: object}",
  );
  assert.equal(shapeOf({}), "{}");
  assert.equal(shapeOf("secret"), "string");
  assert.equal(shapeOf([1, 2, 3]), "array(3)");
  assert.equal(shapeOf(null), "null");
  assert.equal(shapeOf(undefined), "undefined");
});

test("shapeOf shows at most 8 keys, and says how many it left out", () => {
  const many = Object.fromEntries([...Array(11)].map((_, i) => [`k${i}`, i]));
  assert.match(shapeOf(many), /k7: number, … 3 more\}$/);
});

// -----------------------------------------------------------------------------
// ONLY AT "trace"
// -----------------------------------------------------------------------------

test("off, nothing is traced or measured", async (t) => {
  const { ctx, controller } = await island(t);

  ctx.emit("click", { index: 2 });
  controller.command("highlight", { index: 1 });

  assert.deepEqual(traces(), []);
  assert.deepEqual(measures(), []);
});

test("at true, problem reports only: no trace lines and no measures", async (t) => {
  setDebug(true);
  const { ctx, controller } = await island(t);

  ctx.emit("click", { index: 2 });
  controller.command("highlight", { index: 1 });

  assert.deepEqual(traces(), []);
  assert.deepEqual(measures(), []);
});

// -----------------------------------------------------------------------------
// EVENTS
// -----------------------------------------------------------------------------

// One line per event once the server has answered (one transport, 0.3.0),
// as for a call.
const settled = () => new Promise((resolve) => setImmediate(resolve));
const ACK = ": acknowledged after \\d+ ms$";

test("an event: the adapter's name, the Phoenix event, the payload's shape, and its acknowledgement", async (t) => {
  setDebug("trace");
  const { ctx, pushes } = await island(t);

  ctx.emit("click", { index: 2, label: "secret" });
  assert.deepEqual(traces(), [], "printed once the server answers");
  await settled();

  assert.equal(traces().length, 1);
  assert.match(
    traces()[0],
    new RegExp(
      '^\\[Xenia\\] trace: island "sales" \\(adapter "Chart"\\) sent "click" as "bar_clicked" \\{index: number, label: string\\}' +
        ACK,
    ),
  );
  assert.equal(pushes.length, 1, "still sent");
  assert.ok(
    measures().includes("xenia:sales:event:click"),
    "the round trip is measured",
  );
});

test("an event the server didn't acknowledge: rejected, with LiveView's reason", async (t) => {
  setDebug("trace");
  const { ctx } = await island(t, {
    reply: () =>
      Promise.reject(new Error("Failed to push hook event: push timeout")),
  });

  ctx.emit("click", { index: 2 });
  await settled();

  assert.equal(traces().length, 1);
  assert.match(
    traces()[0],
    /sent "click" as "bar_clicked" \{index: number\}: rejected \(Failed to push hook event: push timeout\) after \d+ ms$/,
  );
});

test("a value never appears in a trace line", async (t) => {
  setDebug("trace");
  const { ctx } = await island(t, { reply: () => ({ token: "hunter2" }) });

  ctx.emit("click", { password: "hunter2" });
  await ctx.call("search", { query: "hunter2" });
  await settled();

  assert.equal(traces().length, 2);
  for (const line of traces()) assert.doesNotMatch(line, /hunter2/);
});

test("a debounced event: one line when it's sent, counting the emits it replaced", async (t) => {
  setDebug("trace");
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { ctx, pushes } = await island(t);

  ctx.emit("change", { value: "a" });
  ctx.emit("change", { value: "ab" });
  ctx.emit("change", { value: "abc" });
  assert.deepEqual(traces(), [], "nothing until it's sent");

  t.mock.timers.tick(50);
  await settled();

  assert.equal(traces().length, 1);
  assert.match(
    traces()[0],
    new RegExp(
      'sent "change" as "chart_changed" \\{value: string\\}, after a 50 ms debounce, which replaced 2 earlier emits' +
        ACK,
    ),
  );
  assert.deepEqual(pushes, [["chart_changed", { value: "abc" }]]);
});

test("a debounced event flushed early (navigation, a remount) says so", async (t) => {
  setDebug("trace");
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { ctx, controller } = await island(t);

  ctx.emit("change", { value: "a" });
  controller.flushEvents();
  await settled();

  assert.equal(traces().length, 1);
  assert.match(
    traces()[0],
    new RegExp(
      'sent "change" as "chart_changed" \\{value: string\\}, early: flushed before its 50 ms debounce ended' +
        ACK,
    ),
  );
});

test("a keyboard shortcut's event names the shortcut", async (t) => {
  setDebug("trace");
  const { controller, container, pushes } = await island(t);
  container.setAttribute("data-xenia-shortcuts", '{"ctrl+s":"save"}');

  const window = container.ownerDocument.defaultView;
  controller.el.dispatchEvent(
    new window.KeyboardEvent("keydown", {
      key: "s",
      code: "KeyS",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    }),
  );

  assert.deepEqual(pushes, [["save", { shortcut: "ctrl+s" }]]);
  await settled();
  assert.equal(traces().length, 1);
  assert.match(
    traces()[0],
    new RegExp(
      '^\\[Xenia\\] trace: island "sales" \\(adapter "Chart"\\) sent shortcut "ctrl\\+s" as "save" \\{shortcut: string\\}' +
        ACK,
    ),
  );
});

test("an on_crash report is traced as the island's crash", async (t) => {
  setDebug("trace");
  const { controller, container } = await island(t);
  container.setAttribute("data-xenia-crash", "island_crashed");

  controller.reportCrash("command", new Error("boom"));
  await settled();

  assert.equal(traces().length, 1);
  assert.match(
    traces()[0],
    new RegExp('sent its crash \\(command\\) as "island_crashed"' + ACK),
  );
});

// -----------------------------------------------------------------------------
// CALLS
// -----------------------------------------------------------------------------

test("a call: the request's shape, the reply's shape, and how long it took", async (t) => {
  setDebug("trace");
  const { ctx } = await island(t, {
    reply: async () => ({ options: ["Andorra", "Angola"] }),
  });

  const reply = await ctx.call("search", { query: "an" });

  assert.deepEqual(reply, { options: ["Andorra", "Angola"] });
  assert.equal(traces().length, 1);
  assert.match(
    traces()[0],
    /call "search" as "search_countries" \{query: string\}: replied \{options: array\(2\)\} after \d+ ms$/,
  );
  assert.ok(measures().includes("xenia:sales:call:search"));
});

test("a call the server's contract refused: the fields, not their messages", async (t) => {
  setDebug("trace");
  const { ctx } = await island(t, {
    reply: async () => ({
      xenia_refused: { day: "is invalid", room: "is not one of the rooms" },
    }),
  });

  await assert.rejects(ctx.call("search", { query: "x" }), /refused/);

  assert.equal(traces().length, 1);
  assert.match(traces()[0], /: refused: day, room after \d+ ms$/);
});

test("a call LiveView rejected: the reason, and it still rejects", async (t) => {
  setDebug("trace");
  const { ctx } = await island(t, {
    reply: async () => {
      throw new Error("LiveView not connected");
    },
  });

  await assert.rejects(ctx.call("search", { query: "x" }), /not connected/);

  assert.equal(traces().length, 1);
  assert.match(
    traces()[0],
    /: rejected \(LiveView not connected\) after \d+ ms$/,
  );
});

// -----------------------------------------------------------------------------
// COMMANDS AND MEASURES
// -----------------------------------------------------------------------------

test("a command: a line before it runs, and a measure", async (t) => {
  setDebug("trace");
  const { controller } = await island(t);
  performance.clearMeasures(); // the mount's

  controller.command("highlight", { index: 1 });

  assert.deepEqual(traces(), [
    '[Xenia] trace: island "sales" (adapter "Chart") received command "highlight" {index: number}',
  ]);
  assert.deepEqual(measures(), ["xenia:sales:command:highlight"]);
});

test("measures: the mount, and an update named after the props it applied", async (t) => {
  setDebug("trace");
  const { controller, container } = await island(t);

  assert.deepEqual(measures(), ["xenia:sales:mount"]);

  container.setAttribute(
    "data-xenia-props",
    JSON.stringify({ data: [1, 2, 3] }),
  );
  controller.update();

  assert.deepEqual(measures(), [
    "xenia:sales:mount",
    "xenia:sales:update:data",
  ]);
});

test("an update that changed no prop isn't measured", async (t) => {
  setDebug("trace");
  const { controller } = await island(t);
  performance.clearMeasures();

  controller.update();

  assert.deepEqual(measures(), []);
});
