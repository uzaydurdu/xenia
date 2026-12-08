// "xenia/testing": runs an adapter in a test the way Xenia runs it in a
// page, without Phoenix or a server. Needs a DOM (jsdom, or a browser).

import type { Adapter, Ctx } from "./xenia.js";

/** A reply to `ctx.call`: a value, or a function of the payload (may be async). */
export type Reply = unknown | ((payload: any) => unknown);

export interface MountAdapterOptions {
  /** The props the server renders. Default `{}`. */
  props?: Record<string, unknown>;
  /** Logical event => LiveView event, as the page binds them. Default: each declared event under its own name. */
  events?: Record<string, string>;
  /** A form field's name (`"booking[day]"`): the container gets the server's hidden input. */
  field?: string;
  /** The field's value as the server renders it; a list for a list field. Default `""`. */
  formValue?: string | string[];
  /** Replies to `ctx.call`, by logical or LiveView event name. Without one, a call resolves with `null`. */
  replies?: Record<string, Reply>;
  /** The island's id. Default: a fresh one. */
  id?: string;
  /** The adapter's name in messages. */
  name?: string;
  /** Default: the global `document`. */
  document?: Document;
  /** How long to wait for a mount, in ms. Default 2000. */
  timeout?: number;
}

/** One event, as it reached "the server". */
export interface EmittedEvent {
  /** The adapter's name for it (`ctx.emit("change", ...)`). */
  name: string;
  /** The LiveView event the page bound it to. */
  event: string;
  payload: unknown;
}

/** An adapter that threw, as `on_crash` reports it. */
export interface Crash {
  id: string;
  phase: "mount" | "update" | "command" | "remount";
  message: string;
}

export interface TestIsland<Instance = any> {
  /** The container the server would render. */
  readonly container: HTMLElement;
  /** The adapter's current instance (a new one after a remount). */
  readonly instance: Instance | undefined;
  /** The element the adapter owns, inside the container. */
  readonly el: HTMLElement | undefined;
  /** The current instance's ctx. */
  readonly ctx: Ctx<any> | undefined;
  /** True while the instance is alive (`ctx.isAlive()`). */
  readonly alive: boolean;
  readonly emitted: EmittedEvent[];
  readonly crashes: Crash[];
  readonly uploads: { name: string; files: Blob[] }[];
  /** The form field's value as it would be submitted; a list for a list field. */
  readonly formValue: string | string[] | undefined;
  /** How many `input` events the form field fired. */
  readonly inputEvents: number;
  /** Re-renders the props, merged into the current ones (`undefined` removes one). */
  setProps(changes: Record<string, unknown>): Promise<void>;
  /** Sends a command, as `Xenia.push_to/4` would. */
  command(name: string, args?: Record<string, unknown>): Promise<void>;
  /** Sends the events still waiting for their debounce now. */
  flush(): Promise<void>;
  /** LiveView lost its connection (the `"connection"` value). */
  disconnect(): Promise<void>;
  /** LiveView joined again. */
  reconnect(): Promise<void>;
  /** Removes the island, as a LiveView patch would. */
  destroy(): Promise<void>;
}

/** Mounts `adapter` in a fresh container, and waits until the mount has finished (or failed). */
export function mountAdapter<Instance>(
  adapter: Adapter<Instance, any, any, any>,
  options?: MountAdapterOptions,
): Promise<TestIsland<Instance>>;
