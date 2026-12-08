// Lifecycle integrity: what happens to islands when things go wrong. The
// lifecycle guard's Stage A tests (docs: CLAUDE.md §6 "Lifecycle
// integrity"), on the /integrity test fixture. Every island there uses one
// probe adapter, which records in window.__integrity each mount, update,
// command and destroy Xenia asks of it.
//
// Tests marked `todo` state a guarantee Xenia doesn't keep yet: they run
// and report, without failing the suite. Drop `todo` once it's fixed.
//
// Start the app first (from examples/):
//   PORT=4002 mix phx.server
// Then, from examples/assets:
//   E2E_URL=http://localhost:4002 npm run e2e

import { test, before, after } from "node:test"
import assert from "node:assert/strict"
import { chromium } from "playwright"
import { isBrowserError } from "./console.mjs"

const BASE = process.env.E2E_URL ?? "http://localhost:4002"

let browser
before(async () => { browser = await chromium.launch() })
after(async () => { await browser?.close() })

async function open(path = "/integrity") {
  const page = await browser.newPage()
  const problems = []
  page.on("pageerror", (e) => problems.push(e.message))
  page.on("console", (m) => { if (isBrowserError(m)) problems.push(m.text()) })
  await page.goto(BASE + path)
  await page.waitForSelector("[data-phx-main].phx-connected")
  await page.waitForFunction(() => window.__integrity?.events.includes("ready emitter #5"))
  const cdp = await page.context().newCDPSession(page)
  return { page, problems, cdp }
}

// The probe's log, from entry `from` on.
const events = (page, from = 0) => page.evaluate((from) => window.__integrity.events.slice(from), from)
const count = (page) => page.evaluate(() => window.__integrity.events.length)
const alive = (page) => page.evaluate(() => window.__integrity.alive.slice())
const until = (page, entry) =>
  page.waitForFunction((entry) => window.__integrity.events.includes(entry), entry)

// The Xenia hooks LiveView holds, by id, "(detached)" when out of the page.
const hooks = (page) =>
  page.evaluate(() => {
    const ids = []
    for (const view of Object.values(window.liveSocket.roots))
      for (const hook of Object.values(view.viewHooks))
        if (hook._xeniaController) ids.push(hook.el.id + (hook.el.isConnected ? "" : " (detached)"))
    return ids.sort()
  })

// keydown listeners on document, as DevTools sees them: each probe instance
// adds one, and only its destroy removes it.
async function keydownListeners(cdp) {
  const { result } = await cdp.send("Runtime.evaluate", { expression: "document" })
  const { listeners } = await cdp.send("DOMDebugger.getEventListeners", { objectId: result.objectId })
  await cdp.send("Runtime.releaseObject", { objectId: result.objectId })
  return listeners.filter((listener) => listener.type === "keydown").length
}

// Calls `ctx.emit` on the probe instance of island `id`.
const emit = (page, id, event, payload) =>
  page.evaluate(([id, event, payload]) => {
    for (const view of Object.values(window.liveSocket.roots))
      for (const hook of Object.values(view.viewHooks))
        if (hook.el.id === id && hook._xeniaController)
          return hook._xeniaController.instance.ctx.emit(event, payload)
  }, [id, event, payload])

const text = (page, selector) => page.textContent(selector).then((t) => t.trim())

test("A: an island toggled by :if is destroyed once, then mounted clean", async () => {
  const { page, problems, cdp } = await open()
  const start = { hooks: await hooks(page), listeners: await keydownListeners(cdp) }

  let from = await count(page)
  await page.click("#toggle")
  await until(page, "destroy toggled #1 (1)")
  assert.deepEqual(await events(page, from), ["destroy toggled #1 (1)"])
  assert.ok(!(await hooks(page)).includes("toggled"))
  assert.equal(await keydownListeners(cdp), start.listeners - 1)

  from = await count(page)
  await page.click("#toggle")
  await until(page, "mount-microtask toggled #6")
  assert.deepEqual(await events(page, from), [
    "mount toggled #6",
    "ready toggled #6",
    "mount-microtask toggled #6",
  ])
  assert.deepEqual(await hooks(page), start.hooks)
  assert.equal(await keydownListeners(cdp), start.listeners)
  assert.deepEqual(problems, [])
  await page.close()
})

