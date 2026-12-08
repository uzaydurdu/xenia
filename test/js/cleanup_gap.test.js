/**
 * Category 6, cleanup gap (the lifecycle guard, Stage D, 0.3.0).
 *
 * LiveView calls a hook's destroyed() only when a patch discards its
 * element, or when the view goes. An island that JavaScript outside
 * LiveView removed used to keep its library running until the next
 * navigation. Now a microtask after LiveView's `phx:update` (every patch)
 * releases it, through the same teardown as destroyed(), exactly once.
 */

import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";

import { adapterHook } from "../../assets/core/controller.js";
import { setDebug } from "../../assets/core/debug.js";

let warnings;
const originalWarn = console.warn;
const original = {};

function setGlobal(name, value) {
  Object.defineProperty(globalThis, name, {
    value,
    configurable: true,
    writable: true,
  });
}

beforeEach(() => {
  const items = new Map();
  original.sessionStorage = globalThis.sessionStorage;
  setGlobal("sessionStorage", {
    getItem: (key) => (items.has(key) ? items.get(key) : null),
    setItem: (key, value) => items.set(key, String(value)),
    removeItem: (key) => items.delete(key),
  });
  warnings = [];
  console.warn = (...args) => warnings.push(args.join(" "));
});

afterEach(() => {
  setGlobal("sessionStorage", original.sessionStorage);
  console.warn = originalWarn;
});

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

/** A page with two islands, each with a fake LiveView hook. */
function page(t) {
  const dom = new JSDOM(`<!doctype html><html><body>
    <main id="main">
      <div id="victim" data-xenia-adapter="Probe" data-xenia-props="{}"></div>
      <div id="stable" data-xenia-adapter="Probe" data-xenia-props="{}"></div>
    </main>
  </body></html>`);
  const doc = dom.window.document;

  const saved = { document: globalThis.document, window: globalThis.window };
  globalThis.document = doc;
  globalThis.window = dom.window;
  dom.window.liveSocket = { isDebugEnabled: () => false };
  t.after(() => {
    globalThis.document = saved.document;
    globalThis.window = saved.window;
    dom.window.close();
  });

  const log = [];
  const adapter = {
    mount: (el) => (
      log.push(`mount ${el.parentElement.id}`),
      { id: el.parentElement.id }
    ),
    destroy: (instance) => log.push(`destroy ${instance.id}`),
  };
  const hookObject = adapterHook(adapter, "Probe");
  const subscriptions = new Set();

  const start = async (id) => {
    const hook = {
      el: doc.getElementById(id),
      pushEvent() {},
      handleEvent: (name) => (subscriptions.add(name), name),
      removeHandleEvent: (name) => subscriptions.delete(name),
    };
    hookObject.mounted.call(hook);
    await settle();
    return hook;
  };

  // What LiveView does after every patch, before its hooks' callbacks.
  const patch = () => doc.dispatchEvent(new dom.window.Event("phx:update"));

  return { doc, log, hookObject, start, patch, subscriptions };
}

test("an island removed by outside JavaScript is destroyed once the next patch settles", async (t) => {
  const { doc, log, start, patch, subscriptions } = page(t);
  await start("victim");
  await start("stable");

  doc.getElementById("victim").remove();
  assert.deepEqual(
    log,
    ["mount victim", "mount stable"],
    "nothing until a patch",
  );

  patch();
  await settle();

  assert.deepEqual(log, ["mount victim", "mount stable", "destroy victim"]);
  assert.deepEqual(
    [...subscriptions],
    ["xenia:command:stable"],
    "its commands are unsubscribed",
  );
});

test("LiveView's destroyed() later, at the navigation, destroys nothing twice", async (t) => {
  const { doc, log, hookObject, start, patch } = page(t);
  const victim = await start("victim");

  doc.getElementById("victim").remove();
  patch();
  await settle();
  hookObject.destroyed.call(victim);

  assert.deepEqual(log, ["mount victim", "destroy victim"]);
});

test("an island LiveView itself removed goes through destroyed() only", async (t) => {
  setDebug(true);
  const { doc, log, hookObject, start, patch } = page(t);
  const victim = await start("victim");

  // LiveView's order: the patch discards the element, dispatches
  // phx:update, then calls destroyed(), all in one go.
  doc.getElementById("victim").remove();
  patch();
  hookObject.destroyed.call(victim);
  await settle();

  assert.deepEqual(log, ["mount victim", "destroy victim"]);
  assert.deepEqual(warnings, []);
});

test("an island moved synchronously (a library re-parenting it) is kept", async (t) => {
  const { doc, log, start, patch } = page(t);
  await start("victim");

  const dialog = doc.createElement("dialog");
  doc.body.append(dialog);
  dialog.append(doc.getElementById("victim"));
  patch();
  await settle();

  assert.deepEqual(log, ["mount victim"]);
});

test("with debugging on, the release is reported as a cleanup gap; off, it is quiet", async (t) => {
  const { doc, start, patch } = page(t);
  await start("victim");
  await start("stable");

  doc.getElementById("stable").remove();
  patch();
  await settle();
  assert.deepEqual(warnings, [], "off");

  setDebug(true);
  doc.getElementById("victim").remove();
  patch();
  await settle();

  assert.equal(warnings.length, 1);
  assert.match(
    warnings[0],
    /^\[Xenia\] cleanup gap: island "victim" \(adapter "Probe"\) was removed from the page by JavaScript outside LiveView\./,
  );
});

test("several patches in one tick sweep once", async (t) => {
  const { doc, log, start, patch } = page(t);
  await start("victim");

  doc.getElementById("victim").remove();
  patch();
  patch();
  patch();
  await settle();

  assert.deepEqual(log, ["mount victim", "destroy victim"]);
});
