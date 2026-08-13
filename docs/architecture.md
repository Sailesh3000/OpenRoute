# Multi-Agent Planning & Verification Orchestration around OpenCode

Implementation and architecture documentation for the V2 `opencode-router`
plugin.

> **Honest description:** this is **not** multi-agent *coding* orchestration
> where agents collaborate through shared tool/action state. No Strands agent
> executes tools or mutates the repository. The agents are reasoning-only;
> they communicate exclusively through structured text/JSON, and all actual
> repository work happens later in OpenCode's own agent loop. A more accurate
> name is **multi-agent planning and verification orchestration around
> OpenCode** — see section 4.

- **Runtime:** OpenCode 1.18.18 (plugins run in-process)
- **Orchestration:** Strands Agents SDK (`@strands-agents/sdk@1.13.0`)
- **Language:** TypeScript, ESM, NodeNext, strict mode
- **Entry point:** `src/index.ts`, a plugin exporting a `chat.message` hook

---

## 1. Overview

The plugin classifies every user message, routes simple tasks directly to a
single model/agent, and for **complex, high-confidence** tasks first runs a
coordinated multi-agent pipeline that produces a verified implementation plan.
That plan is injected into the current turn as synthetic context, and the
existing router decides which model/agent implements it.

Two frameworks cooperate:

| Layer | Framework | Responsibility |
| --- | --- | --- |
| Entry / decision | OpenCode plugin hook | Classify, decide, route, inject context |
| Orchestration | Strands Agents | Explorer, Planner, Reviewer, Fixer *reasoning* loop, structure, prompts |
| Tool execution | OpenCode agent loop | Actual repository work, permission system |

The key architectural insight is the **model bridge**: Strands agents do not
execute tools themselves. Instead, each Strands `Agent`'s language model is an
`OpenCodeModel`, a Strands `Model` whose `stream()` forwards the conversation
to an OpenCode session via `client.session.prompt()`. OpenCode's native agent
loop (with its tools and `permission.ask` hook) does the work; the resulting
text is streamed back into Strands.

In short: **Strands reasons, OpenCode acts.** The orchestration layer has no
tool/action state — it produces and verifies a plan; OpenCode executes it.

---

## 2. Architecture Diagram

```
                     OpenCode
                         │
                         ▼
                chat.message hook (src/index.ts)
                         │
         ┌───────────────┴───────────────┐
         │                               │
  classifyTask()                   getRoute()
         │                               │
         ▼                               ▼
  ClassificationResult             Route config
   (type, complexity,
    confidence)
         │
         ▼
  shouldOrchestrate()  ← config.yaml: orchestration.*
         │
    ┌────┴────┐
    │         │
    NO       YES
    │         │
    ▼         ▼
 existing  OrchestrationManager.run()
 routing       │
               ├─ create scratch session
               │
               ├─ Explorer  (Strands Agent → OpenCodeModel → session.prompt, agent=build)
               │
               ├─ Planner   (agent=plan, model=minimax-m2.7)
               │
               ├─ Reviewer  (agent=build, model=deepseek-v4-flash)
               │
               ├─ Fixer loop (≤ maxIterations)
               │     │
               │     └─ Reviewer re-evaluates
               │
               ├─ persist state + delete scratch session
               │
               ▼
  renderOrchestrationContext(state) → synthetic text part
               │
               ▼
  output.parts.push({ type: "text", text, synthetic: true })
  output.message.model/agent ← existing router (implementation route)
               │
               ▼
  OpenCode implements with full context, tools, permissions
```

---

## 3. Request Flow

1. The `chat.message` hook runs **before** the message is processed.
2. `classifyTask(text)` (existing classifier) returns
   `{ type, complexity, confidence }`.
3. `shouldOrchestrate(config, classification)` gates the pipeline:
   `enabled && type ∈ types && complexity ∈ complexity && confidence ≥ minConfidence`
   (defaults: `[implementation, debugging, planning]`, `[hard]`, `0.6`).
4. If gated, `OrchestrationManager.run()` executes the pipeline (section 4).
5. On success, `renderOrchestrationContext(state)` produces a markdown brief
   (findings + plan + review verdict + revision count) pushed into
   `output.parts` as a `synthetic: true` text part.
6. The existing router still selects the delivery route
   (`getRoute(type)`, or `getFallbackRoute(type)` when confidence < 0.3). The
   fallback keeps the classified type's agent while swapping in the fallback
   model, so a low-confidence `planning` task still runs on the `plan` agent.
   For an orchestrated implementation task that is `opencode/big-pickle` +
   `build`, so OpenCode implements the plan in the user's session with full
   transparency (tools, permission prompts, diffs).