// Also the evidence for the identity diagnostics (decision 4): within one
// patch, the new root's mount runs first and the old root's destroy follows,
// both before a microtask queued by the mount. So one microtask can pair
// them, with no LiveSocket option and no observer.
test("B: an id that changes on every render remounts; a stable id updates; one microtask sees both", async () => {
  const { page, problems } = await open()

  const from = await count(page)
  await page.click("#rerender")
  await until(page, "mount-microtask unstable-1 #6")
  const log = await events(page, from)

  assert.deepEqual(log.filter((e) => e.startsWith("update stable")), ["update stable #2 renders=1"])
  assert.ok(!log.some((e) => e.startsWith("mount stable") || e.startsWith("destroy stable")))

  const mount = log.indexOf("mount unstable-1 #6")
  const destroy = log.indexOf("destroy unstable-0 #3 (1)")
  const microtask = log.indexOf("mount-microtask unstable-1 #6")
  assert.ok(mount >= 0 && mount < destroy && destroy < microtask, log.join("\n"))

  assert.deepEqual(problems, [])
  await page.close()
})

// Category 6, cleanup gap. Before 0.3.0 the removed root's controller
// lived, with its library's listener, until the next navigation. Since Stage
// D, a microtask after the next patch's phx:update releases it.
test("C: a root removed by outside JavaScript is destroyed once the next patch settles, and once only", async () => {
  const { page, problems, cdp } = await open()
  const listeners = await keydownListeners(cdp)

  await page.evaluate(() => document.getElementById("victim").remove())
  await page.click("#rerender")
  await until(page, "mount-microtask victim #7")
  await until(page, "destroy victim #4 (1)")

  // Its library's listener went with it; the server's render put a new
  // instance in its place.
  assert.deepEqual(await alive(page).then((a) => a.filter((n) => n.startsWith("victim"))), ["victim #7"])
  assert.ok(!(await hooks(page)).includes("victim (detached)"), "no Xenia hook left on the detached root")
  assert.equal(await keydownListeners(cdp), listeners)

  // Navigation destroys the rest, each once: nothing twice.
  await page.click("#sidebar a[href='/chart']")
  await page.waitForURL(BASE + "/chart")
  await until(page, "destroy victim #7 (1)")
  const destroys = (await events(page)).filter((e) => e.startsWith("destroy "))
  assert.ok(destroys.every((e) => e.endsWith("(1)")), destroys.join("\n"))
  assert.deepEqual(await alive(page), [])
  assert.equal(await keydownListeners(cdp), 0)

  assert.deepEqual(problems, [])
  await page.close()
})

