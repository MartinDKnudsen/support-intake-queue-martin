# Approach

## Task 1 — bug fix (warm-up)

**The bug:** `assign()` in `src/server/queue.ts` declared `let i = 0` *inside* the function body and always read `team[i % team.length]`. Since `i` was re-initialized to `0` on every call, `assign()` always returned the first person on the team (e.g. always "Dan" for `network`, never "Eva"), even though a module-level `_rr` counter existed and was being incremented right below it — it was being incremented but never actually used to pick the agent.

**Reproduction:** added a test that calls `assign('network')` four times in a row and asserts that both `'Dan'` and `'Eva'` show up across the calls. Before the fix this test fails deterministically (always `{'Dan'}`, never `{'Eva'}`).

**Fix:** changed `assign()` to read `team[_rr % team.length]` instead of the local, always-reset `i`, so the existing module-level `_rr` counter (which was already being incremented) actually drives round-robin rotation. One-line fix once the bug was isolated.

## Task 2 — the core: LLM-driven intake gate

### Why this shape

The old `assess()` took three pre-filled fields and just checked they were non-empty — it assumed the frontend (or a human) had already done the understanding work. The task asks for the opposite: the *bot* should read free text and decide, on its own, whether it has enough information — and if not, ask something specific rather than a generic "please fill in the missing field."

I split this into two files with a clear seam between them:

- **`src/server/llm.ts`** — everything that's "the LLM's job": interpreting free text, deciding readiness, phrasing follow-up questions, and the anti-hallucination check. This is the file you'd swap out for a real API call later.
- **`src/server/intake.ts`** — the orchestrator. It doesn't know or care whether the gate is a stub or a real LLM; it just calls `gate.extract(messages)`, and — critically — never *trusts* the result without independently re-checking it.

### Why a stub, not a real API call

The case notes explicitly say a stub is fine, and that a stub actually makes the important thing — proving the anti-hallucination guard works — much easier to test, because you can hand the gate a fake implementation that lies on purpose and assert the system doesn't fall for it. A real API call would make that test flaky/slow/non-deterministic and require secrets management for no real benefit at this stage. So:

```ts
export interface LLMGate {
  extract(messages: ChatMessage[]): Promise<LLMExtractResult>
}
```

`extract` is `async` even though `StubLLM` computes everything synchronously under the hood — that's deliberate, so a real network-backed implementation could be substituted later without changing any caller.

### How the stub decides "ready" vs "need more"

`StubLLM` looks only at the concatenated text of the user's turns (not the bot's own prior questions) and applies two keyword tables:

1. **Scope** (`me` / `team` / `all`) — checked first, in that order (broadest wins on ambiguity: "everyone" beats "team" if both appear). If no scope keyword is found at all, it asks: *"Does this issue affect just you, your whole team, or everyone in the company?"*
2. **Category** (`printer` / `login` / `network`) — checked against the same three buckets `queue.ts`'s `TEAMS` map already knows about (so category naturally lines up with existing assignment/routing logic).

If the text is empty, it asks: *"What's going on? Please describe the problem you're experiencing?"* — the very first targeted question.

**Deliberate deviation from a naive 3-required-fields model:** I made `category` *best-effort* rather than a third hard-blocking question. If none of the three known category keywords match, category defaults to `'general'` instead of the bot looping forever. This mirrors something `queue.ts` already does — `TEAMS[category] ?? DEFAULT_TEAM` already falls back to a default team ("Frank") for unrecognized categories. Without this, a perfectly legitimate report like *"my monitor is broken, it only affects me"* would never resolve, because "monitor" isn't a keyword the stub recognizes, and the bot would ask an endless, unanswerable "what kind of issue is this?" question. Treating `description` + `scope` as sufficient (with category as a fallback bucket) means the bot doesn't get stuck on things it simply doesn't have a keyword for — which is a real edge case, not a hypothetical one, and matches task 3's spirit ("a message that already contains enough info" should be recognized as such).

So in practice there are only ever two possible follow-up questions: describe the problem, or say who it affects. Both are targeted at a specific missing concept, not a generic "some information is missing."

### The anti-hallucination guard — the part I think matters most

This is the piece the case explicitly asks to be tested, so I want to explain the reasoning carefully.

A gate that can say "ready, here are the fields" is also a gate that, by construction, *could* say "ready" with values it invented — a real LLM might paraphrase, infer, or outright hallucinate a category or scope that was never actually stated. The fix isn't to trust the gate more; it's to never trust it unconditionally in the first place.

`isGrounded(fields, rawUserText)` in `llm.ts` re-derives evidence independently, using the *same* keyword tables the stub itself uses to extract fields, but running them again against the raw text as a check rather than as a source:

