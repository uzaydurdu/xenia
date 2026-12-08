/**
 * Props utility tests.
 *
 * Covers the three helpers that turn server-rendered props into adapter calls:
 * - jsonEqual(a, b):          deep equality for JSON-shaped values.
 * - changedKeys(prev, next):  which top-level props differ between two snapshots.
 * - decodeProps(el):          reads the props attributes from an element: the
 *                              JSON map, and one attribute per prop.
 *
 * decodeProps only calls `el.getAttribute()`, so these tests pass a plain
 * object with that one method instead of a real DOM element.
 *
 * Run with: node --test test/js/
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import {
  jsonEqual,
  changedKeys,
  decodeProps,
} from "../../assets/core/props.js";

// -----------------------------------------------------------------------------
// jsonEqual
// -----------------------------------------------------------------------------

/**
 * Objects with the same keys and values are equal regardless of key order,
 * since JSON object order carries no meaning.
 */
test("jsonEqual ignores object key order", () => {
  assert.equal(jsonEqual({ a: 1, b: 2 }, { b: 2, a: 1 }), true);
});

/**
 * Comparison is deep: a difference inside a nested array makes the
 * enclosing objects unequal.
 */
test("jsonEqual detects nested changes", () => {
  assert.equal(jsonEqual({ data: [1, 2] }, { data: [1, 3] }), false);
});

// -----------------------------------------------------------------------------
// changedKeys
// -----------------------------------------------------------------------------

/**
 * A key present in the previous props but missing from the next ones is
 * reported as changed, so the adapter is told to clear it.
 */
test("changedKeys detects removed keys", () => {
  assert.deepEqual(changedKeys({ a: 1, b: 2 }, { a: 1 }), ["b"]);
});

// -----------------------------------------------------------------------------
// decodeProps
// -----------------------------------------------------------------------------

/**
 * A valid JSON attribute is parsed into a plain object with the same values.
 */
test("decodeProps handles valid JSON attributes", () => {
  const el = {
    getAttribute: () => '{"value":0.5,"color":"green"}',
  };

  assert.deepEqual(decodeProps(el), { value: 0.5, color: "green" });
});

/**
 * A missing attribute (`getAttribute` returns `null`) yields empty props
 * instead of throwing, so a component without props can still mount.
 */
test("decodeProps returns empty props for missing attribute", () => {
  const el = {
    getAttribute: () => null,
  };

  assert.deepEqual(decodeProps(el), {});
});
// -----------------------------------------------------------------------------
// One attribute per prop (declared tags, 0.3.0)
// -----------------------------------------------------------------------------

function element(html) {
  return new JSDOM(`<!doctype html><body>${html}</body>`).window.document.body
    .firstElementChild;
}

test("decodeProps reads one data-xenia-prop-<name> attribute per prop, next to data-xenia-props", () => {
  const el = element(
    `<div data-xenia-props='{"theme":"dark"}' data-xenia-prop-type='"bar"' data-xenia-prop-row_id='"id"' data-xenia-prop-data='[1,2]' data-xenia-prop-empty='null'></div>`,
  );

  assert.deepEqual(decodeProps(el), {
    theme: "dark",
    type: "bar",
    row_id: "id",
    data: [1, 2],
    empty: null,
  });
});

test("an attribute whose text didn't change gives the same object, so it isn't parsed or compared again", () => {
  const el = element(
    `<div data-xenia-prop-type='"bar"' data-xenia-prop-data='[1,2,3]'></div>`,
  );
  const first = decodeProps(el);

  el.setAttribute("data-xenia-prop-type", '"line"');
  const second = decodeProps(el, first);

  assert.equal(
    second.data,
    first.data,
    "the same array: jsonEqual stops at a === b",
  );
  assert.deepEqual(changedKeys(first, second), ["type"]);
});

test("fresh (a mount) parses every attribute again, so a library's changes to the old objects don't carry over", () => {
  const el = element(`<div data-xenia-prop-data='[1,2,3]'></div>`);
  const first = decodeProps(el);
  first.data.push(99); // what Chart.js-like libraries do to the arrays they get

  const fresh = decodeProps(el, first, { fresh: true });

  assert.deepEqual(fresh.data, [1, 2, 3]);
  assert.notEqual(fresh.data, first.data);
});

test("a prop attribute that isn't JSON keeps the previous props, with a warning", (t) => {
  const warned = [];
  t.mock.method(console, "warn", (...args) => warned.push(args.join(" ")));
  const el = element(`<div data-xenia-prop-type='not json'></div>`);

  assert.deepEqual(decodeProps(el, { type: "bar" }), { type: "bar" });
  assert.match(warned[0], /Invalid props/);
});

test("a prop attribute that goes away is a missing key, as with data-xenia-props", () => {
  const el = element(
    `<div data-xenia-prop-type='"bar"' data-xenia-prop-label='"Sales"'></div>`,
  );
  const first = decodeProps(el);
  el.removeAttribute("data-xenia-prop-label");

  assert.deepEqual(changedKeys(first, decodeProps(el, first)), ["label"]);
});
