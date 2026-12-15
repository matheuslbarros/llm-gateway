# llm-gateway

> **For study and experimentation only.** This is a personal learning project for understanding how LLM gateways and observability tools such as LangSmith work. It is not production software. Expect breaking changes, rough edges and missing safety features. Run it on your own machine, and don't put it in front of real users or data you care about.

A local gateway that sits between your agent and OpenAI, Anthropic or OpenRouter, records every call in full, and a dashboard where you follow a whole agent session step by step: what it cost, whether it worked, which tools it called, and where it looped, retried, failed or got cut off.

![The dashboard replaying an agent session: three model calls and five tool steps fill a timeline, one call fails with a 503 and falls back to Claude, the cost and token totals add up, and a Retry storm flag appears](docs/session.svg)

## Status

| #   | Milestone                         | State                                                                                 |
| --- | --------------------------------- | ------------------------------------------------------------------------------------- |
| 0   | Monorepo, projects and keys       | Done                                                                                  |
| 1   | Streaming proxy with recording    | Done: Chat Completions and Responses, streamed or not                                 |
| 2   | Dashboard                         | Done: projects, sessions, session timeline, call detail                               |
| 3   | Tool steps, prices and cost       | Done: tool steps inferred from calls, dated prices, cost per call and per session     |
| 4   | Anthropic and OpenRouter          | Done: Anthropic's own Messages API, Chat Completions translated to Claude, OpenRouter |
| 5   | Retries, fallback, breaker        | Done: retries with backoff, timeouts, fallback chains, a circuit breaker per provider |
| 6   | Overview and Providers screens    | Done: cost, calls and latency per day and per model; provider health                  |
| 7   | Pattern flags and Issues          | Done: eight patterns, an Issues screen and per-project limits                         |
| 8   | Live updates                      | Done: pages update as calls arrive, over server-sent events                           |
| 9   | Events endpoint for exact timings | Done: `POST /v1/events` for exact tool times and the app's own steps                  |
| 10  | Search, stored messages, alerts   | Done: session search and saved filters, repeated messages stored once, alerts         |

Every test runs offline against a fake provider (119 tests). Nothing has run against a real provider or a real MongoDB yet. [SMOKE.md](SMOKE.md) lists the live checks, in order.

## How it fits together

```
your agent ──▶ gateway :4000 ──▶ OpenAI / Anthropic / OpenRouter
   │              │
   │ /v1/events   ▼
   └────────▶  MongoDB ◀── dashboard :3000 (reads the gateway's /api, live over SSE)
```

- **`packages/gateway`**: an Express service. It passes each request to the provider and streams the answer back as it arrives. When the answer ends, or the client hangs up, it writes one call record with the full request and response, tokens, cost, timings and status. A read API under `/api` feeds the dashboard.
- **`apps/dashboard`**: a Next.js app, dark mode first.
- **`packages/shared`**: the types both sides use.
- **`packages/fake-provider`**: a small server that answers like OpenAI and Anthropic, so every test runs offline.

### What a record holds

A project holds sessions, a session holds turns, and a turn holds LLM calls and the tool steps between them.

- **Session:** taken from the `x-gateway-session` header if the client sends one. Otherwise from the request's `prompt_cache_key`, which the harness already sets once per session. Otherwise it's a guess from the system prompt and the first user message.
- **Turn:** a call whose last message is from the user starts a new turn, unless it repeats a call that just failed, which makes it a retry in the same turn.
- **Tool step:** the gateway never sees a tool run, but it sees both ends. Call N's answer asks for a tool, and call N+1's request carries its result. The step's duration is the gap between the two calls, so it's approximate (shown with ≈) unless the app reports the exact time through `/v1/events`.
- **Cost:** from the usage the provider returns and the prices you enter on the Prices page, with cached input and cache writes priced on their own. No prices ship with the repo. Saving a price fills in the cost of earlier calls that had none. A price can also carry the model's context window, which the "context near limit" check uses.
- **Bodies:** full request and response bodies are kept. Agents resend the whole conversation on every call, so each message of 200 bytes or more is stored once per project and the bodies point to it. Opening a call puts the messages back.
- **Secrets:** API keys and `Authorization` headers are never stored. Project keys (`gw_...`) are kept only as a hash.

