// /debugging: each of the page's five mistakes, and what Xenia reports for
// it. The page copies Xenia's console messages into #reports; the test
// also reads the console itself.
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

async function open({ serverLogs = false } = {}) {
  const page = await browser.newPage()
  const problems = []
  const consoleLines = []
  page.on("pageerror", (e) => problems.push(e.message))
  page.on("console", (m) => {
    consoleLines.push({ type: m.type(), text: m.text() })
    if (isBrowserError(m)) problems.push(m.text())
  })
  // On, whatever LiveView does: the test doesn't rely on the localhost default.
  await page.addInitScript(() => sessionStorage.setItem("xenia:debug", "true"))
  if (serverLogs) {
    // Phoenix's live-reload frame announces itself once, when its socket
    // opens, and app.js turns the server's log stream on only if it was
    // already listening. app.js is a module and can load after the frame (on
    // CI it did every time), so the test listens from before the page loads.
    await page.addInitScript(() =>
      window.addEventListener("phx:live_reload:attached", ({ detail }) => detail.enableServerLogs()))
  }
  await page.goto(BASE + "/debugging")
  await page.waitForSelector("[data-phx-main].phx-connected")
  await page.waitForSelector("#unbound button")
  return { page, problems, consoleLines }
}

const reports = (page) => page.$$eval("#reports li", (items) => items.map((i) => i.textContent))

async function waitForReport(page, pattern) {
  for (let i = 0; i < 100; i++) {
    const found = (await reports(page)).find((line) => pattern.test(line))
    if (found) return found
    await page.waitForTimeout(50)
  }
  assert.fail(`no report matching ${pattern}; got:\n${(await reports(page)).join("\n")}`)
}

test("an unbound event is reported as a missing binding, as info", async () => {
  const { page, problems, consoleLines } = await open()

  await page.click("#unbound button")
  const line = await waitForReport(page, /missing binding/)

  assert.match(line, /^\[Xenia\] missing binding: island "unbound" \(adapter ".*\.Probe"\) emitted "ping"/)
  assert.ok(consoleLines.some((l) => l.type === "info" && l.text.includes("missing binding")))
  assert.deepEqual(problems, [])
  await page.close()
})

test("an id with a counter in it is reported as an identity change, and the island is replaced", async () => {
  const { page, problems } = await open()

  await page.click("#rerender")
  await page.waitForSelector("#counted-1 button")
  const line = await waitForReport(page, /identity change/)

  assert.match(line, /island "counted-1" .* was mounted where island "counted-0" was destroyed/)
  assert.equal(await page.$("#counted-0"), null)
  assert.deepEqual(problems, [])
  await page.close()
})

test("an event the LiveView has no clause for is reported as unacknowledged, as a warning", async () => {
  const { page, consoleLines } = await open()

  await page.click("#unhandled button")
  const line = await waitForReport(page, /unacknowledged event/)

  assert.match(line, /island "unhandled" .* sent "save" \(sent as "save_file"\), but the server never acknowledged it/)
  assert.ok(consoleLines.some((l) => l.type === "warning" && l.text.includes("unacknowledged event")))
  // The LiveView crashed and rejoined; the island is still there.
  await page.waitForSelector("[data-phx-main].phx-connected")
  assert.ok(await page.$("#unhandled button"))
  await page.close()
})

test("an island removed by other JavaScript is reported as a cleanup gap, and comes back as a new island", async () => {
  const { page, problems } = await open()
  await page.evaluate(() => (document.querySelector("#removable button").dataset.first = "yes"))

  await page.click("#remove")
  const line = await waitForReport(page, /cleanup gap/)

  assert.match(line, /island "removable" .* was removed from the page by JavaScript outside LiveView/)
  // LiveView renders it again: a new element, with a new instance.
  await page.waitForSelector("#removable button")
  assert.equal(await page.getAttribute("#removable button", "data-first"), null)
  assert.deepEqual(problems, [])
  await page.close()
})

test("an event that changes no assigns is reported by Xenia.EventLog on the server", async () => {
  const { page, consoleLines } = await open({ serverLogs: true })

  await page.click("#change-nothing")
  // Phoenix's dev server streams its log into the console, marked 📡, but
  // only once its live-reload channel has joined, which needs its file
  // watcher running (on Linux, inotify-tools).
  for (let i = 0; i < 100; i++) {
    if (consoleLines.some((l) => l.text.includes("stale state"))) break
    await page.waitForTimeout(50)
  }

  const line = consoleLines.find((l) => l.text.includes("stale state"))
  const streaming = consoleLines.some((l) => l.text.startsWith("%c📡"))
  assert.ok(
    line,
    streaming
      ? "the server log line reached the browser"
      : "no server log reached the browser at all: Phoenix's live-reload channel didn't join " +
          "(\"Not able to start file_system worker\" in the server log; on Linux, install inotify-tools)",
  )
  assert.match(line.text, /event "change_nothing_\d+" in XeniaExamplesWeb\.App\.DebuggingPage was handled, but no assigns changed/)
  await page.close()
})
