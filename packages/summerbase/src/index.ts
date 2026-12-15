// The Summerbase SDK. This first version only sends events, queued and batched.

const MAX_BATCH = 1000
const FLUSH_DELAY_MS = 500
const MAX_RETRIES = 3

/** A property value. The API allows at most 50 properties per event. */
export type PropertyValue = string | number | boolean | null

/** One cost event, with field names as the API has them. track stamps it with the time it is called. */
export interface SummerbaseEvent {
  /** What happened, such as "text_generation". 1 to 255 characters. */
  event_type: string
  /** The cost, up to 9 decimal places. A string is sent exactly as written. Zero and negative are allowed. */
  cost: string | number
  /** ISO 4217 currency code, such as "EUR". Defaults to the client's currencyCode. */
  currency_code?: string
  /** A Summerbase customer id or "<source>:<external_id>". Leave out or null for a shared cost. */
  customer_id?: string | null
  /** 1 to 255 characters. A resend with the same key within 7 days is skipped. Defaults to a random key. */
  idempotency_key?: string
  /** At most 50 properties. */
  properties?: Record<string, PropertyValue>
}

/** The request body of POST /v1/events: https://summerbase.com/docs/api/operations/create-events */
export interface EventsRequest {
  events: Array<
    SummerbaseEvent & {
      currency_code: string
      /** ISO 8601. The API defaults it to when the request arrives. */
      occurred_at?: string
      idempotency_key: string
    }
  >
  on_warning?: "warn" | "error"
}

/** The response body of POST /v1/events. */
export interface EventsResponse {
  accepted: number
  deduplicated: number
  /** Events not saved because of a value the API can't use. Each has a warning. */
  refused: number
  /** Null or missing when there are none. */
  warnings?: EventsWarning[] | null
}

/** A problem with an accepted event, such as a property of the wrong type. */
export interface EventsWarning {
  /** What a client branches on, such as "property_type_mismatch". */
  code: string
  /** The input it came from, starting with the event's index in the batch, such as "events.0.properties.seats". */
  field?: string | null
  /** One sentence. */
  message: string
}

export interface SummerbaseOptions {
  /** Your secret API key. The constructor throws when it's empty, unless disabled. */
  apiKey: string
  /** The ISO 4217 currency code, such as "USD", for events that give none. The constructor throws unless it has 3 characters, or the client is disabled. */
  currencyCode: string
  /** The API's root. Defaults to "https://api.summerbase.com". */
  baseUrl?: string
  /** Makes track and flush do nothing, for development and tests. */
  disabled?: boolean
  /** Keeps a serverless function alive until a send finishes, such as `waitUntil` from `@vercel/functions`. */
  waitUntil?: (promise: Promise<unknown>) => void
}

type QueuedEvent = EventsRequest["events"][number]

export class Summerbase {
  private readonly apiKey: string
  private readonly currencyCode: string
  private readonly baseUrl: string
  private readonly disabled: boolean
  private readonly waitUntil?: (promise: Promise<unknown>) => void
  private buffer: QueuedEvent[] = []
  private scheduled?: {
    timer: ReturnType<typeof setTimeout>
    resolve: (sent: Promise<void>) => void
  }
  private readonly inFlight = new Set<Promise<void>>()

  constructor(options: SummerbaseOptions) {
    if (!options?.apiKey && !options?.disabled) {
      throw new Error(
        "Summerbase: apiKey is missing. Pass disabled: true to send nothing.",
      )
    }
    if (options.currencyCode?.length !== 3 && !options.disabled) {
      throw new Error(
        'Summerbase: currencyCode must be the 3-letter ISO 4217 code of your costs, such as "USD".',
      )
    }
    this.apiKey = options.apiKey
    this.currencyCode = options.currencyCode
    this.baseUrl = (options.baseUrl ?? "https://api.summerbase.com").replace(
      /\/+$/,
      "",
    )
    this.disabled = options.disabled ?? false
    this.waitUntil = options.waitUntil
  }

