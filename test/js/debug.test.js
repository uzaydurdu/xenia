// Xenia's debug switch (the lifecycle guard, Stage B, piece 1):
// setDebug(true | "trace" | false), kept in sessionStorage as "xenia:debug",
// and debugLevel(), which every diagnostic checks. Unset, it follows
// LiveView's own debug setting (`liveSocket.isDebugEnabled()`).

import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";

import { setDebug, debugLevel } from "../../assets/core/debug.js";

// -----------------------------------------------------------------------------
// A browser tab, as far as the switch can see one: sessionStorage, and
// `window.liveSocket` with LiveView's debug flag. Node has neither.
// -----------------------------------------------------------------------------

/** A sessionStorage that keeps text, as the real one does. */
function fakeStorage() {
  const items = new Map();
  return {
    items,
    getItem: (key) => (items.has(key) ? items.get(key) : null),
    setItem: (key, value) => items.set(key, String(value)),
    removeItem: (key) => items.delete(key),
  };
}

/** sessionStorage that throws, like a sandboxed iframe's. */
const blockedStorage = {
  getItem() {
    throw new DOMException("The operation is insecure.", "SecurityError");
  },
  setItem() {
    throw new DOMException("The operation is insecure.", "SecurityError");
  },
};

let storage;
let liveViewDebug;
let warnings;
const originalWarn = console.warn;

function setGlobal(name, value) {
  Object.defineProperty(globalThis, name, {
    value,
    configurable: true,
    writable: true,
  });
}

beforeEach(() => {
  storage = fakeStorage();
  liveViewDebug = false;
  setGlobal("sessionStorage", storage);
  setGlobal("window", {
    liveSocket: { isDebugEnabled: () => liveViewDebug },
  });
  warnings = [];
  console.warn = (...args) => warnings.push(args);
});

afterEach(() => {
  delete globalThis.sessionStorage;
  delete globalThis.window;
  console.warn = originalWarn;
});

// -----------------------------------------------------------------------------
// UNSET: FOLLOW LIVEVIEW
// -----------------------------------------------------------------------------

test("off by default", () => {
  assert.equal(debugLevel(), false);
});

test("unset, it follows LiveView's debug setting", () => {
  liveViewDebug = true;
  assert.equal(debugLevel(), true);
});

test("LiveView's setting is read on every check, so no reload is needed", () => {
  assert.equal(debugLevel(), false);
  liveViewDebug = true; // liveSocket.enableDebug() in the console
  assert.equal(debugLevel(), true);
  liveViewDebug = false; // liveSocket.disableDebug()
  assert.equal(debugLevel(), false);
});

test("no liveSocket on window means off", () => {
  delete globalThis.window;
  assert.equal(debugLevel(), false);

  setGlobal("window", {});
  assert.equal(debugLevel(), false);
});

// -----------------------------------------------------------------------------
// SET: XENIA'S LEVEL WINS
// -----------------------------------------------------------------------------

test("setDebug(true) turns the problem reports on, with LiveView's off", () => {
  setDebug(true);
  assert.equal(debugLevel(), true);
});

test('setDebug("trace") gives the trace level', () => {
  setDebug("trace");
  assert.equal(debugLevel(), "trace");
});

test("setDebug(false) wins over LiveView's debugging", () => {
  liveViewDebug = true;
  setDebug(false);
  assert.equal(debugLevel(), false);
});

test("the level is kept in sessionStorage as text, under xenia:debug", () => {
  setDebug(true);
  assert.equal(storage.items.get("xenia:debug"), "true");
  setDebug("trace");
  assert.equal(storage.items.get("xenia:debug"), "trace");
  setDebug(false);
  assert.equal(storage.items.get("xenia:debug"), "false");
});

test("the console's sessionStorage.setItem works the same, at once", () => {
  storage.setItem("xenia:debug", "trace");
  assert.equal(debugLevel(), "trace");
});

test("removing the key follows LiveView again", () => {
  liveViewDebug = true;
  setDebug(false);
  assert.equal(debugLevel(), false);

  storage.removeItem("xenia:debug");
  assert.equal(debugLevel(), true);
});

// -----------------------------------------------------------------------------
// MISTAKES
// -----------------------------------------------------------------------------

test("anything but true, \"trace\" or false warns and changes nothing", () => {
  setDebug("trace");

  for (const wrong of ["verbose", "true", 1, null, undefined, {}]) {
    setDebug(wrong);
  }

  assert.equal(warnings.length, 6);
  assert.match(String(warnings[0][0]), /setDebug/);
  assert.equal(debugLevel(), "trace");
  assert.equal(storage.items.get("xenia:debug"), "trace");
});

test("text Xenia doesn't know (a typo in the console) follows LiveView", () => {
  storage.setItem("xenia:debug", "verbose");
  assert.equal(debugLevel(), false);

  liveViewDebug = true;
  assert.equal(debugLevel(), true);
});

test("blocked storage: nothing throws, and LiveView's setting applies", () => {
  setGlobal("sessionStorage", blockedStorage);
  liveViewDebug = true;

  assert.doesNotThrow(() => setDebug("trace"));
  assert.equal(warnings.length, 1);
  assert.equal(debugLevel(), true);
});

test("no sessionStorage at all: nothing throws", () => {
  delete globalThis.sessionStorage;

  assert.doesNotThrow(() => setDebug(true));
  assert.equal(debugLevel(), false);
});

test("a liveSocket that throws reads as off, and nothing throws", () => {
  setGlobal("window", {
    liveSocket: {
      isDebugEnabled() {
        throw new Error("storage blocked");
      },
    },
  });

  assert.equal(debugLevel(), false);
});
