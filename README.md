# OpenRoute — OpenCode Router

A plugin for [OpenCode](https://opencode.ai) that classifies every message,
routes it to the best model/agent, and — for complex, high-confidence tasks —
runs a **multi-agent planning and verification pipeline** around OpenCode
using the [Strands Agents SDK](https://strands.dev).

> **What this is:** a routing layer + multi-agent *planning and verification*
> orchestration. The Strands agents (Explorer, Planner, Reviewer, Fixer) are
> read-only reasoners that exchange structured JSON only. They never execute
> tools or modify files. All actual repository work is done by OpenCode's own
> agent loop afterwards — so OpenCode's native tools and permission system are
> always in control.
>
> See [`docs/architecture.md`](docs/architecture.md) for the full write-up.

## Features

- **Heuristic task classification** — `planning`, `implementation`,
  `debugging`, `review`, `explanation` — with a margin-based confidence score
  and a complexity estimate (`simple` / `medium` / `hard`). See
  [How classification works](#how-classification-works).
- **Model + agent routing** — every task type maps to a `provider/model` and
  an OpenCode agent (`build` / `plan`), configured in `config.yaml`.
- **Confidence fallback** — low-confidence classifications (below
  `confidence.threshold`) swap in the fallback model while **keeping the
  classified task type's agent**, so a low-confidence `planning` request still
  runs on the `plan` agent instead of blindly dropping to `build`.
- **Multi-agent orchestration** for hard tasks (configurable):
  1. **Explorer** gathers repository findings.
  2. **Planner** produces an implementation plan.
  3. **Reviewer** reviews the plan and returns issues.
  4. **Fixer** revises the plan; review repeats up to `maxIterations`.
  - The verified plan is injected into the current turn as synthetic context
    and implemented by OpenCode's `build` agent.
- **Graceful degradation** — if orchestration fails, the existing single-agent
  routing is used unchanged.

## Architecture

```
                 OpenCode
                     │
                     ▼
            chat.message hook (src/index.ts)
                     │
       ┌─────────────┴─────────────┐
       │                           │
classifyTask()                getRoute()
       │                           │
       ▼                           ▼
ClassificationResult          Route config
       │
       ▼
shouldOrchestrate()  ← config.yaml: orchestration.*
       │
   ┌───┴───┐
   │       │
   NO      YES
   │       │
   ▼       ▼
 existing  OrchestrationManager.run()
 routing     Explorer → Planner → Reviewer → (Fixer → Reviewer)…
   │       │
   │       └── renderOrchestrationContext(state) → synthetic text part
   │       │
   │       ▼
   └──► OpenCode implements with full context, tools, permissions
```

- **Strands reasons, OpenCode acts.** Strands agents run via a model bridge
  (`src/orchestration/opencode-model.ts`) that forwards each agent's
  conversation to a fresh OpenCode scratch session using
  `client.session.prompt()`. OpenCode's own agent loop does the tool work.
- Agents communicate only through their JSON outputs; chain-of-thought is
  never propagated between agents or to the user.
- Every agent call gets its own scratch session (small, predictable token
  cost) which is deleted afterwards.

## How classification works

`classifyTask()` in `src/classifier.ts` scores every message against a table
of intent signals:

- **Signal matching is word-boundary aware.** Each signal carries whole-word
  forms (`implement`, `implements`, `implementation`) and phrases; a signal
  contributes its weight **at most once**, so stem variants never inflate a
  score and partial words like `plane`/`recode` do not match `plan`/`code`.
- **Weights encode specificity.** Rare, intent-defining words (`design`,
  `debug`, `review`, `explain`, `fix`) weigh more than generic artifact words
  (`code`, `add`, `function`, `system`) that appear in many intents.
- **Primary-intent boost.** The *first* action/imperative signal in a message
  is boosted (`×1.5`), so a mixed request like *"Design a system that
  implements authentication and explain how it works"* classifies by its main
  verb (`planning`) instead of being diluted by the subordinate
  `implements`/`explain` signals.
- **Margin-based confidence.** `confidence = (best − second) / best`, capped by
  an evidence floor (`min(1, totalWeight / 6)`). A lone generic word cannot
  claim certainty, and a perfect tie scores `0`. Ties resolve deterministically
  in the order `planning → implementation → debugging → review → explanation`.
- **Complexity** (`simple` / `medium` / `hard`) is detected by a separate
  keyword pass and is unchanged by the above.

## Requirements

- Node.js >= 20
- OpenCode 1.18.x (plugins run in-process)
- Models configured in your OpenCode setup for the routes you use

## Installation

Add the plugin to your OpenCode config (e.g. `~/.config/opencode/opencode.json`):

```jsonc
{
  "plugin": [
    "opencode-router" // or a git dependency: "github:Sailesh3000/OpenRoute"
  ]
}
```

Or install from a local checkout:

```bash
git clone https://github.com/Sailesh3000/OpenRoute.git
cd OpenRoute
npm install
npm run build
```

## Configuration

All routing and orchestration settings live in `config.yaml` at the project
root. The shipped values are examples from a working setup — edit them to
match the providers/models available in your OpenCode installation.

```yaml
confidence:
  threshold: 0.3          # below this, swap in the fallback model (agent stays type-aware)

routes:                    # per task-type model/agent mapping
  planning:
    model: opencode-go/minimax-m2.7     # "provider/model"
    agent: plan                          # OpenCode agent name
  implementation:
    model: opencode/big-pickle
    agent: build
  debugging:
    model: opencode-go/deepseek-v4-flash
    agent: build
  review:
    model: opencode-go/deepseek-v4-pro
    agent: plan
  explanation:
    model: opencode/big-pickle
    agent: build

fallback:                  # used for low-confidence / unrouteable messages
  model: opencode/big-pickle
  agent: build              # only used when the classified type has no route;
                            # otherwise the type's agent is preserved

orchestration:             # multi-agent planning & verification pipeline
  enabled: true
  complexity: [hard]       # only these complexity levels are orchestrated
  minConfidence: 0.6       # also requires this classifier confidence
  types: [implementation, debugging, planning]
  maxIterations: 3         # bound on the Reviewer → Fixer loop
  deleteScratchSession: true
  agents:
    explorer:
      model: opencode/big-pickle
      agent: build
      maxTokens: 2000
      temperature: 0.2
    planner:
      model: opencode-go/minimax-m2.7
      agent: plan
      maxTokens: 3000
      temperature: 0.2
    reviewer:
      model: opencode-go/deepseek-v4-flash
      agent: build
      maxTokens: 2000
      temperature: 0
    fixer:
      model: opencode-go/minimax-m2.7
      agent: plan
      maxTokens: 3000
      temperature: 0.2
```

### Environment variables

| Variable | Purpose | Default |
| --- | --- | --- |
| `OPENCODE_ROUTER_LOG` | Path for router debug logs | `<workspace>/.opencode/router-debug.log` |
| `OPENCODE_ORCH_LOG` | Path for orchestration debug logs | `<project>/.opencode-orch/orchestration-debug.log` (project root) |

## Usage

Start OpenCode in your workspace with the plugin enabled, then just ask.
Examples:

- **Planning:** "Design the architecture for a multi-agent coding assistant."
  → routed to the `planning` route (model with `agent: plan`).
- **Implementation:** "Implement a Java function to find the longest palindrome substring."
  → `implementation` route.
- **Debugging:** "My Java code is throwing a NullPointerException. Help me debug it."
  → `debugging` route.
- **Review:** "Review my code for best practices."
  → `review` route.
- **Hard task:** "Implement a scalable microservices architecture for an agent orchestrator."
  → classified as `hard` + `implementation`, so the Explorer/Planner/Reviewer
  pipeline runs first; the resulting plan is injected and the `build` agent
  implements it.
- **Low-confidence planning:** "Design a multi-agent system where a planner
  creates an implementation plan, a coder implements it, and a validator
  checks the result."
  → classified `planning` (confidence 0.2 < 0.3). Routing keeps the `plan`
  agent but swaps in the fallback model, so it is still treated as a planning
  task rather than dropping to the generic `build` agent.

Run output is logged to `<workspace>/.opencode/router-debug.log` and the
orchestration pipeline to `<project>/.opencode-orch/orchestration-debug.log`.
Both are covered by `.gitignore`.

## Development

```bash
npm run build        # compile TypeScript → dist/
npm run typecheck    # tsc --noEmit
npm run selftest     # run the self-test harness (no live server needed)
npm run check        # typecheck + selftest
```

The self-test runs the **entire** pipeline — classification, routing,
confidence fallback, the Strands agent loop, the Reviewer→Fixer loop,
max-iteration termination, and failure fallback — against a mock OpenCode
client, so it works offline.

## Project layout

```
src/
├── index.ts                 # plugin entry, chat.message hook
├── classifier.ts            # heuristic intent classifier
├── router.ts                # model/agent routing
├── selftest.ts              # self-test harness
└── orchestration/           # multi-agent planning & verification layer
    ├── orchestrator.ts      # pipeline + bounded Reviewer→Fixer loop
    ├── opencode-model.ts    # Strands Model → OpenCode session bridge
    ├── agents.ts            # Strands agent prompts + runner
    ├── config.ts            # orchestration config loader
    ├── decision.ts          # shouldOrchestrate() gate
    ├── state.ts             # run state + persistence
    ├── prompt.ts            # injected context renderer
    ├── logger.ts            # orchestration logging
    └── types.ts             # shared types
docs/
└── architecture.md          # detailed design document
```

## License

[MIT](LICENSE)
