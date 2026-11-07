/**
 * Typed contracts, the browser side (experimental, 0.3.0).
 *
 * The server renders an island's contract as `data-xenia-contract`
 * (Xenia.Contract.metadata/1). Adapters read it as `ctx.contract`, e.g. to
 * build a select from an enum's values instead of repeating them in
 * JavaScript. Props need no casting here: the server dumps them with the
 * contract, so an integer arrives as a number even when a form sent "4".
 */

/** Parsed contracts by their text: islands of one tag share one object. */
const parsed = new Map();

export function readContract(el) {
  const text = el.getAttribute("data-xenia-contract");
  if (text === null) return null;

  if (!parsed.has(text)) parsed.set(text, parse(text));
  return parsed.get(text);
}

function parse(text) {
  try {
    const value = JSON.parse(text);

    if (value === null || typeof value !== "object" || Array.isArray(value)) {
      throw new TypeError("Expected a JSON object");
    }

    return deepFreeze(value);
  } catch (error) {
    console.warn("[Xenia] Invalid contract:", error);
    return null;
  }
}

function deepFreeze(value) {
  if (value !== null && typeof value === "object") {
    Object.values(value).forEach(deepFreeze);
    Object.freeze(value);
  }

  return value;
}

/** typed_event's reply to a refused payload: `{xenia_refused: {room: "is invalid"}}`. */
export function refusedBy(reply) {
  return (
    reply !== null &&
    typeof reply === "object" &&
    Object.hasOwn(reply, "xenia_refused")
  );
}

/** The error a refused ctx.call rejects with; `error.refused` holds the reasons. */
export function refusedError(name, refused) {
  const reasons = Object.entries(refused ?? {})
    .map(([field, message]) => `${field} ${message}`)
    .join(", ");

  const error = new Error(
    `[Xenia] call "${name}" was refused by the server: ${reasons}`,
  );
  error.refused = refused;
  return error;
}
