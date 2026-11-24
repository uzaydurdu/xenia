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