test("C: with debugging on, the release is reported as a cleanup gap", async () => {
  const { page, problems } = await open()
  await page.evaluate(() => sessionStorage.setItem("xenia:debug", "true"))
  await page.reload()
  await page.waitForSelector("[data-phx-main].phx-connected")
  await page.waitForFunction(() => window.__integrity?.events.includes("ready emitter #5"))
  const warnings = []
  page.on("console", (m) => { if (m.type() === "warning") warnings.push(m.text()) })

  await page.evaluate(() => document.getElementById("victim").remove())
  await page.click("#rerender")
  await until(page, "destroy victim #4 (1)")

  const reports = warnings.filter((m) => m.includes("cleanup gap"))
  assert.equal(reports.length, 1, warnings.join("\n"))
  assert.match(reports[0], /^\[Xenia\] cleanup gap: island "victim" \(adapter "[^"]+"\) was removed from the page by JavaScript outside LiveView\./)
  assert.deepEqual(problems, [])
  await page.close()
})

// Fixed in 0.2.1: Controller.command() runs only for a root in the page.
test("C: a command reaches only the current instance for its id (CLAUDE.md §4 Commands)",
  async () => {
    const { page } = await open()

    await page.evaluate(() => document.getElementById("victim").remove())
    await page.click("#rerender")
    await until(page, "mount-microtask victim #7")

    const from = await count(page)
    await page.click("#ping-victim")
    await until(page, "ping victim #7")
    await page.waitForTimeout(200)
    assert.deepEqual(await events(page, from), ["ping victim #7"])
    await page.close()
  })

test("D: a value, then null, then no value: the server and the conditional UI follow", async () => {
  const { page, problems } = await open()

  await emit(page, "emitter", "change", { value: "x" })
  await page.waitForSelector("#has-value")
  assert.equal(await text(page, "#params"), '%{"value" => "x"}')

  // null arrives as nil, not as a missing key.
  await emit(page, "emitter", "change", { value: null })
  await page.waitForSelector("#has-value", { state: "detached" })
  assert.equal(await text(page, "#params"), '%{"value" => nil}')

  await emit(page, "emitter", "change", {})
  await page.waitForFunction(() => document.querySelector("#params").textContent.trim() === "%{}")

  assert.deepEqual(problems, [])
  await page.close()
})

// With Xenia's debugging off. Unset, it follows LiveView's, which LiveView
// turns on by itself on localhost (the next tests).
test("D: an event the page doesn't bind is dropped silently: no push, no message", async () => {
  const { page, problems } = await open()
  const messages = []
  page.on("console", (m) => { if (!m.text().includes("📡")) messages.push(m.text()) })
  await page.evaluate(() => {
    sessionStorage.setItem("xenia:debug", "false")
    window.__pushes = []
    const execJS = window.liveSocket.execJS.bind(window.liveSocket)
    window.liveSocket.execJS = (el, encoded, ...rest) => {
      for (const [command, args] of JSON.parse(encoded)) if (command === "push") window.__pushes.push(args.event)
      return execJS(el, encoded, ...rest)
    }
  })

  await emit(page, "emitter", "unbound", { value: 1 })
  await page.waitForTimeout(300)

  assert.deepEqual(await page.evaluate(() => window.__pushes), [])
  assert.deepEqual(messages.filter((m) => m.includes("unbound")), [])
  assert.deepEqual(problems, [])
  await page.close()
})

// Stage B: with Xenia's debugging on (setDebug, or its sessionStorage key),
// the same event is reported, once per island and event (CLAUDE.md §4
// Diagnostics), as an info: leaving an event unbound is often intended.
// It's still dropped.
test("D: with debugging on, an unbound event is reported once per island, and still not pushed", async () => {
  const { page, problems } = await open()
  const infos = []
  const warnings = []
  page.on("console", (m) => {
    if (m.type() === "info") infos.push(m.text())
    if (m.type() === "warning") warnings.push(m.text())
  })
  await page.evaluate(() => {
    sessionStorage.setItem("xenia:debug", "true")
    window.__pushes = []
    const execJS = window.liveSocket.execJS.bind(window.liveSocket)
    window.liveSocket.execJS = (el, encoded, ...rest) => {
      for (const [command, args] of JSON.parse(encoded)) if (command === "push") window.__pushes.push(args.event)
      return execJS(el, encoded, ...rest)
    }
  })

  await emit(page, "emitter", "unbound", { value: 1 })
  await emit(page, "emitter", "unbound", { value: 2 })
  await page.waitForTimeout(300)

  assert.deepEqual(await page.evaluate(() => window.__pushes), [])
  const reports = infos.filter((m) => m.includes("missing binding"))
  assert.equal(reports.length, 1, infos.join("\n"))
  assert.match(reports[0], /island "emitter" \(adapter "[^"]+"\) emitted "unbound"/)
  assert.match(reports[0], /on_unbound="\.\.\."/)
  assert.deepEqual(warnings.filter((m) => m.includes("[Xenia]")), [])
  assert.deepEqual(problems, [])
  await page.close()
})

// Nothing set: Xenia follows LiveView's debugging, and LiveView's connect()
// turns it on for localhost and *.localhost (1.2.12 and 1.2.13). So reports
// show in local development by default; this test notices if a LiveView
// release stops doing that.
test("D: on localhost, with nothing set, reports follow LiveView's own debugging, which is on", async () => {
  const { page, problems } = await open()
  const infos = []
  page.on("console", (m) => { if (m.type() === "info") infos.push(m.text()) })
  const before = await page.evaluate(() => ({
    xenia: sessionStorage.getItem("xenia:debug"),
    liveView: window.liveSocket.isDebugEnabled(),
  }))
  assert.deepEqual(before, { xenia: null, liveView: true })

  await emit(page, "emitter", "unbound", { value: 1 })
  await page.waitForTimeout(300)

  assert.equal(infos.filter((m) => m.includes("missing binding")).length, 1, infos.join("\n"))
  assert.deepEqual(problems, [])
  await page.close()
})

// Stage B, piece 3: "trace" prints the traffic, with the payload's shape and
// never its values, and records measures for the Performance panel
// (CLAUDE.md §4 Diagnostics). Set before a reload, so the mounts are measured.
test("D: with \"trace\", events and commands are traced by shape, and mounts, updates and commands measured", async () => {
  const { page, problems } = await open()
  await page.evaluate(() => sessionStorage.setItem("xenia:debug", "trace"))
  await page.reload()
  await page.waitForSelector("[data-phx-main].phx-connected")
  await page.waitForFunction(() => window.__integrity?.events.includes("ready emitter #5"))
  const lines = []
  page.on("console", (m) => { if (m.text().startsWith("[Xenia]")) lines.push(m.text()) })

  await emit(page, "emitter", "change", { value: "a secret the user typed" })
  await page.waitForFunction(() => document.querySelector("#value").textContent.includes("secret"))
  await page.click("#rerender")
  await page.click("#ping-victim")
  await until(page, "ping victim #4")

  const traced = (part) => lines.filter((line) => line.includes(part))
  // One line per event once the server has acknowledged it (one transport, 0.3.0).
  await page.waitForFunction(() => performance.getEntriesByName("xenia:emitter:event:change").length > 0)
  assert.match(traced('sent "change"')[0] ?? "", /^\[Xenia\] trace: island "emitter" \(adapter "[^"]+"\) sent "change" as "changed" \{value: string\}: acknowledged after \d+ ms$/)
  assert.equal(traced('received command "ping"').length, 1, lines.join("\n"))
  assert.match(traced('received command "ping"')[0], /island "victim"/)
  assert.deepEqual(lines.filter((line) => line.includes("secret")), [], "values never printed")

  const measures = await page.evaluate(() => performance.getEntriesByType("measure").map((m) => m.name))
  for (const name of ["xenia:emitter:mount", "xenia:emitter:event:change", "xenia:stable:update:renders", "xenia:victim:command:ping"])
    assert.ok(measures.includes(name), `${name} in ${measures.filter((m) => m.startsWith("xenia:")).join(", ")}`)
  assert.deepEqual(problems, [])
  await page.close()
})

// Stage B, piece 4 (category 5): an island LiveView replaced where an
// update was probably meant is reported, as info, because a new id is often
// intended (paging through records, tabs). B above shows the swap itself.
test("E: an id that changes on every render is reported as an identity change, then as one that keeps changing", async () => {
  const { page, problems } = await open()
  await page.evaluate(() => sessionStorage.setItem("xenia:debug", "true"))
  await page.reload()
  await page.waitForSelector("[data-phx-main].phx-connected")
  await page.waitForFunction(() => window.__integrity?.events.includes("ready emitter #5"))
  const infos = []
  const warnings = []
  page.on("console", (m) => {
    if (m.type() === "info") infos.push(m.text())
    if (m.type() === "warning") warnings.push(m.text())
  })
  const reports = () => infos.filter((m) => m.includes("identity change"))
  const rerender = async (n) => {
    await page.click("#rerender")
    await page.waitForFunction((n) => document.querySelector("#renders").textContent.includes(`Renders: ${n}`), n)
    await until(page, `ready unstable-${n} #${5 + n}`)
    await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 0))) // the patch's microtask
  }

  await rerender(1)
  assert.equal(reports().length, 1, infos.join("\n"))
  assert.match(reports()[0], /^\[Xenia\] identity change: island "unstable-1" \(adapter "[^"]+"\) was mounted where island "unstable-0" was destroyed/)
  assert.match(reports()[0], /its id changed from "unstable-0" to "unstable-1"/)

  await rerender(2)
  await rerender(3)
  assert.equal(reports().length, 2, infos.join("\n"))
  assert.match(reports()[1], /island "unstable-3" .* has had a new id in each of the last 3 updates \("unstable-1", "unstable-2", "unstable-3"\)/)

  await rerender(4)
  assert.equal(reports().length, 2, "each report once")
  assert.deepEqual(reports().filter((m) => m.includes('"stable"')), [], "the stable island is never named")
  assert.deepEqual(warnings.filter((m) => m.includes("[Xenia]")), [])
  assert.deepEqual(problems, [])
  await page.close()
})

// LiveView reports duplicate ids itself, with its debugging on, after every
// patch: a console error and a `phx:live-view:diagnostic` window event.
// Xenia names the islands in it. This uses LiveView's event as it is, so the
// nightly job notices if a LiveView release changes it.
test("E: LiveView's duplicate-id report gets a warning naming the islands", async () => {
  const { page, problems } = await open()
  const warnings = []
  page.on("console", (m) => { if (m.type() === "warning") warnings.push(m.text()) })
  // A second island with the same id and adapter, as two <.chart id="sales">
  // would render. Outside the LiveView, so LiveView never mounts it.
  await page.evaluate(() => {
    const copy = document.createElement("div")
    copy.id = "stable"
    copy.setAttribute("data-xenia-adapter", document.getElementById("stable").getAttribute("data-xenia-adapter"))
    document.body.append(copy)
  })

  await page.click("#rerender")
  await page.waitForFunction(() => document.querySelector("#renders").textContent.includes("Renders: 1"))
  await page.waitForTimeout(100)

  const reports = warnings.filter((m) => m.startsWith("[Xenia]"))
  assert.equal(reports.length, 1, warnings.join("\n"))
  assert.match(reports[0], /LiveView's "Multiple IDs detected: stable" is about island "stable" \(adapter "[^"]+Probe"\) and island "stable" \(adapter "[^"]+Probe"\)\./)
  assert.match(reports[0], /Commands sent to "stable" reach every island with that id/)
  // LiveView's own console error is expected here; nothing else.
  assert.deepEqual(problems.filter((m) => !m.startsWith("Multiple IDs detected: stable")), [])
  await page.close()
})

// The push gets no reply (category 3), and nothing in the browser says why:
// LiveView rejoins quietly. The islands stay mounted; the server's fresh
// assigns arrive as ordinary prop updates.
test("D: an event with no handle_event clause crashes the LiveView; it rejoins, and the islands stay", async () => {
  const { page, problems } = await open()

  await page.click("#rerender")
  await page.waitForFunction(() => document.querySelector("#renders").textContent.includes("1"))
  await emit(page, "emitter", "change", { value: "x" })
  await page.waitForSelector("#has-value")

  const from = await count(page)
  await emit(page, "emitter", "broken", { value: 1 })
  await until(page, "update stable #2 renders=0")
  await page.waitForSelector("[data-phx-main].phx-connected")

  // The server started over from mount...
  assert.equal(await text(page, "#renders"), "Renders: 0")
  assert.equal(await text(page, "#value"), ":unset")

  // ...and the islands with stable ids weren't remounted.
  const log = await events(page, from)
  for (const id of ["stable", "victim", "emitter", "toggled"]) {
    assert.ok(!log.some((e) => e.startsWith(`mount ${id} `) || e.startsWith(`destroy ${id} `)), log.join("\n"))
  }

  assert.deepEqual(problems, [])
  await page.close()
})

// Category 3 since 0.3.0's one transport: every event is pushed from the
// XeniaCall element, whose pushEvent tells Xenia whether the server
// acknowledged it. The crash above was silent; with debugging on, Xenia now
// reports the event the server never acknowledged, at once (the hook's
// disconnected()), and acknowledged events stay quiet.
test("D: with debugging on, the event that crashed the LiveView is reported as unacknowledged", async () => {
  const { page, problems } = await open()
  await page.evaluate(() => sessionStorage.setItem("xenia:debug", "true"))
  await page.reload()
  await page.waitForSelector("[data-phx-main].phx-connected")
  await page.waitForFunction(() => window.__integrity?.events.includes("ready emitter #5"))
  const warnings = []
  page.on("console", (m) => { if (m.type() === "warning") warnings.push(m.text()) })
  const reports = () => warnings.filter((m) => m.includes("unacknowledged event"))

  await emit(page, "emitter", "change", { value: "x" })
  await page.waitForSelector("#has-value")
  await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 100)))
  assert.deepEqual(reports(), [], "an acknowledged event is quiet")

  await emit(page, "emitter", "broken", { value: 1 })
  for (const deadline = Date.now() + 5000; !reports().length && Date.now() < deadline; )
    await page.waitForTimeout(50)
  await page.waitForSelector("[data-phx-main].phx-connected") // rejoined
  await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 100)))

  assert.equal(reports().length, 1, warnings.join("\n"))
  assert.match(reports()[0], /^\[Xenia\] unacknowledged event: island "emitter" \(adapter "[^"]+"\) sent "broken" \(sent as "[^"]+"\), but the server never acknowledged it \(its LiveView disconnected or crashed before replying\)/)
  assert.match(reports()[0], /no handle_event clause for/)
  assert.deepEqual(problems, [])
  await page.close()
})

