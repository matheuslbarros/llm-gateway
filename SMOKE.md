# Live smoke checks

Every test in this repo runs offline against a fake server. These checks use the real OpenAI API and a real MongoDB, so they cost a few cents. Run them in order; each one says what you should see.

Before you start: `npm install`, `cp .env.example .env`, and set `OPENAI_API_KEY` in `.env`.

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

If any step fails, note the step number and what you saw.
