// Xenia's diagnostics switch (the lifecycle guard, Stage B).
//
// Three levels:
// - true:    problem reports only, printed when something is wrong;
// - "trace": also one line for every event and call;
// - false:   Xenia's diagnostics off.
//
// Unset, Xenia follows LiveView's own debug setting
// (`liveSocket.enableDebug()`), which LiveView turns on by itself on
// localhost: so problem reports show in local development by default.
// Once set, Xenia's level wins, `false` included. It's kept in sessionStorage, so it lasts for this tab, and the
// browser console can change it too:
//
//   sessionStorage.setItem("xenia:debug", "trace")
//   sessionStorage.removeItem("xenia:debug") // follow LiveView again

const KEY = "xenia:debug";

// sessionStorage holds text; each accepted text and its level.
const LEVELS = { true: true, trace: "trace", false: false };

/**
 * Sets Xenia's debug level for this tab.
 *
 * @param {true | "trace" | false} level
 */
export function setDebug(level) {
  if (level !== true && level !== "trace" && level !== false) {
    console.warn('[Xenia] setDebug takes true, "trace" or false, got:', level);
    return;
  }

  try {
    globalThis.sessionStorage.setItem(KEY, String(level));
  } catch {
    // No storage (a sandboxed iframe, blocked site data): never throw.
    console.warn("[Xenia] setDebug: sessionStorage is unavailable");
  }
}

/**
 * The current level. Read on every check, as LiveView's `isDebugEnabled()`
 * reads sessionStorage on every call, so a change made in the console
 * applies without a reload. Never throws.
 *
 * @returns {true | "trace" | false}
 */
export function debugLevel() {
  let stored = null;
  try {
    stored = globalThis.sessionStorage?.getItem(KEY) ?? null;
  } catch {
    // Blocked storage reads as unset.
  }

  if (stored !== null && Object.hasOwn(LEVELS, stored)) return LEVELS[stored];

  // Unset, or text Xenia doesn't know (a typo in the console): follow
  // LiveView. No LiveSocket on `window` (tests, an app that doesn't expose
  // it) means off.
  try {
    return globalThis.window?.liveSocket?.isDebugEnabled?.() === true;
  } catch {
    return false;
  }
}

/**
 * Prints a problem report when the level is `true` or `"trace"`, in the
 * lifecycle guard's format: the category's name, what was observed, its
 * effect, and the possible causes, offered as possibilities, never as
 * conclusions. Returns whether it printed, so a caller that reports
 * something only once marks it reported only when it really was.
 *
 * `severity: "info"` is for what is often intended, such as an event the
 * page chose not to bind: it prints with `console.info`, without the
 * yellow of a warning. LiveView turns its debugging on by itself on
 * localhost, so these reports show in local development by default, and
 * a warning there should mean something is wrong.
 *
 * @param {{
 *   category: string,
 *   island: Element,
 *   observed: string,
 *   effect: string,
 *   causes: string[],
 *   severity?: "warning" | "info",
 * }} report
 * @returns {boolean}
 */
export function reportProblem({
  category,
  island,
  observed,
  effect,
  causes,
  severity = "warning",
}) {
  if (!debugLevel()) return false;

  const print = severity === "info" ? console.info : console.warn;
  print(
    `[Xenia] ${category}: ${describeIsland(island)} ${observed}\n` +
      `  ${effect}\n` +
      `  Possible causes:\n` +
      causes.map((cause) => `  - ${cause}`).join("\n"),
  );
  return true;
}

/** How a report names an island: its id and its adapter, as rendered. */
export function describeIsland(el) {
  const id = el?.id ? `"${el.id}"` : "without an id";
  const adapter = el?.getAttribute?.("data-xenia-adapter");
  return adapter ? `island ${id} (adapter "${adapter}")` : `island ${id}`;
}

// --- The "trace" level ----------------------------------------------------
//
// One line per event and call between an island and the server, and the
// time each step took, in the browser's Performance panel. Callers check
// tracing() first, so nothing is built with tracing off.

/** True at the `"trace"` level. */
export function tracing() {
  return debugLevel() === "trace";
}

/** One trace line, with console.log, as LiveView's own debug lines. */
export function trace(island, message) {
  console.log(`[Xenia] trace: ${describeIsland(island)} ${message}`);
}

/**
 * A payload's shape for a trace line: its keys and the type of each, one
 * level deep. Never the values, which may be anything the user typed.
 *
 *   shapeOf({ value: "secret", rows: [1, 2] }) // '{value: string, rows: array(2)}'
 */
export function shapeOf(value) {
  if (!isObject(value)) return typeName(value);

  const keys = Object.keys(value);
  const shown = keys
    .slice(0, MAX_KEYS)
    .map((key) => `${key}: ${typeName(value[key])}`);
  if (keys.length > MAX_KEYS) shown.push(`… ${keys.length - MAX_KEYS} more`);
  return `{${shown.join(", ")}}`;
}

const MAX_KEYS = 8;

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function typeName(value) {
  if (value === null) return "null";
  if (Array.isArray(value)) return `array(${value.length})`;
  return typeof value;
}

/**
 * The start of a measured step, or null when not tracing. Pass it back to
 * measureEnd(). A caller that already asked tracing() passes the answer,
 * so the switch is read once per step.
 *
 * @param {boolean} [traced]
 * @returns {number | null}
 */
export function measureStart(traced = tracing()) {
  return traced ? (globalThis.performance?.now?.() ?? null) : null;
}

/**
 * Records the step as `xenia:<id>:<step>` with `performance.measure`, so it
 * shows in the browser's Performance panel (Timings). Does nothing when
 * measureStart() returned null. Never throws.
 */
export function measureEnd(island, step, start) {
  if (start === null || start === undefined) return;

  try {
    globalThis.performance.measure(`xenia:${island?.id ?? ""}:${step}`, {
      start,
      end: globalThis.performance.now(),
    });
  } catch {
    // A browser without measure(name, { start, end }): no measure.
  }
}
