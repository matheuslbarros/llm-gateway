# Live smoke checks

Every test in this repo runs offline against a fake server. These checks use the real provider APIs and a real MongoDB, so they cost a few cents. Run them in order; each one says what you should see. Steps 1 to 8 need only OpenAI; steps 9 to 11 need the Anthropic and OpenRouter keys.

Before you start: `npm install`, `cp .env.example .env`, and set `OPENAI_API_KEY`, `ANTHROPIC_API_KEY` and `OPENROUTER_API_KEY` in `.env`.

## 1. MongoDB and the gateway start

```sh
docker compose up -d
npm run gateway
curl http://127.0.0.1:4000/health
```

You should see `"status":"ok"` and `"store":"mongo"` in the answer, and no errors in the gateway's terminal.

## 2. A project and its key

```sh
npm run project:create -- "Smoke test"
```

You should see the project id and a key that starts with `gw_`. Keep the key for the next steps. Stop and start the gateway, then run `npm run dashboard` and open http://localhost:3000: the project should still be listed, which shows MongoDB kept it.

## 3. Chat Completions, streamed and not

```sh
KEY=gw_...   # from step 2
curl -s http://127.0.0.1:4000/v1/chat/completions \
  -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{"model":"gpt-5.4-nano","messages":[{"role":"user","content":"Say hi in three words."}]}'

curl -sN http://127.0.0.1:4000/v1/chat/completions \
  -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -H "x-gateway-session: smoke-chat" \
  -d '{"model":"gpt-5.4-nano","stream":true,"messages":[{"role":"user","content":"Count to five."}]}'
```

The first prints one JSON answer, the second prints `data:` lines as they arrive and ends with `data: [DONE]`. In the dashboard, the project should show two sessions, one called `smoke-chat`. Open a call: the Chat, Request and Response tabs should match what you sent and got, and the token counts should not be zero.

## 4. The Responses API, streamed

```sh
curl -sN http://127.0.0.1:4000/v1/responses \
  -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{"model":"gpt-5.4-nano","stream":true,"prompt_cache_key":"smoke-responses","input":"Name two colours."}'
```

You should see `event:` and `data:` lines ending with `response.completed`, and a new session in the dashboard with one call.

## 5. Nothing secret is stored

Open any call's Request tab. It should show no `Authorization` header and no key, neither the `gw_` key nor your OpenAI key.

## 6. The harness through the gateway

In the agent-harness folder:

```sh
export OPENAI_BASE_URL=http://127.0.0.1:4000/v1
export OPENAI_API_KEY=gw_...   # the project key
```

Run the harness and give it a task that reads a file and edits it, as in its own SMOKE.md. In the dashboard you should see one session for the whole run, a turn for each message you typed, the LLM calls in order, and tool steps such as `read_file` between them. Send a second message and check that it joins the same session as a new turn.

## 7. Prices and cost

Open Prices, and add the current per-million prices for the model you used (input, cached input, output), dated today. Take them from OpenAI's pricing page. Go back to the harness session: calls that had no cost should now show one, and the session total should be their sum.

## 8. A cut-off answer and an error

```sh
curl -s http://127.0.0.1:4000/v1/chat/completions \
  -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{"model":"gpt-5.4-nano","max_completion_tokens":16,"messages":[{"role":"user","content":"Write a long story."}]}'

curl -s http://127.0.0.1:4000/v1/chat/completions \
  -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{"model":"no-such-model","messages":[{"role":"user","content":"hi"}]}'
```

The first should show as cut off in its session (amber), and the second as an error (red) with OpenAI's message.

## 9. Claude, two ways