The gateway never rewrites a prompt, because that would break the provider's prompt caching. For streamed Chat Completions it adds `stream_options.include_usage` when the client left it out, because without it the stream carries no token counts.

## Getting started

You need Node 22.18 or later and Docker.

```sh
npm install
cp .env.example .env          # then set the provider keys you have
docker compose up -d          # MongoDB on 127.0.0.1:27017
npm run gateway               # http://127.0.0.1:4000
npm run project:create -- "Agent harness"   # prints the project key once
npm run dashboard             # http://localhost:3000
```

To look around without a key or a database, run `npm run demo` in one terminal and `npm run dashboard` in another. The demo keeps four made-up sessions in memory, with made-up prices, one fallback, a tool loop and a few alerts, and adds a call to a fifth session every 10 seconds so you can watch live updates.

With MongoDB, everything you record stays, so you can stop the gateway, come back later and open the same sessions again. Retention deletes sessions whose last call is older than 30 days by default; change it per project on the Settings tab.

## Connecting the harness

The harness needs no code change. Point its OpenAI client at the gateway and give it the project key instead of your OpenAI key:

```sh
export OPENAI_BASE_URL=http://127.0.0.1:4000/v1
export OPENAI_API_KEY=gw_...   # the project key; your real keys live only in the gateway's .env
```

The harness uses the Responses API and sends `prompt_cache_key` once per session, so its sessions group on their own.

## Routes the gateway serves

| Route                       | For                                                                |
| --------------------------- | ------------------------------------------------------------------ |
| `POST /v1/chat/completions` | OpenAI Chat Completions; also reaches Claude and OpenRouter models |
| `POST /v1/responses`        | OpenAI Responses (OpenAI only)                                     |
| `POST /v1/messages`         | Anthropic's own Messages API, for clients built on Anthropic's SDK |
| `POST /v1/events`           | Exact timings and the app's own steps (see below)                  |
| `GET /health`               | Is it up, and which store                                          |
| `/api/...`                  | The dashboard's API, protected by `ADMIN_TOKEN` when it's set      |

Every proxied answer carries `x-gateway-request-id`, `x-gateway-session-id`, `x-gateway-attempts` and `x-gateway-target` headers.

### Which provider answers

1. A name from the routes file (`ROUTES_FILE`, see `routes.example.json`) gives a chain of up to three targets, tried in order.
2. `provider/model` goes to that provider, such as `anthropic/claude-opus-5-5` or `openrouter/meta-llama/llama-4`.
3. A `claude-` model goes to Anthropic, and so does anything sent to `/v1/messages`.
4. Anything else goes to `defaultProvider` (OpenAI unless the routes file says otherwise).

Targets whose key isn't set, or that can't answer the client's API, are skipped.

### Retries, fallback and the breaker

A 429, a 5xx, a timeout or a dropped connection is retried with backoff (honouring `retry-after`), then the next target in the chain is tried. Fallback only happens before the answer starts: once a stream has begun, an error goes to the client. After `BREAKER_FAILURES` failures in a row a provider's breaker opens and the provider is skipped for `BREAKER_COOLDOWN_MS`, then one call tests it. Every try is recorded on the call and shown in its detail.

### Reporting steps with `/v1/events`

The gateway only guesses how long a tool took. An app that knows can say so, and can also report its own steps (loading memory, waiting for the user). Send the project key as with any call:

```sh
curl -s http://127.0.0.1:4000/v1/events \
  -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{
    "session": "smoke-chat",
    "events": [
      { "name": "read_file", "toolCallId": "call_abc", "startedAt": "2026-12-15T10:00:00.000Z",
        "endedAt": "2026-12-15T10:00:00.140Z", "status": "ok" },
      { "name": "load project memory", "startedAt": "2026-12-15T09:59:59.000Z",
        "endedAt": "2026-12-15T09:59:59.180Z", "attributes": { "files": 2 } }
    ]
  }'
```