test("F: a slow mount removed before it ends is destroyed once, as soon as it resolves", async () => {
  const { page, problems, cdp } = await open()
  const listeners = await keydownListeners(cdp)

  const from = await count(page)
  await page.click("#toggle-slow")
  await until(page, "mount slow #6")
  await page.click("#toggle-slow")
  await until(page, "destroy slow #6 (1)")

  assert.deepEqual(await events(page, from), [
    "mount slow #6",
    "mount-microtask slow #6",
    "ready slow #6",
    "destroy slow #6 (1)",
  ])
  assert.ok(!(await alive(page)).some((name) => name.startsWith("slow")))
  assert.equal(await keydownListeners(cdp), listeners)
  assert.deepEqual(problems, [])
  await page.close()
})

test("F: toggled ten times quickly, every instance is destroyed once, and one is left", async () => {
  const { page, problems, cdp } = await open()
  const listeners = await keydownListeners(cdp)

  const from = await count(page)
  for (let i = 0; i < 10; i++) await page.click("#toggle")
  await page.waitForFunction(() => document.querySelector("#toggled"))
  await page.waitForTimeout(500)

  const log = await events(page, from)
  const mounts = log.filter((e) => e.startsWith("mount toggled"))
  const destroys = log.filter((e) => e.startsWith("destroy toggled"))
  assert.equal(destroys.length, mounts.length, log.join("\n")) // the first instance, and all but the last new one
  assert.ok(destroys.every((e) => e.endsWith("(1)")))
  assert.deepEqual(await alive(page).then((a) => a.filter((n) => n.startsWith("toggled"))).then((a) => a.length), 1)
  assert.equal(await keydownListeners(cdp), listeners)
  assert.deepEqual(problems, [])
  await page.close()
})