7. Any orchestration failure is caught, logged, and falls back to the
   existing single-agent routing unchanged.

---

## 4. The Orchestration Pipeline

`OrchestrationManager.run()` (`src/orchestration/orchestrator.ts`):

```
Explorer  → finds relevant files, existing implementations, deps   (JSON)
Planner   → produces an implementation plan                        (JSON)
Reviewer  → passes or returns issues                               (JSON)
loop (≤ maxIterations):
    Fixer     → revises the plan against the review                (JSON)
    Reviewer  → re-evaluates the revised plan
```

- Agents communicate **only** through their JSON outputs (passed explicitly
  in the next prompt), never through shared model context or tool/action
  state. Chain-of-thought is never propagated (see section 6).

**What this is / isn't**

- **It is** a *planning and verification* pipeline: the agents decompose,
  plan, review, and revise — entirely in text.
- **It is not** a *coding* pipeline: no agent writes, edits, or runs anything.
  There is no shared workspace state between agents, and the Strands bridge
  deliberately never exposes tool-use events. The only entity with tool
  access is OpenCode's own agent loop, which runs *after* the pipeline, in
  the user's session.
- This is a deliberate safety/UX tradeoff: by keeping the orchestration layer
  read-only and giving it zero write capabilities, permission handling,
  transparency, and audit remain entirely inside OpenCode. The price is that
  the agents can only reason about a plan, not validate it against actual
  file edits — plan *quality* is verified, plan *execution* is not.

- The loop terminates on a passing review or when `maxIterations` is reached.
  On termination without a passing review, `state.failed` records the reason
  but the plan is still delivered — the implementing model proceeds with the
  flagged issues.
- Every agent call gets a **fresh scratch session**
  (`client.session.create({ query: { directory } })`), so each call has a
  small, predictable token cost and no cross-agent context bleed. The scratch
  session is deleted afterwards (`deleteScratchSession: true`).
- State is persisted to `<dir>/.opencode/orchestration/run-<sessionID>.json`
  for diagnostics and crash recovery.

---

## 5. Component Reference

### `src/index.ts` — plugin entry (modified)
Wires `loadOrchestrationConfig`, `shouldOrchestrate`, `OrchestrationManager`,
`renderOrchestrationContext` into the `chat.message` hook. Existing
classification + routing logic is preserved as the delivery/fallback path.

### `src/classifier.ts` — `classifyTask`, `TaskType`, `Complexity`
Heuristic intent classifier (see section 8.5). Returns
`{ type, complexity, confidence }` from word-boundary signal matching with
per-signal dedupe, specificity weights, a primary-intent boost, and
margin-based confidence gated by an evidence floor.
### `src/router.ts` — `getRoute`, `getFallbackRoute`
Loads the `routes:` / `fallback:` sections of `config.yaml`; picks the
delivery model/agent per task type and the fallback route for
low-confidence / unrouteable messages.

The fallback is **type-aware**: `getFallbackRoute(type)` returns the
configured fallback model but keeps the classified task type's agent (e.g. a
low-confidence `planning` classification still runs on the `plan` agent). Only
types with no explicit route fall back to the fallback's own agent. `getRoute`
never throws — a missing route degrades to `getFallbackRoute(type)`.

### `src/orchestration/types.ts`
Structural types, including `OpencodeClient`
(`ReturnType<typeof createOpencodeClient>` — structural so a mock can be
injected in tests), `AgentRoute`, `OrchestrationConfig`,
`ExplorerFindings`, `ImplementationPlan`, `ReviewReport`,
`AgentTimelineEntry`, `OrchestrationState`, `OrchestrationRun`.

### `src/orchestration/config.ts`
`loadOrchestrationConfig()` merges the `orchestration:` section of
`config.yaml` over built-in defaults.

### `src/orchestration/decision.ts`
`shouldOrchestrate(config, classification)` — the gate described in section 3.

### `src/orchestration/state.ts`
`createState()` and `persistState()`.

### `src/orchestration/logger.ts`
Timestamped logging to `orchestration-debug.log`
(env override `OPENCODE_ORCH_LOG`). All calls are wrapped in try/catch —
logging never breaks the pipeline.

### `src/orchestration/opencode-model.ts`
The `OpenCodeModel` bridge (section 6). Also exports
`systemPromptToText` and `serializeMessages` (pure, unit-testable).

### `src/orchestration/agents.ts`
`AGENT_SYSTEM_PROMPTS` (per-agent instructions + JSON schemas),
`runStrandsAgent` (constructs the Strands `Agent` with `sandbox: false`,
invokes with `turns: 2`, extracts the assistant text, returns tokens),
`parseJsonObject` (tolerant JSON extraction: strips fences + prose).

