/**
 * Typed contracts in the browser (experimental, 0.3.0 step 4).
 *
 * - `ctx.contract`: the island's `data-xenia-contract`, parsed once per
 *   distinct text, frozen, shared by islands of one tag.
 * - A refused ctx.call: typed_event replies `{xenia_refused: {...}}` when
 *   its contract refuses the payload, and the call rejects with the reasons
 *   instead of resolving with them.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { Controller } from "../../assets/core/controller.js";

const BOOKING = JSON.stringify({
  day: { type: "date", required: true },
  room: { type: "enum", values: ["single", "double"] },
});

function setup(t, html) {
  const dom = new JSDOM(`<!doctype html><html><body>${html}</body></html>`);

  const original = globalThis.document;
  globalThis.document = dom.window.document;
  t.after(() => {
    globalThis.document = original;
    dom.window.close();
  });

  return dom.window.document;
}

const adapter = {
  events: { pick: {} },
  mount: (_el, _props, ctx) => ({ ctx }),
  destroy() {},
};

async function mounted(el, pushEvent = async () => null) {
  const controller = new Controller({ el, pushEvent }, adapter);
  await controller.mount();
  return controller.instance.ctx;
}

function island(id, contract) {
  const attr =
    contract === undefined ? "" : `data-xenia-contract='${contract}'`;
  return `<div id="${id}" data-xenia-props="{}" ${attr}
               data-xenia-events='{"pick":"booking_picked"}'></div>`;
}

test("ctx.contract is the island's contract, parsed once and shared by one tag's islands", async (t) => {
  const document = setup(t, island("a", BOOKING) + island("b", BOOKING));

  const a = await mounted(document.getElementById("a"));
  const b = await mounted(document.getElementById("b"));

  assert.deepEqual(a.contract.room.values, ["single", "double"]);
  assert.equal(a.contract.day.required, true);
  assert.equal(a.contract, b.contract, "one object for one text");
  assert.equal(a.contract, a.contract, "not parsed again on each read");
});

test("it's frozen, so an adapter can't change it for the other islands", async (t) => {
  const document = setup(t, island("a", BOOKING));
  const { contract } = await mounted(document.getElementById("a"));

  assert.ok(Object.isFrozen(contract));
  assert.ok(Object.isFrozen(contract.room.values));
  assert.throws(() => contract.room.values.push("suite"), TypeError);
});

test("without data-xenia-contract, ctx.contract is null", async (t) => {
  const document = setup(t, island("a"));
  const ctx = await mounted(document.getElementById("a"));

  assert.equal(ctx.contract, null);
});

test("a contract the server re-renders is read again", async (t) => {
  const document = setup(t, island("a", BOOKING));
  const el = document.getElementById("a");
  const ctx = await mounted(el);

  el.setAttribute(
    "data-xenia-contract",
    JSON.stringify({ guests: { type: "integer" } }),
  );

  assert.deepEqual(Object.keys(ctx.contract), ["guests"]);
});

test("an unreadable contract is warned about once, and reads as null", async (t) => {
  const document = setup(t, island("a", "[1, 2]") + island("b", "[1, 2]"));
  const warnings = [];
  t.mock.method(console, "warn", (...args) => warnings.push(args));

  const a = await mounted(document.getElementById("a"));
  const b = await mounted(document.getElementById("b"));

  assert.equal(a.contract, null);
  assert.equal(b.contract, null);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0][0], /\[Xenia\] Invalid contract/);
});

test("a refused call rejects, with the reasons in error.refused", async (t) => {
  const document = setup(t, island("a", BOOKING));
  const refused = { day: "can't be blank", room: "is invalid" };
  const ctx = await mounted(document.getElementById("a"), async () => ({
    xenia_refused: refused,
  }));

  await assert.rejects(ctx.call("pick", { room: "suite" }), (error) => {
    assert.equal(
      error.message,
      `[Xenia] call "pick" was refused by the server: day can't be blank, room is invalid`,
    );
    assert.deepEqual(error.refused, refused);
    return true;
  });
});

test("other replies resolve as before, null included", async (t) => {
  const document = setup(t, island("a", BOOKING) + island("b"));

  const a = await mounted(document.getElementById("a"), async () => ({
    rooms: ["single"],
  }));
  const b = await mounted(document.getElementById("b"), async () => null);

  assert.deepEqual(await a.call("pick", { day: "2026-11-07" }), {
    rooms: ["single"],
  });
  assert.equal(await b.call("pick", {}), null);
});
