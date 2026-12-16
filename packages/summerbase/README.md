# summerbase

The Summerbase SDK for Node.js and other server runtimes: Edge, Bun, Deno and Workers. It has no dependencies and needs only `fetch` (Node 18 or later).

`summerbase` will grow to cover the whole Summerbase API. This first version only sends events, queued and batched.

[Sending costs from your code](https://summerbase.com/docs/cost-tracking/custom) explains what to track, which customer ID and idempotency key to use, and how to wrap your model calls so none is missed. Read it alongside this README.

**Use it on servers only.** The API key is secret, so never ship it to a browser.

**This is 0.x while the Summerbase API is a preview**, so a minor version may break.

## Setup

```sh
npm install summerbase
```

Create one client and share it:

```ts
import { Summerbase } from "summerbase"

export const summerbase = new Summerbase({
  apiKey: process.env.SUMMERBASE_API_KEY!,
  currencyCode: "USD",
})
```

`apiKey` and `currencyCode` are required. The constructor throws when the key is missing or empty, or when `currencyCode` isn't 3 characters. `currencyCode` is the ISO 4217 code of your costs; an event that gives no `currency_code` gets it.

To send nothing, such as in development or tests, pass `disabled: true`; then `track` and `flush` do nothing, and the key and currency may be empty:

```ts
export const summerbase = new Summerbase({
  apiKey: process.env.SUMMERBASE_API_KEY ?? "",
  currencyCode: "USD",
  disabled: !process.env.SUMMERBASE_API_KEY,
})
```

### Serverless functions

A serverless function can stop as soon as it returns, before queued events are sent. Pass your platform's `waitUntil` so it keeps running until the send finishes. On Vercel:

```ts
import { waitUntil } from "@vercel/functions"
import { Summerbase } from "summerbase"

export const summerbase = new Summerbase({
  apiKey: process.env.SUMMERBASE_API_KEY!,
  currencyCode: "USD",
  waitUntil,
})
```

In a short-lived script, call `await summerbase.flush()` before it exits to send what's left.

## Tracking events

```ts
summerbase.track({
  event_type: "text_generation",
  cost: "0.0123",
  customer_id: "acme:42",
  idempotency_key: generation.id,
  properties: { feature: "summaries", model: "gpt-5" },
})
```

`track` queues the event and returns at once. It never throws. The queue is sent as one [`POST /v1/events`](https://summerbase.com/docs/api/operations/create-events) when it holds 1,000 events, or half a second after the first one.

Field names match the API.

| Field             | Required | Description                                                                                                          |
| ----------------- | -------- | -------------------------------------------------------------------------------------------------------------------- |
| `event_type`      | yes      | What happened, such as `"text_generation"`. 1 to 255 characters.                                                     |
| `cost`            | yes      | Up to 9 decimal places; zero and negative are allowed. Pass a string, which is sent exactly as written, or a number. |
| `currency_code`   | no       | ISO 4217 code, such as `"EUR"`. Defaults to the client's `currencyCode`.                                             |
| `customer_id`     | no       | A Summerbase customer id or `"<source>:<external_id>"`. Leave it out, or pass `null`, for a shared cost.             |
| `idempotency_key` | no       | 1 to 255 characters. A resend with the same key within 7 days is skipped. Defaults to a random key.                  |
| `properties`      | no       | Up to 50 values: strings, numbers, booleans or `null`.                                                               |

Send `cost` as a string when you can, such as the decimal string a provider or router reports. A JavaScript number can't hold every decimal exactly, so a tiny cost may lose precision on the way.

`track` stamps each event with the time it is called, so the event keeps that time however late it is sent, retries included. It takes no time of its own.

## Delivery

A network error, 5xx or 429 retries the same batch up to three times, waiting 1, 2 and then 4 seconds, or after `Retry-After` when the response has one. Every event keeps its idempotency key across retries, so a retry never counts twice. After the last retry, or on any other 4xx, the batch is dropped with `console.warn`.

Warnings in the API's response are logged with `console.warn` too, with the field they came from and the event's type and idempotency key:

```text
Summerbase: events.0.properties.seats: `seats` holds number values in this source, and `one` is not one. (property_type_mismatch, event_type seat_change, idempotency_key 3f1c…)
```

The field starts with the event's index in the batch the SDK sent, so use the idempotency key to find the event.

## Contributing

From the repository root, `npm run check`, `npm test` and `npm run build` cover every package.

### End-to-end test

`npm run test:e2e` sends events through the SDK to a real Summerbase API. It checks that a new batch is accepted, that the same batch sent again is deduplicated, and that a property sent as a number and then as text comes back as a warning. It never runs as part of `npm test` or CI.

Run it in `packages/summerbase` against a test project, ideally on a local Summerbase server:

```sh
SUMMERBASE_E2E_API_KEY=sb_... SUMMERBASE_E2E_BASE_URL=http://localhost:4000 npm run test:e2e
```

`SUMMERBASE_E2E_BASE_URL` defaults to `https://api.summerbase.com`. Without `SUMMERBASE_E2E_API_KEY` the test fails.