  /** Buffers an event to send within half a second. Returns at once and never throws. */
  track(event: SummerbaseEvent): void {
    try {
      if (this.disabled) return
      const { idempotency_key, ...rest } = event
      this.buffer.push({
        ...rest,
        currency_code: rest.currency_code || this.currencyCode,
        occurred_at: new Date().toISOString(),
        idempotency_key: idempotency_key ?? randomKey(),
      })
      if (this.buffer.length >= MAX_BATCH) {
        this.send()
      } else if (!this.scheduled) {
        this.schedule()
      }
    } catch (error) {
      console.warn("Summerbase: could not track event", error)
    }
  }

  /** Sends every buffered event and waits for all sends to finish. Never rejects. */
  async flush(): Promise<void> {
    while (this.buffer.length > 0 || this.scheduled) this.send()
    await Promise.all(this.inFlight)
  }

  private schedule(): void {
    const sent = new Promise<void>((resolve) => {
      this.scheduled = {
        timer: setTimeout(() => this.send(), FLUSH_DELAY_MS),
        resolve,
      }
    })
    try {
      this.waitUntil?.(sent)
    } catch (error) {
      console.warn("Summerbase: waitUntil failed", error)
    }
  }

  private send(): void {
    const scheduled = this.scheduled
    if (scheduled) {
      clearTimeout(scheduled.timer)
      this.scheduled = undefined
    }
    const batch = this.buffer.splice(0, MAX_BATCH)
    const sent = batch.length > 0 ? this.deliver(batch) : Promise.resolve()
    this.inFlight.add(sent)
    sent.then(() => this.inFlight.delete(sent))
    scheduled?.resolve(sent)
  }

  private request(
    path: string,
    init: RequestInit & { headers?: Record<string, string> },
  ): Promise<Response> {
    return fetch(`${this.baseUrl}${path}`, {
      ...init,
      headers: { ...init.headers, authorization: `Bearer ${this.apiKey}` },
    })
  }

  private async deliver(events: QueuedEvent[]): Promise<void> {
    const body = JSON.stringify({ events } satisfies EventsRequest)
    for (let attempt = 0; ; attempt++) {
      let reason: unknown
      let retryAfter: number | undefined
      try {
        const response = await this.request("/v1/events", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body,
        })
        if (response.ok) {
          const result = (await response.json().catch(() => undefined)) as
            | EventsResponse
            | undefined
          for (const warning of result?.warnings ?? []) {
            const field = warning.field ? `${warning.field}: ` : ""
            // The field starts with the event's index in the batch, which the caller never saw.
            const index = warning.field?.match(/^events\.(\d+)\./)?.[1]
            const event =
              index === undefined ? undefined : events[Number(index)]
            const found = event
              ? `, event_type ${event.event_type}, idempotency_key ${event.idempotency_key}`
              : ""
            console.warn(
              `Summerbase: ${field}${warning.message} (${warning.code}${found})`,
            )
          }
          return
        }
        reason = `HTTP ${response.status} ${await response.text().catch(() => "")}`
        if (response.status !== 429 && response.status < 500) {
          console.warn(`Summerbase: dropped ${events.length} events:`, reason)
          return
        }
        retryAfter = parseRetryAfter(response.headers.get("retry-after"))
      } catch (error) {
        reason = error
      }
      if (attempt === MAX_RETRIES) {
        console.warn(
          `Summerbase: dropped ${events.length} events after ${MAX_RETRIES} retries:`,
          reason,
        )
        return
      }
      const delay = retryAfter ?? 1000 * 2 ** attempt
      await new Promise((resolve) => setTimeout(resolve, delay))
    }
  }
}

function parseRetryAfter(value: string | null): number | undefined {
  if (!value) return undefined
  const seconds = Number(value)
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000)
  const date = Date.parse(value)
  return Number.isNaN(date) ? undefined : Math.max(0, date - Date.now())
}

function randomKey(): string {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID()
  // Node 18 has no global crypto in ES modules.
  let key = ""
  for (let i = 0; i < 32; i++)
    key += Math.floor(Math.random() * 16).toString(16)
  return key
}
