# llm-gateway

> **For study and experimentation only.** This is a personal learning project for understanding how LLM gateways and observability tools such as LangSmith work. It is not production software. Expect breaking changes, rough edges and missing safety features. Run it on your own machine, and don't put it in front of real users or data you care about.

A local gateway that sits between your agent and OpenAI, records every call in full, and a dashboard where you follow a whole agent session step by step: what it cost, whether it worked, which tools it called, and where it failed, retried or got cut off.

## Status

| #   | Milestone                         | State                                                                                       |
| --- | --------------------------------- | ------------------------------------------------------------------------------------------- |
| 0   | Monorepo, projects and keys       | Done. Docker Compose with MongoDB is written but not yet started on a real machine          |
| 1   | Streaming proxy with recording    | Done: Chat Completions and Responses, streamed or not, tested offline against a fake server |
| 2   | Dashboard                         | Done: projects, sessions, session timeline, call detail; checked with tests and a build     |
| 3   | Tool steps, prices and cost       | Done: tool steps inferred from calls, dated prices, cost per call and per session           |
| 4   | Anthropic and OpenRouter adapters | Not started                                                                                 |
| 5   | Retries, fallback, breaker        | Not started                                                                                 |
| 6   | Overview and Providers screens    | Not started                                                                                 |
| 7   | Pattern detectors and Issues      | Not started                                                                                 |
| 8   | Live updates                      | The session pages refresh every 4 seconds for now                                           |
| 9   | Events endpoint for exact timings | Not started                                                                                 |
| 10  | Search, dedup and alerts          | Not started                                                                                 |

Nothing here has run against the real OpenAI API or a real MongoDB yet. [SMOKE.md](SMOKE.md) lists the live checks.

## How it fits together

```
your agent ──▶ gateway :4000 ──▶ OpenAI
                  │
                  ▼
               MongoDB ◀── dashboard :3000 (reads the gateway's /api)
```

- **`packages/gateway`**: an Express service. `POST /v1/chat/completions` and `POST /v1/responses` pass the request to OpenAI unchanged and stream the answer back as it arrives. When the answer ends, or the client hangs up, it writes one call record with the full request and response, tokens, cost, timings and status. A read API under `/api` feeds the dashboard.
- **`apps/dashboard`**: a Next.js app, dark mode first. The session page shows the totals, then a timeline of turns, LLM calls and tool steps, and the detail of whatever you click.
- **`packages/shared`**: the types both sides use.
- **`packages/fake-provider`**: a small server that answers like OpenAI, so every test runs offline.

### What a record holds

A project holds sessions, a session holds turns, and a turn holds LLM calls and the tool steps between them.

- **Session:** taken from the `x-gateway-session` header if the client sends one. Otherwise from the request's `prompt_cache_key`, which the harness already sets once per session. Otherwise it's a guess from the system prompt and the first user message.
- **Turn:** a call whose last message is from the user starts a new turn, unless it repeats a call that just failed, which makes it a retry in the same turn.
- **Tool step:** the gateway never sees a tool run, but it sees both ends. Call N's answer asks for a tool, and call N+1's request carries its result. The step's duration is the gap between the two calls, so it's approximate.
- **Cost:** from the usage OpenAI returns and the prices you enter on the Prices page, with cached input and cache writes priced on their own. No prices ship with the repo. Saving a price fills in the cost of earlier calls that had none.
- **Secrets:** API keys and `Authorization` headers are never stored. Project keys (`gw_...`) are kept only as a hash.

The gateway never rewrites a prompt, because that would break the provider's prompt caching. For streamed Chat Completions it adds `stream_options.include_usage` when the client left it out, because without it the stream carries no token counts.

## Getting started

You need Node 22.18 or later and Docker.

```sh
npm install
cp .env.example .env          # then set OPENAI_API_KEY
docker compose up -d          # MongoDB on 127.0.0.1:27017
npm run gateway               # http://127.0.0.1:4000
npm run project:create -- "Agent harness"   # prints the project key once
npm run dashboard             # http://localhost:3000
```

To look around without a key or a database, run `npm run demo` in one terminal and `npm run dashboard` in another. The demo keeps three made-up sessions in memory, with a made-up model and made-up prices.

## Connecting the harness

The harness needs no code change. Point its OpenAI client at the gateway and give it the project key instead of your OpenAI key:

```sh
export OPENAI_BASE_URL=http://127.0.0.1:4000/v1
export OPENAI_API_KEY=gw_...   # the project key; your real key lives only in the gateway's .env
```

The harness uses the Responses API and sends `prompt_cache_key` once per session, so its sessions group on their own.

## Scripts

| Script                            | What it does                                          |
| --------------------------------- | ----------------------------------------------------- |
| `npm run gateway`                 | Starts the gateway with `.env`                        |
| `npm run dashboard`               | Starts the dashboard in development mode              |
| `npm run project:create -- "Name"` | Creates a project and prints its key once            |
| `npm run demo`                    | Gateway with made-up sessions, no key or database     |
| `npm test`                        | All tests, offline                                    |
| `npm run typecheck`               | TypeScript for every package                          |
| `npm run lint` / `npm run format` | Biome                                                 |

## Known limits

- Only OpenAI is wired up so far; Anthropic and OpenRouter come in milestone 4.
- No retries or fallback yet: an error from OpenAI goes straight back to the client and is recorded.
- Whether a tool result is an error is a guess from its first words.
- A session guessed from the prompt can merge two runs that start with the same words.
- Bodies are stored whole, and each agent call resends the whole conversation, so the database grows fast.
- `ADMIN_TOKEN` is the only protection on `/api`. Keep the gateway on `127.0.0.1`.