```sh
curl -s http://127.0.0.1:4000/v1/messages \
  -H "x-api-key: $KEY" -H "Content-Type: application/json" -H "anthropic-version: 2023-06-01" \
  -H "x-gateway-session: smoke-claude" \
  -d '{"model":"claude-haiku-5-5","max_tokens":200,"messages":[{"role":"user","content":"Say hi in three words."}]}'

curl -sN http://127.0.0.1:4000/v1/chat/completions \
  -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -H "x-gateway-session: smoke-claude" \
  -d '{"model":"claude-haiku-5-5","stream":true,"messages":[{"role":"user","content":"Count to five."}]}'
```

The first answers in Anthropic's own shape, the second as OpenAI `data:` chunks. Both should land in the `smoke-claude` session with provider `anthropic`, token counts that aren't zero, and the "Sent to provider" tab on the second call showing the Anthropic request the gateway built. Add a price for `claude-haiku-5-5` on the Prices page and check the cost fills in.

## 10. OpenRouter

```sh
curl -s http://127.0.0.1:4000/v1/chat/completions \
  -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{"model":"openrouter/openai/gpt-5.4-nano","messages":[{"role":"user","content":"Name a fruit."}]}'
```

You should get an answer, and the call should show provider `openrouter` and model `openai/gpt-5.4-nano`.

## 11. Fallback and the breaker

Make a routes file, `routes.smoke.json`:

```json
{ "aliases": { "smoke": ["openai/gpt-5.4-nano", "anthropic/claude-haiku-5-5"] } }
```

In `.env`, set `ROUTES_FILE=routes.smoke.json` and, for this step only, `OPENAI_UPSTREAM_URL=http://127.0.0.1:9/v1` (nothing listens there, so OpenAI looks down). Restart the gateway and call it with `"model":"smoke"` a few times. Each answer should come from Claude, with the response header `x-gateway-target` naming `anthropic`, and each call's detail should list the failed OpenAI tries before the Claude one. After five failures in a row, Providers should show OpenAI's breaker open, and the next calls should skip OpenAI at once. Put `OPENAI_UPSTREAM_URL` back to `https://api.openai.com/v1` and restart when you're done.

## 12. Overview, Issues and Providers

Open the project's Overview: today should show the calls and cost from the steps above, split by model and provider. Open Issues and Providers; neither should show an error. Ask the harness something that makes it read the same file several times, then check Issues for a tool loop.

## 13. Live updates

Keep a session page open in the dashboard and send another call with the same `x-gateway-session`. The page should show the new call within a second or two, without reloading, and the switch at the top should read Live.

## 14. Exact timings with `/v1/events`

Take a tool call id from a harness session (open a tool step; its id starts with `call_`) and send:

```sh
curl -s http://127.0.0.1:4000/v1/events \
  -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{"session":"<the session key>","sessionSource":"cache_key","events":[
        {"name":"read_file","toolCallId":"call_...","startedAt":"2026-12-15T10:00:00.000Z","endedAt":"2026-12-15T10:00:00.140Z"},
        {"name":"load memory","startedAt":"2026-12-15T09:59:59.000Z","endedAt":"2026-12-15T09:59:59.180Z"}]}'
```

You should get `{"accepted":2,...}`. On the session page, the tool step should show 140 ms with a "timed by the app" badge, and "load memory" should appear as an app step.

## 15. Search and saved filters

On the project's Sessions page, search for a word you typed in step 3. Only that session should be left. Save the search as a filter, reload, and check the filter chip is still there and works.

## 16. Alerts

On the project's Settings tab, set "One session costs more than" to `0.0001` and save. Send one more call to any session that has a price. Within a few seconds, Alerts in the top bar should show `1`, and the Alerts page should list a session cost alert that links to the session. To try the webhook, put a URL from a request-catcher site you trust in the Webhook field; it should get a JSON POST with a `text` and an `alert`.

## 17. Everything is still there after a restart

Stop the gateway and the dashboard, start them again, and open the sessions from the steps above. Every call, tool step, alert and body should still be there, including the long messages of the harness session (they are stored once and put back when you open a call).

If any step fails, note the step number and what you saw.
