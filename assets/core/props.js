/** Where one attribute per prop puts each prop (declared tags, 0.3.0). */
const PROP_ATTRIBUTE = "data-xenia-prop-";

/**
 * The last parse of each props attribute, by element: `{ raw, value }`.
 * An attribute whose text didn't change gives the same value object again,
 * so it is neither parsed nor deep-compared (jsonEqual's `a === b`): with
 * one attribute per prop, a `type` change next to a 50,000-point `data`
 * parses and compares only `type`.
 */
const parsed = new WeakMap();

function parse(el, name, raw, fresh) {
  let cache = parsed.get(el);
  if (!cache) parsed.set(el, (cache = new Map()));

  const last = cache.get(name);
  if (!fresh && last?.raw === raw) return last.value;

  const value = JSON.parse(raw);
  cache.set(name, { raw, value });
  return value;
}

/**
 * The server's props for an island: the `data-xenia-props` object
 * (`<.xenia props={...}>`), plus one `data-xenia-prop-<name>` attribute per
 * prop (declared tags render those, so LiveView sends only the props that
 * changed). Unreadable props keep `prev`, with a warning.
 *
 * `fresh` parses every attribute again, for a mount: a library may have
 * changed the objects it was given (Chart.js patches its data arrays), and a
 * new instance must start from the server's values.
 *
 * @param {Element} el
 * @param {object} [prev]
 * @param {{ fresh?: boolean }} [options]
 */
export function decodeProps(el, prev = {}, { fresh = false } = {}) {
  try {
    let props = {};

    const raw = el.getAttribute("data-xenia-props");
    if (raw !== null) {
      const value = parse(el, "data-xenia-props", raw, fresh);
      if (value === null || typeof value !== "object" || Array.isArray(value)) {
        throw new TypeError("Expected a JSON object");
      }
      props = { ...value };
    }

    for (const { name, value } of el.attributes ?? []) {
      if (name.startsWith(PROP_ATTRIBUTE)) {
        props[name.slice(PROP_ATTRIBUTE.length)] = parse(
          el,
          name,
          value,
          fresh,
        );
      }
    }

    return props;
  } catch (error) {
    console.warn("[Xenia] Invalid props:", error);
    return prev;
  }
}

export function jsonEqual(a, b) {
  if (a === b) return true;

  const kind = kindOf(a);
  if (kind !== kindOf(b)) return false;

  switch (kind) {
    case "array":
      if (a.length !== b.length) return false;

      for (let i = 0; i < a.length; i++) {
        if (!jsonEqual(a[i], b[i])) return false;
      }
      return true;

    case "object": {
      const aKeys = Object.keys(a);
      const bKeys = Object.keys(b);

      if (aKeys.length !== bKeys.length) return false;

      return aKeys.every(
        (key) => Object.hasOwn(b, key) && jsonEqual(a[key], b[key]),
      );
    }

    default:
      return false;
  }
};

function kindOf(value) {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  return typeof value;
};

export function changedKeys(prev, next) {
  const keys = new Set([...Object.keys(prev), ...Object.keys(next)]);

  return [...keys].filter(
    (key) =>
      Object.hasOwn(prev, key) !== Object.hasOwn(next, key) ||
      !jsonEqual(prev[key], next[key]),
  );
};
