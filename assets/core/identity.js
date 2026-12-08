// Category 5, identity change (the lifecycle guard, Stage B): an island
// destroyed and mounted again where an update was probably meant. Reports
// only, with debugging on (debug.js). Xenia never rewrites an id and never
// remounts on its own: it can't tell a mistake from a page that swaps one
// island for another on purpose.
//
// How it's seen. LiveView calls a hook's mounted() and destroyed()
// synchronously while it applies one patch, before any microtask runs
// (CLAUDE.md §6 "Lifecycle integrity": "One microtask sees a whole
// patch"). So the first mount or destroy of a patch queues one microtask,
// and that microtask looks at everything the patch did. No LiveSocket
// option, no observer.
//
// A slot is a parent element and an adapter: where an island sits. Exactly
// one island of an adapter leaving a parent and one of the same adapter
// arriving there in one patch is reported. Any other count stays quiet:
// a list growing or shrinking is normal.
//
// Both reports print as info (console.info): a new id is often intended.
// A duplicate id never is, so that one stays a warning.

import { debugLevel, describeIsland, reportProblem } from "./debug.js";

// Fresh ids in a row (ids that slot never had before) after which the id
// probably changes on every render. A page cycling through tabs gives
// fresh ids only on each tab's first visit.
const FRESH_IN_A_ROW = 3;

// How many of a slot's ids are remembered, so an id that changes on every
// render doesn't grow the set forever.
const SEEN_LIMIT = 20;

/** parent element → Map(adapter name → slot), forgotten with the parent. */
const slots = new WeakMap();

/** What the current patch did, until its microtask runs. */
let patch = null;

/**
 * A hook's mounted(), with debugging on: remembers where the island sits.
 * Returns its parent, which the hook keeps for noteDestroyed(), because the
 * element may already be out of the page by then.
 *
 * @param {Element} el      The island's container.
 * @param {string}  adapter The adapter's name, as the server rendered it.
 * @returns {Element | null}
 */
export function noteMounted(el, adapter) {
  const parent = el.parentElement;
  if (!parent || !debugLevel()) return null;

  current().arrivals.push({ el, id: el.id, adapter, parent });
  return parent;
}

/**
 * A hook's destroyed(): the island left `parent` (from noteMounted).
 *
 * @param {Element}        el
 * @param {string}         adapter
 * @param {Element | null} parent
 */
export function noteDestroyed(el, adapter, parent) {
  if (!parent || !debugLevel()) return;

  current().departures.push({ id: el.id, adapter, parent });
}

function current() {
  if (!patch) {
    patch = { arrivals: [], departures: [] };
    queueMicrotask(settle);
  }
  return patch;
}

/** After the patch: pairs one departure with one arrival per slot. */
function settle() {
  const { arrivals, departures } = patch;
  patch = null;

  const moves = new Map(); // slot → { arrivals, departures }
  const add = (entry, kind) => {
    const slot = slotFor(entry.parent, entry.adapter);
    if (!moves.has(slot)) moves.set(slot, { arrivals: [], departures: [] });
    moves.get(slot)[kind].push(entry);
  };
  for (const entry of arrivals) add(entry, "arrivals");
  for (const entry of departures) add(entry, "departures");

  for (const [slot, move] of moves) {
    const swapped = move.arrivals.length === 1 && move.departures.length === 1;

    if (swapped) {
      noteSwap(slot, move.departures[0], move.arrivals[0]);
    } else if (move.arrivals.length > 0) {
      slot.freshInARow = 0;
    }

    for (const { id } of move.arrivals) remember(slot, id);
  }
}

function slotFor(parent, adapter) {
  if (!slots.has(parent)) slots.set(parent, new Map());
  const byAdapter = slots.get(parent);
  if (!byAdapter.has(adapter)) {
    byAdapter.set(adapter, {
      seen: new Set(),
      freshInARow: 0,
      recent: [],
      reportedSwap: false,
      reportedRepeat: false,
    });
  }
  return byAdapter.get(adapter);
}