### `src/orchestration/orchestrator.ts`
`OrchestrationManager` — owns the pipeline, the bounded fixer loop, scratch
session lifecycle, timeline recording, and fallback.

### `src/orchestration/prompt.ts`
`renderOrchestrationContext` (markdown brief injected into the turn) and
`summarizeOrchestration` (one-line log summary).

### `src/selftest.ts`
Self-test harness (section 9).

---

## 6. The OpenCodeModel Bridge

`OpenCodeModel extends Model<OpenCodeModelConfig>` implements the Strands
`Model` contract by proxying inference to OpenCode:

```
Agent.invoke(userText)
  └─ model.stream(messages, { systemPrompt })
       ├─ systemPromptToText / serializeMessages
       │      (reasoning blocks EXCLUDED)
       ├─ client.session.prompt({
       │     path: { id: scratchSessionID },
       │     query: { directory },
       │     body: { parts: [{ type: "text", text }],
       │             model: { providerID, modelID },
       │             agent, system? }
       │   })
       │     └─ OpenCode runs its own agent loop internally
       │          (tools + permissions handled natively)
       │     └─ returns { data: { info, parts } }
       ├─ extractOpenCodeText(parts)
       └─ yields Strands streaming events:
            modelMessageStartEvent
            modelContentBlockStartEvent
            modelContentBlockDeltaEvent (full reply)
            modelContentBlockStopEvent
            modelMessageStopEvent (stopReason: "endTurn")
            modelMetadataEvent (usage + latency)
```

Properties:
- `stateful: false` — every prompt is independent.
- No `toolUse` events are emitted — Strands never sees tool calls because the
  OpenCode agent executes tools internally and returns only final text.
- `countTokens()` uses the inherited char-based heuristic.
- The SDK client methods return `{ data, error, request, response }`
  wrappers; the bridge unwraps `.data` and throws on `.error` or `info.error`.

**Consequences**
- Strands contributes the *agent loop and orchestration discipline*
  (structure, prompts, iteration, hooks) without re-implementing tool
  execution or permissions.
- All repository work happens under OpenCode's native permission system.
- Chain-of-thought is never exposed: `serializeMessages` skips
  `reasoningBlock`s, and only structured JSON summaries pass between agents.

---

## 7. Why the Implementer Is Not a Strands Agent

A v1 design would run the Implementer as a Strands agent editing files through
a hidden scratch session, then fetch the diff with `session.diff()`. That is
less transparent: the user would not see permission prompts, tool calls, or
the diff until the end. It would also make the pipeline genuinely
multi-agent *coding* — with tool/action state flowing through Strands.

This version deliberately stays **planning + verification only**: the current
turn is routed to OpenCode's `build` agent after the plan is injected. The
user sees the implementation happen live (tools, permissions, diffs) in their
own session. The orchestrator supplies the verified plan and context; OpenCode
supplies execution.

Possible future phase: an Implementer Strands agent running against a scratch
session, whose diff is captured and reviewed before delivery — this is the
step that would upgrade the system from "orchestration around OpenCode" to
true multi-agent coding.

---

## 8. Configuration

`config.yaml`:

```yaml
confidence:
  threshold: 0.3

routes:
  planning:       { model: opencode-go/minimax-m2.7,          agent: plan }
  implementation: { model: opencode/big-pickle,               agent: build }
  debugging:      { model: opencode-go/deepseek-v4-flash,     agent: build }
  review:         { model: opencode-go/deepseek-v4-pro,       agent: plan }
  explanation:    { model: opencode/big-pickle,               agent: build }

fallback:
  model: opencode/big-pickle
  agent: build

orchestration:
  enabled: true
  complexity: [hard]
  minConfidence: 0.6
  types: [implementation, debugging, planning]
  maxIterations: 3
  deleteScratchSession: true
  agents:
    explorer: { model: opencode/big-pickle,          agent: build, maxTokens: 2000, temperature: 0.2 }
    planner:  { model: opencode-go/minimax-m2.7,     agent: plan,  maxTokens: 3000, temperature: 0.2 }
    reviewer: { model: opencode-go/deepseek-v4-flash, agent: build, maxTokens: 2000, temperature: 0 }
    fixer:    { model: opencode-go/minimax-m2.7,     agent: plan,  maxTokens: 3000, temperature: 0.2 }
```

Notes
- `confidence.threshold` only affects *routing*: below it, the fallback model
  is used but the classified type's agent is preserved
  (`getFallbackRoute(type)`). Orchestration has its own, independent gate
  (`minConfidence`).
- The fallback's `agent` is used only when the classified task type has no
  explicit route.
