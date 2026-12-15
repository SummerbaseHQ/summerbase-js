import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { Summerbase } from "../src/index"

type Call = { url: string; init: RequestInit }

let calls: Call[]
let responses: Array<Response | Error>

function fakeFetch(url: string, init: RequestInit): Promise<Response> {
  calls.push({ url, init })
  const next =
    responses.shift() ?? json({ accepted: 1, deduplicated: 0, refused: 0 })
  return next instanceof Error ? Promise.reject(next) : Promise.resolve(next)
}

function json(
  body: unknown,
  status = 200,
  headers: Record<string, string> = {},
) {
  return new Response(JSON.stringify(body), { status, headers })
}

function bodyOf(call: Call) {
  return JSON.parse(call.init.body as string)
}

const event = { event_type: "text_generation", cost: 0.5, currency_code: "USD" }

beforeEach(() => {
  calls = []
  responses = []
  vi.useFakeTimers({ now: new Date("2026-12-15T10:00:00.000Z") })
  vi.stubGlobal("fetch", vi.fn(fakeFetch))
  vi.spyOn(console, "warn").mockImplementation(() => {})
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe("Summerbase", () => {
  it("sends the buffer half a second after the first event", async () => {
    const summerbase = new Summerbase({
      apiKey: "sb_test_secret",
      currencyCode: "USD",
    })
    summerbase.track({
      event_type: "text_generation",
      cost: "0.000123456",
      currency_code: "USD",
      customer_id: "acme:42",
      idempotency_key: "gen_1",
      properties: { model: "gpt-5", input_tokens: 10 },
    })
    await vi.advanceTimersByTimeAsync(499)
    expect(calls).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(1)
    expect(calls).toHaveLength(1)
    expect(calls[0].url).toBe("https://api.summerbase.com/v1/events")
    expect(calls[0].init.method).toBe("POST")
    expect(calls[0].init.headers).toEqual({
      authorization: "Bearer sb_test_secret",
      "content-type": "application/json",
    })
    // The cost string reaches the wire exactly as written, not as a number.
    expect(calls[0].init.body).toBe(
      '{"events":[{"event_type":"text_generation","cost":"0.000123456","currency_code":"USD","customer_id":"acme:42","properties":{"model":"gpt-5","input_tokens":10},"occurred_at":"2026-12-15T10:00:00.000Z","idempotency_key":"gen_1"}]}',
    )
  })

  it("joins the path to baseUrl", async () => {
    const summerbase = new Summerbase({
      apiKey: "sb_local_secret",
      currencyCode: "USD",
      baseUrl: "http://localhost:4000/summerbase/",
    })
    summerbase.track(event)
    await summerbase.flush()
    expect(calls[0].url).toBe("http://localhost:4000/summerbase/v1/events")
  })

  it("splits the buffer into batches of 1,000", async () => {
    const summerbase = new Summerbase({
      apiKey: "sb_test_secret",
      currencyCode: "USD",
    })
    for (let i = 0; i < 2500; i++) {
      summerbase.track({ ...event, idempotency_key: `k${i}` })
    }
    // Two full batches go out at once, without waiting for the timer.
    expect(calls).toHaveLength(2)
    await summerbase.flush()
    const batches = calls.map((call) => bodyOf(call).events)
    expect(batches.map((events) => events.length)).toEqual([1000, 1000, 500])
    expect(batches[1][0].idempotency_key).toBe("k1000")
    expect(batches[2][499].idempotency_key).toBe("k2499")
  })

  it("sends inside waitUntil", async () => {
    const waited: Promise<unknown>[] = []
    const summerbase = new Summerbase({
      apiKey: "sb_test_secret",
      currencyCode: "USD",
      waitUntil: (promise) => waited.push(promise),
    })
    summerbase.track(event)
    summerbase.track(event)
    expect(waited).toHaveLength(1)
    expect(calls).toHaveLength(0)

    let settled = false
    waited[0].then(() => {
      settled = true
    })
    await vi.advanceTimersByTimeAsync(500)
    expect(calls).toHaveLength(1)
    expect(bodyOf(calls[0]).events).toHaveLength(2)
    expect(settled).toBe(true)
  })

  it("settles the waitUntil promise when flush sends early", async () => {
    const waited: Promise<unknown>[] = []
    const summerbase = new Summerbase({
      apiKey: "sb_test_secret",
      currencyCode: "USD",
      waitUntil: (promise) => waited.push(promise),
    })
    summerbase.track(event)
    await summerbase.flush()
    expect(calls).toHaveLength(1)
    await expect(waited[0]).resolves.toBeUndefined()
  })

  it("retries the same batch with the same keys, random ones included", async () => {
    responses = [
      new TypeError("fetch failed"),
      json({}, 503),
      json({}, 500),
      json({ accepted: 2, deduplicated: 0, refused: 0 }),
    ]
    const summerbase = new Summerbase({
      apiKey: "sb_test_secret",
      currencyCode: "USD",
    })
    summerbase.track({ ...event, idempotency_key: "mine" })
    summerbase.track(event)
    await vi.advanceTimersByTimeAsync(500)
    await vi.advanceTimersByTimeAsync(7000)
    expect(calls).toHaveLength(4)
    const keys = calls.map((call) =>
      bodyOf(call).events.map(
        (e: { idempotency_key: string }) => e.idempotency_key,
      ),
    )
    expect(keys[0][0]).toBe("mine")
    expect(keys[0][1]).toMatch(/^[0-9a-f-]{32,36}$/)
    for (const attempt of keys) expect(attempt).toEqual(keys[0])
    expect(console.warn).not.toHaveBeenCalled()
  })

  it("waits 1, 2 and then 4 seconds between retries", async () => {
    responses = [json({}, 502), json({}, 502), json({}, 502)]
    const summerbase = new Summerbase({
      apiKey: "sb_test_secret",
      currencyCode: "USD",
    })
    summerbase.track(event)
    await vi.advanceTimersByTimeAsync(500)
    expect(calls).toHaveLength(1)
    // Each retry is due 1, 2 and 4 seconds after the previous attempt.
    for (const [wait, attempts] of [
      [1000, 2],
      [2000, 3],
      [4000, 4],
    ]) {
      await vi.advanceTimersByTimeAsync(wait - 1)
      expect(calls).toHaveLength(attempts - 1)
      await vi.advanceTimersByTimeAsync(1)
      expect(calls).toHaveLength(attempts)
    }
  })

  it("drops the batch with a warning after three retries", async () => {
    responses = [
      json({}, 500),
      json({}, 500),
      json({}, 500),
      json({}, 500),
      json({}, 500),
    ]
    const summerbase = new Summerbase({
      apiKey: "sb_test_secret",
      currencyCode: "USD",
    })
    summerbase.track(event)
    await vi.advanceTimersByTimeAsync(500)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(calls).toHaveLength(4)
    expect(console.warn).toHaveBeenCalledOnce()
  })

  it("honors Retry-After on a 429", async () => {
    responses = [json({}, 429, { "retry-after": "7" })]
    const summerbase = new Summerbase({
      apiKey: "sb_test_secret",
      currencyCode: "USD",
    })
    summerbase.track(event)
    await vi.advanceTimersByTimeAsync(500)
    await vi.advanceTimersByTimeAsync(6999)
    expect(calls).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(calls).toHaveLength(2)
  })

  it("honors Retry-After given as a date", async () => {
    responses = [
      json({}, 503, { "retry-after": "Tue, 15 Dec 2026 10:00:05 GMT" }),
    ]
    const summerbase = new Summerbase({
      apiKey: "sb_test_secret",
      currencyCode: "USD",
    })
    summerbase.track(event)
    await vi.advanceTimersByTimeAsync(500)
    await vi.advanceTimersByTimeAsync(4499)
    expect(calls).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(calls).toHaveLength(2)
  })

  it("does not retry a 4xx and warns once", async () => {
    responses = [json({ error: "invalid currency_code" }, 422)]
    const summerbase = new Summerbase({
      apiKey: "sb_test_secret",
      currencyCode: "USD",
    })
    summerbase.track(event)
    await vi.advanceTimersByTimeAsync(500)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(calls).toHaveLength(1)
    expect(console.warn).toHaveBeenCalledOnce()
    expect(String(vi.mocked(console.warn).mock.calls[0][1])).toContain("422")
  })

  it("logs nothing when warnings is null", async () => {
    responses = [
      json({ accepted: 1, deduplicated: 0, refused: 0, warnings: null }),
    ]
    const summerbase = new Summerbase({
      apiKey: "sb_test_secret",
      currencyCode: "USD",
    })
    summerbase.track(event)
    await summerbase.flush()
    expect(calls).toHaveLength(1)
    expect(console.warn).not.toHaveBeenCalled()
  })

  it("logs warnings in the response", async () => {
    responses = [
      json({
        accepted: 1,
        deduplicated: 0,
        refused: 0,
        warnings: [
          {
            code: "property_type_mismatch",
            field: "events.1.properties.seats",
            message: "Expected a number.",
          },
          {
            code: "occurred_at_in_future",
            message: "The event is in the future.",
          },
        ],
      }),
    ]
    const summerbase = new Summerbase({
      apiKey: "sb_test_secret",
      currencyCode: "USD",
    })
    summerbase.track({ ...event, idempotency_key: "first" })
    summerbase.track({
      ...event,
      event_type: "seat_change",
      idempotency_key: "second",
    })
    await summerbase.flush()
    expect(vi.mocked(console.warn).mock.calls).toEqual([
      [
        "Summerbase: events.1.properties.seats: Expected a number. (property_type_mismatch, event_type seat_change, idempotency_key second)",
      ],
      ["Summerbase: The event is in the future. (occurred_at_in_future)"],
    ])
  })

  it("throws when the API key is missing or empty", () => {
    expect(() => new Summerbase({ apiKey: "", currencyCode: "USD" })).toThrow(
      "apiKey is missing",
    )
    expect(() => new Summerbase({} as never)).toThrow("apiKey is missing")
    expect(() => new Summerbase(undefined as never)).toThrow(
      "apiKey is missing",
    )
  })

  it("throws unless currencyCode has 3 characters", () => {
    for (const currencyCode of ["", "US", "USDX", undefined]) {
      expect(
        () =>
          new Summerbase({
            apiKey: "sb_test_secret",
            currencyCode: currencyCode as string,
          }),
      ).toThrow("currencyCode must be the 3-letter ISO 4217 code")
    }
    // The API upcases codes, so lowercase is fine.
    expect(
      () => new Summerbase({ apiKey: "sb_test_secret", currencyCode: "usd" }),
    ).not.toThrow()
  })

  it("fills in the client's currencyCode, and a per-event one wins", async () => {
    const summerbase = new Summerbase({
      apiKey: "sb_test_secret",
      currencyCode: "EUR",
    })
    summerbase.track({ event_type: "text_generation", cost: "1" })
    summerbase.track({
      event_type: "text_generation",
      cost: "2",
      currency_code: "USD",
    })
    await summerbase.flush()
    const sent = bodyOf(calls[0]).events.map(
      (e: { currency_code: string }) => e.currency_code,
    )
    expect(sent).toEqual(["EUR", "USD"])
  })

  it("sends nothing when disabled", async () => {
    const waited: Promise<unknown>[] = []
    const summerbase = new Summerbase({
      apiKey: "",
      currencyCode: "",
      disabled: true,
      waitUntil: (promise) => waited.push(promise),
    })
    summerbase.track(event)
    summerbase.track(event)
    await vi.advanceTimersByTimeAsync(10_000)
    await summerbase.flush()
    expect(calls).toHaveLength(0)
    expect(waited).toHaveLength(0)
    expect(console.warn).not.toHaveBeenCalled()
  })

  it("sends a number cost as a number", async () => {
    const summerbase = new Summerbase({
      apiKey: "sb_test_secret",
      currencyCode: "USD",
    })
    summerbase.track({ ...event, cost: -1.25, customer_id: null })
    await summerbase.flush()
    const [sent] = bodyOf(calls[0]).events
    expect(sent.cost).toBe(-1.25)
    expect(sent.customer_id).toBeNull()
  })

  it("keeps each event's track time through a delayed retry", async () => {
    responses = [json({}, 503, { "retry-after": "120" })]
    const summerbase = new Summerbase({
      apiKey: "sb_test_secret",
      currencyCode: "USD",
    })
    summerbase.track(event)
    await vi.advanceTimersByTimeAsync(300)
    // A caller's own time is not part of the type, and is ignored if passed anyway.
    // @ts-expect-error
    summerbase.track({ ...event, occurred_at: "2020-01-01T00:00:00Z" })
    await vi.advanceTimersByTimeAsync(200)
    await vi.advanceTimersByTimeAsync(120_000)
    expect(calls).toHaveLength(2)
    for (const call of calls) {
      expect(
        bodyOf(call).events.map((e: { occurred_at: string }) => e.occurred_at),
      ).toEqual(["2026-12-15T10:00:00.000Z", "2026-12-15T10:00:00.300Z"])
    }
  })

  it("never throws from track", () => {
    const summerbase = new Summerbase({
      apiKey: "sb_test_secret",
      currencyCode: "USD",
      waitUntil: () => {
        throw new Error("outside a request")
      },
    })
    expect(() => summerbase.track(event)).not.toThrow()
    expect(() => summerbase.track(null as never)).not.toThrow()
  })
})