function remember(slot, id) {
  slot.seen.delete(id);
  slot.seen.add(id);
  if (slot.seen.size > SEEN_LIMIT) {
    slot.seen.delete(slot.seen.values().next().value);
  }
}

function noteSwap(slot, left, arrived) {
  const fresh = !slot.seen.has(arrived.id) && arrived.id !== left.id;
  slot.freshInARow = fresh ? slot.freshInARow + 1 : 0;
  slot.recent = fresh
    ? [...slot.recent, arrived.id].slice(-FRESH_IN_A_ROW)
    : [];

  if (!slot.reportedSwap) {
    slot.reportedSwap = reportSwap(left, arrived);
  } else if (!slot.reportedRepeat && slot.freshInARow >= FRESH_IN_A_ROW) {
    slot.reportedRepeat = reportRepeat(arrived.el, slot.recent);
  }
}

function reportSwap(left, arrived) {
  const sameId = left.id === arrived.id;

  return reportProblem({
    category: "identity change",
    island: arrived.el,
    // Info, not a warning: paging through records or switching tabs gives
    // a new id on purpose, and these reports show on localhost by default.
    severity: "info",
    observed: sameId
      ? "was destroyed and mounted again in one LiveView update, " +
        "where an update was probably meant."
      : `was mounted where island "${left.id}" was destroyed, in one ` +
        "LiveView update, where an update was probably meant.",
    effect:
      "Its adapter started over (destroy, then mount): what the library " +
      "held, such as a selection, focus or undo history, was lost.",
    causes: sameId
      ? [
          "the element around it was rebuilt (an :if on a parent, or a " +
            "different tag), so LiveView replaced the island too;",
          "it's intended: the page rebuilds this part on purpose.",
        ]
      : [
          `its id changed from "${left.id}" to "${arrived.id}". LiveView ` +
            "treats a new id as a new element: give the island an id from " +
            "data that stays the same (a record's id), not from a counter, " +
            "a list index, a timestamp or a random value;",
          "it's intended: the page shows a different island here (tabs, " +
            "an :if).",
        ],
  });
}

function reportRepeat(el, recent) {
  return reportProblem({
    category: "identity change",
    island: el,
    severity: "info",
    observed:
      `has had a new id in each of the last ${recent.length} updates ` +
      `(${recent.map((id) => `"${id}"`).join(", ")}).`,
    effect: "Its adapter starts over every time this part of the page changes.",
    causes: [
      "the id is probably built from something that changes on every " +
        "render: a counter, a timestamp, a random value or a list index;",
      "it's intended: the page shows a different island each time, " +
        "such as several tabs visited in turn.",
    ],
  });
}

// --- Duplicate ids ------------------------------------------------------------
//
// LiveView finds them itself, with its debugging on, and reports them as a
// `phx:live-view:diagnostic` window event (code "dom.duplicate-id") with
// both elements. Xenia only names the islands among them, and what that
// means for Xenia; it never scans the page itself.

const watchedWindows = new WeakSet();

/** Listens once per window (the island's own) for LiveView's diagnostic. */
export function watchDuplicateIds(window) {
  if (!window?.addEventListener || watchedWindows.has(window)) return;
  watchedWindows.add(window);

  window.addEventListener("phx:live-view:diagnostic", (event) => {
    const { code, metadata } = event.detail ?? {};
    if (code !== "dom.duplicate-id" || !debugLevel()) return;

    const islands = (metadata?.elements ?? []).filter((el) =>
      el?.hasAttribute?.("data-xenia-adapter"),
    );
    if (islands.length === 0) return;

    console.warn(
      `[Xenia] LiveView's "Multiple IDs detected: ${metadata.id}" is about ` +
        islands.map(describeIsland).join(" and ") +
        `. Commands sent to "${metadata.id}" reach every island with that ` +
        "id; give each its own.",
    );
  });
}