1. `category` must be a valid enum value, and if it's one of the three specific categories (not `'general'`), the category's own keyword regex must actually match the raw text.
2. `affectedScope` must be a valid enum value, and its keyword regex must actually match the raw text.
3. `description` must be non-empty and must appear (case-insensitively) as a substring of what the user actually typed — i.e. it can't be invented text.

Because `StubLLM` derives its own output from these exact tables and copies `description` verbatim, genuine stub output *always* passes this check — there's no risk of the guard rejecting its own honest output. But it's applied uniformly to *any* `LLMGate`, honest or not.

`assess()` in `intake.ts` computes its own copy of `rawUserText` directly from the input messages — not by asking the gate for it — specifically so a malicious/broken gate can't also lie about what the user said. Then:

```ts
const extraction = await gate.extract(messages)
if (extraction.status === 'need_more') return extraction
if (!isGrounded(extraction.fields, rawUserText)) {
  return { status: 'need_more', question: "I couldn't confirm that from what you've told me..." }
}
return { status: 'ready', gathered: extraction.fields }
```

The test that exercises this (`intake.test.ts`, "hallucination guard rejects a lying LLMGate") passes in a fake `LLMGate` whose `extract()` ignores its input entirely and always claims `{ category: 'network', affectedScope: 'all', description: 'The entire building is flooding' }` for the message `"hi"`. The assertion is that `assess()` still returns `need_more` — proving the fabricated ticket is never created, regardless of what the gate itself claims.

### Task 3 — edge cases

- **Empty message:** handled explicitly as the first check in `StubLLM.extract` — returns the "what's going on" question, no ticket.
- **Gibberish:** no dedicated detector was built (per the case's explicit note that this isn't required). Gibberish text simply never matches a scope keyword, so the gate keeps returning `need_more` indefinitely — the ticket-creation path is structurally unreachable, which is what actually matters, not how "smart" the rejection is.
- **A message that already has enough info in one shot:** tested directly — a single message containing description, scope, and a category keyword resolves straight to `ready` without any follow-up turns.

### Conversation state: why stateless / client-resends-history

Multi-turn context is needed (a follow-up answer has to be combined with the original message), but I didn't want to introduce server-side session storage — session IDs, expiry, cleanup — for what's fundamentally a small, low-stakes take-home slice. Instead, the React client keeps the full message array in its own state and resends the entire conversation on every `/intake` call. This keeps `assess()` a pure function of its input (trivial to unit test with hand-built message arrays, as the tests do), and keeps the backend free of any state to clean up or leak across requests.

### Frontend

`App.tsx` went from three fixed inputs (category text box, description text box, scope dropdown) to a single free-text box plus a running chat log (your messages and the bot's questions), reusing the existing ticket queue list underneath unchanged. This is the minimum needed to actually *demonstrate* free-text intake end-to-end in the browser, not a polished chat UI — no avatars, timestamps, or persistence beyond the current page session.

## Assumptions (explicit, since the case asks for them)

1. **Three fields are still the ticket schema** (`category`, `description`, `affectedScope`) — I didn't invent new fields, to stay close to the existing `queue.ts`/`db.ts` contract.
2. **Category is best-effort, not a hard gate** — see above. A production version would likely want a broader/smarter classifier (or a real LLM call) rather than a fixed keyword list, so more categories resolve instead of falling into `general`.
3. **Keyword matching is intentionally simple and English-only** — this is acceptable for a stub standing in for an LLM, not for a production classifier.
4. **No persistence of in-progress conversations** — if the user reloads the page mid-conversation, the history is lost and they start over. Given the "budget about an hour" framing, this felt like the right amount of investment.
5. **The grounding guard's substring check for `description` is intentionally strict** (exact case-insensitive substring, not fuzzy/semantic matching) — appropriate for grading a stub's own verbatim output, but a real LLM that paraphrases legitimately would need a softer/semantic grounding check (e.g. checking that key entities/phrases from the extracted description appear in the source, rather than the whole string verbatim).

## What I'd test/check before production

- Replace `StubLLM` with a real LLM call, then re-run the exact same `llm.test.ts`/`intake.test.ts` suite against it (with `isGrounded` loosened to a semantic/fuzzy check rather than exact substring matching) to confirm the guard still meaningfully catches fabrication rather than rejecting all real paraphrasing.
- Add categories/keywords incrementally as real support tickets reveal gaps, or replace the keyword table with an actual classifier once there's labeled data.
- Decide what happens to a conversation that goes long without resolving (should the bot escalate to a human after N turns instead of asking forever?) — not handled at all currently.
- Add server-side rate limiting/input size limits on `/intake` before exposing it beyond a local dev environment (the current server has no input validation beyond what `assess` does).
- Consider persisting in-progress conversations (e.g. `sessionStorage`) so a page reload doesn't lose a partially-completed intake.