- Orchestration reuses the model routing convention (`provider/model`) but is
  independent of the delivery routes, so agent models can be tuned per role.
- `maxIterations` bounds the Reviewer→Fixer loop (cost control).
- Defaults live in `src/orchestration/config.ts`; any value omitted from
  `config.yaml` falls back to the default.

---

## 8.5 The Heuristic Classifier

`classifyTask()` in `src/classifier.ts` scores every message against a static
table of intent signals and picks the top category. It is a deliberate
trade-off: transparent, offline, zero-cost, and deterministic — at the price
of fixed keyword coverage (no free-form understanding of novel phrasings).

**Signals.** Each signal belongs to one task type and carries a weight and
whole-word forms and/or phrases. Matching is word-boundary aware
(`\bword\b`), and each signal contributes its weight **at most once** per
message. Consequences:

- Stem variants of the same word (`implement`, `implements`, `implementation`)
  count as one signal, not three.
- Partial words do not phantom-match (`plane` ⊅ `plan`, `recode` ⊅ `code`).
- Each signal is deduplicated regardless of how many of its forms appear.

**Weights encode specificity.** Rare, intent-defining words weigh more than
generic artifact words that show up across many intents:

| Weight | Role | Examples |
| --- | --- | --- |
| 3 | Strong intent | `design`, `architecture`, `plan`, `debug`, `error`, `crash`, `fix`, `review` |
| 2 | Action verbs / question intents | `implement`, `build`, `create`, `explain`, `why`, `issue`, `slow` |
| 1 | Generic artifacts | `code`, `function`, `add`, `feature`, `system`, `performance` |

**Primary-intent boost.** The *first* `primary` signal in the message — the
leading action or imperative — is multiplied by `1.5` before scoring. This is
what keeps mixed requests classified by their main verb:

> *"Design a system that implements authentication and explain how it works"*
> → `design` (primary, boosted) → **planning** wins over the subordinate
> `implements` and `explain` signals.

**Confidence.** Two factors combine:

- *Margin:* `(best − second) / best` — 1.0 when a single category scores,
  0.0 on a perfect tie.
- *Evidence floor:* `min(1, totalWeight / 6)` — thin evidence (a lone generic
  word) cannot claim certainty just because no other category competed.

`confidence = margin × evidence`, rounded to two decimals.

**Ties** resolve deterministically by the stable scores-object insertion
order: `planning → implementation → debugging → review → explanation`.

**Complexity** (`simple` / `medium` / `hard`) is a separate keyword pass in
`detectComplexity()` and does not depend on the intent scoring above.

---

## 9. Build, Typecheck, Self-Test

```
npm run build        # tsc → dist/
npm run typecheck    # tsc --noEmit
npm run selftest     # node dist/selftest.js
```

The self-test injects a mock `OpencodeClient` (canned JSON replies keyed off
the prompt text) so the **entire** pipeline runs without a live OpenCode
server — including the Strands agent loop, the Reviewer→Fixer loop,
max-iteration termination, failure fallback, classification, and routing. It
covers 13 sections:

1. Config loading        6. Full pipeline (Explorer→Planner→Reviewer→Fixer→Reviewer)   11. Routing
2. Decision logic        7. Rendered context                                          12. Fallback + threshold
3. JSON parsing          8. Max-iteration termination                                 13. Classifier demo (exact prompts)
4. Message serialization 9. Fallback on agent failure
5. `OpenCodeModel` stream events   10. Classifier (clear, mixed, conversational, ambiguous)

Result: `73 passed, 0 failed`.

---

## 10. Design Constraints → Implementation

| Constraint | Where satisfied |
| --- | --- |
| Reuse classifier + router | `classifyTask` / `getRoute` untouched by orchestration; router also picks the delivery route |
| Low cost | Fresh scratch session per agent call, bounded `turns: 2`, `maxIterations` loop cap |
| MiniMax M2.7 plans, Big Pickle implements, DeepSeek Flash reviews | `config.yaml: orchestration.agents.*` |
| No redundant routing | Orchestrator adds context only; it never re-routes delivery |
| Graceful fallback | try/catch in hook + `OrchestrationManager.run()` returns `{ ok: false }` |
| No chain-of-thought exposure | `serializeMessages` drops `reasoningBlock`s |
| Respect OpenCode permissions | All tool work runs inside OpenCode sessions |
| Works across workspaces | Sessions created with `query: { directory }` |
| Swappable orchestration | Pipeline behind `OrchestrationManager`; Strands only visible in `agents.ts` + `opencode-model.ts` |
| Honest capability boundary | Orchestration is *planning + verification only*; no agent tool/action state (sections 1, 4, 7) |