`session` is the same value as the `x-gateway-session` header. For sessions grouped by `prompt_cache_key`, send that key and `"sessionSource": "cache_key"`. An event with `toolCallId` gives that tool step its exact time and status; one without it shows as an app step on the timeline. Up to 100 events per request; times need a time zone (`Z` or an offset).

## The dashboard

- **Projects** and each project's **Sessions**, with search (title, key, and what was said), filters for model, errors and minimum cost, and saved filters.
- **Session**: totals, then a timeline of turns, LLM calls, tool steps and app steps; click anything for its detail.
- **Call**: the chat as the model saw it, the raw request and response, tokens, cost and every try.
- **Overview**: cost, calls, tokens and latency per day, by model and by provider. Days follow `DASHBOARD_TIME_ZONE`, or the machine's time zone.
- **Issues**: sessions that hit one of the eight patterns: tool loop, tool errors in a row, runaway turn, retry storm, cut-off answer, context near the limit, lost prompt cache, costly session. The limits are on the project's **Settings** tab.
- **Providers**: tries, failures, timeouts and breaker state for each provider.
- **Prices**: per-million prices by model, dated, with an optional context window.
- **Alerts**: serious issues (tool loops, tool errors in a row, runaway turns) raise an alert by default. On the Settings tab you can add a cost limit for one session, a daily limit in your time zone, and a webhook that gets each alert as a JSON POST (Slack incoming webhooks work as is). Each alert is raised once; the top bar shows how many are unread.

Pages with live data show a Live switch; they update as calls, steps and alerts arrive.

## Configuration

Everything is in `.env.example`. The ones you're most likely to change:

| Variable                                                            | What it does                                                 |
| ------------------------------------------------------------------- | ------------------------------------------------------------ |
| `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `OPENROUTER_API_KEY`         | The gateway's own keys. Leave one empty to switch it off     |
| `STORE`, `MONGODB_URI`                                              | `mongo` (default) or `memory` (lost on restart)              |
| `ROUTES_FILE`                                                       | Model names with fallback chains, and the default provider   |
| `RETRY_*`, `ATTEMPT_TIMEOUT_MS`, `REQUEST_DEADLINE_MS`, `BREAKER_*` | Retries, timeouts and the breaker                            |
| `ADMIN_TOKEN`                                                       | Protects `/api`; set the same value for the dashboard        |
| `GATEWAY_URL`, `DASHBOARD_TIME_ZONE`                                | For the dashboard: where the gateway is, and how to cut days |

## Scripts

| Script                             | What it does                                      |
| ---------------------------------- | ------------------------------------------------- |
| `npm run gateway`                  | Starts the gateway with `.env`                    |
| `npm run dashboard`                | Starts the dashboard in development mode          |
| `npm run project:create -- "Name"` | Creates a project and prints its key once         |
| `npm run demo`                     | Gateway with made-up sessions, no key or database |
| `npm test`                         | All tests, offline                                |
| `npm run typecheck`                | TypeScript for every package                      |
| `npm run lint` / `npm run format`  | Biome                                             |
| `npm run readme:svg`               | Redraws `docs/session.svg`, the README animation  |

## Known limits

- Chat Completions sent to a Claude model are translated. What has no Claude equivalent is dropped: `temperature`, `top_p` and other sampling settings (new Claude models refuse them), `n`, `logprobs`, `seed` and audio. `tool_choice: "required"` becomes Anthropic's `any`, which Claude Opus 5.5 refuses; use `auto` with that model.
- The Responses API only goes to OpenAI.
- Whether a tool result is an error is a guess from its first words, unless the app reports it through `/v1/events`.
- A session guessed from the prompt can merge two runs that start with the same words.
- Live updates and the breaker live in the gateway's memory: a restart resets them.
- Alerts are checked inside the gateway after each call, so none are raised while it's stopped. The webhook gets one try with a 5-second timeout.
- `ADMIN_TOKEN` is the only protection on `/api`. Keep the gateway on `127.0.0.1`.
