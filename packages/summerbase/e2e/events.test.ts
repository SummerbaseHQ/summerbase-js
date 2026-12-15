// Runs only with `npm run test:e2e`, against a real Summerbase API.
// Agents run it only against a local Summerbase server (see AGENTS.md).
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import {
  type EventsResponse,
  Summerbase,
  type SummerbaseEvent,
} from "../src/index"

declare const process: { env: Record<string, string | undefined> }

const apiKey = process.env.SUMMERBASE_E2E_API_KEY ?? ""
const baseUrl = process.env.SUMMERBASE_E2E_BASE_URL
if (!apiKey) {
  throw new Error(
    "Set SUMMERBASE_E2E_API_KEY to an API key of a test project, and SUMMERBASE_E2E_BASE_URL to the API to test, such as http://localhost:4000.",
  )
}

// Only this test sends this property, so changing its type affects nothing else.
const PROBE_PROPERTY = "summerbase_js_e2e_type_probe"

// Records every response the package receives, without adding API surface for it.
let responses: Array<{ status: number; body: EventsResponse }>

beforeEach(() => {
  responses = []
  const realFetch = globalThis.fetch
  vi.spyOn(globalThis, "fetch").mockImplementation(async (...args) => {
    const response = await realFetch(...args)
    const body = await response
      .clone()
      .json()
      .catch(() => undefined)
    responses.push({ status: response.status, body })
    return response
  })
})

afterEach(() => {
  vi.restoreAllMocks()
})

async function send(events: SummerbaseEvent[]) {
  const summerbase = new Summerbase({ apiKey, currencyCode: "USD", baseUrl })
  for (const event of events) summerbase.track(event)
  await summerbase.flush()
  expect(responses).toHaveLength(1)
  const [response] = responses.splice(0)
  expect(response.status, JSON.stringify(response.body)).toBe(200)
  return response.body
}

function event(
  properties: SummerbaseEvent["properties"] = {},
): SummerbaseEvent {
  return {
    event_type: "summerbase_js_e2e",
    cost: "0",
    customer_id: null,
    idempotency_key: `summerbase-js-e2e-${crypto.randomUUID()}`,
    properties,
  }
}

it("accepts a batch, then deduplicates the same batch", async () => {
  const batch = [event(), event(), event()]
  const first = await send(batch)
  expect(first).toMatchObject({ accepted: 3, deduplicated: 0 })
  const second = await send(batch)
  expect(second).toMatchObject({ accepted: 0, deduplicated: 3 })
}, 30_000)

it("warns when a property sent as a number is then sent as text", async () => {
  const warn = vi.spyOn(console, "warn")
  const asNumber = await send([event({ [PROBE_PROPERTY]: 1 })])
  expect(asNumber.accepted).toBe(1)

  const textEvent = event({ [PROBE_PROPERTY]: "one" })
  const asText = await send([textEvent])
  const field = `events.0.properties.${PROBE_PROPERTY}`
  const warning = asText.warnings?.find((w) => w.field === field)
  expect(warning, JSON.stringify(asText)).toBeDefined()
  expect(warning?.code).toBe("property_type_mismatch")
  expect(warning?.message).toEqual(expect.any(String))
  expect(warn).toHaveBeenCalledWith(
    expect.stringContaining(
      `${field}: ${warning?.message} (property_type_mismatch, event_type summerbase_js_e2e, idempotency_key ${textEvent.idempotency_key})`,
    ),
  )
}, 30_000)
