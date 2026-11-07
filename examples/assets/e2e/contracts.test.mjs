// /contracts: typed contracts (experimental, 0.3.0) in a real browser.
// - a typed form field: the "3" phx-change sends back arrives as the number 3;
// - ctx.contract: the room select is built from the contract's enum values;
// - ctx.call against a typed_event: a valid payload gets the reply, a
//   refused one rejects with error.refused.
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

async function open(path) {
  const page = await browser.newPage()
  const problems = []
  page.on("pageerror", (e) => problems.push(e.message))
  page.on("console", (m) => { if (isBrowserError(m)) problems.push(m.text()) })
  await page.goto(BASE + path)
  await page.waitForSelector("[data-phx-main].phx-connected")
  await page.waitForSelector("#rooms select")
  return { page, problems }
}

const text = (page, selector) => page.textContent(selector).then((t) => t.trim())

test("a typed form field gets numbers back, not the form's strings", async () => {
  const { page, problems } = await open("/contracts")

  assert.equal(await text(page, "#guests-shown"), "2 guests (a number)")

  await page.click("#guests-plus")
  // The server holds the submitted param, a string...
  await page.waitForFunction(() => document.querySelector("#server-guests").textContent.includes('"3"'))
  // ...and the island gets it back as a number, dumped by the contract.
  await page.waitForFunction(() => document.querySelector("#guests-shown").textContent === "3 guests (a number)")

  await page.click("#guests-plus")
  await page.waitForFunction(() => document.querySelector("#guests-shown").textContent === "4 guests (a number)")
  assert.equal(await page.inputValue("#booking-form input[data-xenia-field]"), "4")

  assert.equal(await page.locator(".phx-error").count(), 0)
  assert.deepEqual(problems, [])
  await page.close()
})

test("ctx.contract gives the adapter the enum's values; ctx.call is refused with reasons", async () => {
  const { page, problems } = await open("/contracts")

  assert.deepEqual(
    await page.$$eval("#rooms select option", (options) => options.map((o) => o.value)),
    ["single", "double"],
  )

  await page.click("#check")
  await page.waitForFunction(() => document.querySelector("#answer").textContent !== "")
  assert.equal(await text(page, "#answer"), "2026-11-07: taken")

  await page.selectOption("#rooms select", "double")
  await page.click("#check")
  await page.waitForFunction(() => document.querySelector("#answer").textContent.includes("available"))

  await page.click("#check-empty")
  await page.waitForFunction(() => document.querySelector("#answer").textContent.startsWith("Refused"))
  assert.equal(await text(page, "#answer"), `Refused: {"day":"can't be blank"}`)

  // The server got the valid checks cast: a Date and an atom. (Field by
  // field: a printed map's key order isn't guaranteed.)
  const checked = await text(page, "#checked")
  assert.match(checked, /day: ~D\[2026-11-07\]/)
  assert.match(checked, /room: :double/)

  assert.deepEqual(problems, [])
  await page.close()
})
