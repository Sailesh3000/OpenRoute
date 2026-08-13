/**
 * Self-test for the orchestration layer. Runs the entire pipeline (including
 * the Strands agent loop and the Reviewer -> Fixer loop) against a mock
 * OpenCode client, so no live OpenCode server is required.
 *
 * Run with: npm run selftest  (after npm run build)
 */
import { loadOrchestrationConfig } from "./orchestration/config.js";
import { shouldOrchestrate } from "./orchestration/decision.js";
import {
  OpenCodeModel,
  serializeMessages,
  systemPromptToText,
} from "./orchestration/opencode-model.js";
import { parseJsonObject } from "./orchestration/agents.js";
import { OrchestrationManager } from "./orchestration/orchestrator.js";
import { renderOrchestrationContext } from "./orchestration/prompt.js";
import { classifyTask, type ClassificationResult } from "./classifier.js";
import {
  getRoute,
  getFallbackRoute,
  getConfidenceThreshold,
} from "./router.js";
import type { OpencodeClient } from "./orchestration/types.js";

let passed = 0;
let failed = 0;

function check(condition: boolean, label: string) {
  if (condition) {
    passed += 1;
    console.log(`  ✔ ${label}`);
  } else {
    failed += 1;
    console.error(`  ✘ ${label}`);
  }
}

function checkEqual(actual: unknown, expected: unknown, label: string) {
  const ok =
    JSON.stringify(actual) === JSON.stringify(expected);
  if (ok) {
    passed += 1;
    console.log(`  ✔ ${label}`);
  } else {
    failed += 1;
    console.error(
      `  ✘ ${label}\n      expected: ${JSON.stringify(expected)}\n      actual:   ${JSON.stringify(actual)}`
    );
  }
}

const EXPLORER_FINDINGS = {
  files: ["src/index.ts"],
  relevantFiles: ["src/index.ts"],
  existingImplementations: [],
  dependencies: [],
  summary: "Single-file plugin project.",
};

const PLAN = {
  title: "Add a feature",
  approach: "Implement the feature in the plugin.",
  steps: [{ step: "Edit", files: ["src/index.ts"], description: "Add code." }],
  risks: [],
  verification: ["npm run build"],
};

function createMockClient() {
  const promptCalls: Array<{ body: Record<string, unknown> }> = [];
  let sessionSeq = 0;
  let reviewCalls = 0;

  const mock: any = {
    session: {
      async create() {
        return { data: { id: `scratch-${++sessionSeq}` } };
      },
      async delete() {
        return { data: {} };
      },
      async prompt({ body }: { body: any }) {
        promptCalls.push({ body });
        const text = String(body.parts?.[0]?.text ?? "").toLowerCase();
        let reply: string;

        if (text.includes("return your findings")) {
          reply = JSON.stringify(EXPLORER_FINDINGS);
        } else if (text.includes("produce an implementation plan")) {
          reply = JSON.stringify(PLAN);
        } else if (text.includes("return your review")) {
          reviewCalls += 1;
          if (reviewCalls === 1) {
            reply = JSON.stringify({
              passed: false,
              issues: [
                {
                  severity: "major",
                  description: "Plan is missing tests",
                  suggestion: "Add a test step",
                },
              ],
              summary: "Needs work.",
            });
          } else {
            reply = JSON.stringify({
              passed: true,
              issues: [],
              summary: "Plan looks good.",
            });
          }
        } else if (text.includes("return the revised plan")) {
          reply = JSON.stringify(PLAN);
        } else {
          reply = "ok";
        }

        return {
          data: {
            info: { tokens: { input: 100, output: 50 } },
            parts: [{ type: "text", text: reply }],
          },
        };
      },
    },
  };

  return { mock: mock as OpencodeClient, promptCalls };
}

async function main() {
  console.log("orchestration self-test\n");

  console.log("1. config loading");
  {
    const config = loadOrchestrationConfig();
    check(config.enabled === true, "enabled defaults true");
    check(config.maxIterations === 3, "maxIterations = 3");
    check(config.agents.explorer.model === "opencode/big-pickle", "explorer route loaded");
  }

  console.log("\n2. decision logic");
  {
    const config = loadOrchestrationConfig();
    const base: ClassificationResult = {
      type: "implementation",
      complexity: "hard",
      confidence: 0.9,
    };
    check(shouldOrchestrate(config, base) === true, "hard implementation orchestrates");

    check(
      shouldOrchestrate(config, { ...base, complexity: "simple" }) === false,
      "simple task does not orchestrate"
    );
    check(
      shouldOrchestrate(config, { ...base, type: "explanation" }) === false,
      "explanation task does not orchestrate"
    );
    check(
      shouldOrchestrate(config, { ...base, confidence: 0.5 }) === false,
      "low confidence does not orchestrate"
    );
  }

  console.log("\n3. JSON parsing");
  {
    const plan = parseJsonObject<{ title: string }>(
      "Here you go:\n```json\n{\"title\":\"x\"}\n```\nHope that helps."
    );
    checkEqual(plan.title, "x", "parses fenced JSON");
    const direct = parseJsonObject<{ a: number }>('{"a":1}');
    checkEqual(direct.a, 1, "parses bare JSON");
  }

  console.log("\n4. message serialization (no chain-of-thought)");
  {
    const system = systemPromptToText("system text");
    checkEqual(system, "system text", "string system prompt passes through");
    const body = serializeMessages([
      {
        role: "user",
        content: [
          { type: "textBlock", text: "hello" },
          { type: "reasoningBlock", text: "secret chain of thought" },
        ],
      } as any,
    ]);
    check(body.includes("hello"), "includes user text");
    check(!body.includes("chain of thought"), "excludes reasoning blocks");
  }

  console.log("\n5. OpenCodeModel bridge with mock client");
  {
    const { mock } = createMockClient();
    const model = new OpenCodeModel(
      { client: mock, sessionID: "s1", directory: "C:/proj" },
      { providerID: "opencode", modelID: "big-pickle", agent: "build" }
    );
    const events: any[] = [];
    for await (const event of model.stream([] as any)) {
      events.push(event);
    }
    const types = events.map((e) => e.type);
    check(
      types.includes("modelMessageStartEvent") &&
        types.includes("modelMessageStopEvent"),
      "emits message start/stop events"
    );
    const textDelta = events.find(
      (e) => e.type === "modelContentBlockDeltaEvent"
    );
    check(
      textDelta?.delta?.type === "textDelta" &&
        textDelta.delta.text === "ok",
      "text delta carries OpenCode reply"
    );
    const stop = events.find((e) => e.type === "modelMessageStopEvent");
    checkEqual(stop?.stopReason, "endTurn", "stop reason is endTurn");
    const metadata = events.find((e) => e.type === "modelMetadataEvent");
    checkEqual(
      metadata?.usage?.totalTokens,
      150,
      "metadata carries token usage"
    );
  }

  console.log("\n6. full pipeline (Explorer -> Planner -> Reviewer -> Fixer -> Reviewer)");
  {
    const { mock, promptCalls } = createMockClient();
    const config = loadOrchestrationConfig();
    const manager = new OrchestrationManager(
      config,
      mock,
      "C:/proj",
      "user-session-1"
    );
    const result = await manager.run("Implement a feature", {
      type: "implementation",
      complexity: "hard",
      confidence: 0.9,
    });

    check(result.ok === true, "run succeeds");
    check(result.state.explorer?.summary === EXPLORER_FINDINGS.summary, "explorer findings captured");
    check(result.state.plan?.title === "Add a feature", "plan captured");
    check(result.state.review?.passed === true, "review passed after fixer loop");
    check(result.state.iterations === 1, "fixer loop ran exactly once");
    check(result.state.failed === undefined, "no failure recorded");

    const agents = result.state.timeline.map((e) => e.agent);
    check(
      agents.includes("explorer") &&
        agents.includes("planner") &&
        agents.includes("reviewer") &&
        agents.includes("fixer"),
      `timeline records all agents: ${agents.join(", ")}`
    );

    const implementationCall = promptCalls.find((c) => {
      const text = String((c.body as any)?.parts?.[0]?.text ?? "");
      return text.includes("Produce an implementation plan");
    });
    check(Boolean(implementationCall), "planner call was made to OpenCode");
  }

  console.log("\n7. rendered context");
  {
    const context = renderOrchestrationContext({
      version: 1,
      sessionID: "s",
      scratchSessionID: "sc",
      directory: "C:/proj",
      request: "Implement a feature",
      classification: { type: "implementation", complexity: "hard", confidence: 0.9 },
      iterations: 1,
      maxIterations: 3,
      explorer: EXPLORER_FINDINGS,
      plan: PLAN,
      review: { passed: true, issues: [], summary: "Looks good." },
      timeline: [],
    });
    check(context.includes("## Orchestrated context"), "has header");
    check(context.includes("Explorer findings"), "includes findings");
    check(context.includes("Add a feature"), "includes plan");
    check(context.includes("revised 1 time(s)"), "notes revision count");
  }

  console.log("\n8. max-iteration termination");
  {
    const config = loadOrchestrationConfig();
    const manager = new OrchestrationManager(
      config,
      createAlwaysFailingMock(),
      "C:/proj",
      "user-session-2"
    );
    const result = await manager.run("Hard task", {
      type: "implementation",
      complexity: "hard",
      confidence: 0.9,
    });
    check(result.ok === true, "run completes without throwing");
    check(
      result.state.iterations === config.maxIterations,
      `stops at maxIterations (${config.maxIterations})`
    );
    check(
      result.state.failed !== undefined,
      "records termination reason"
    );
  }

  console.log("\n9. fallback on agent failure");
  {
    const config = loadOrchestrationConfig();
    const manager = new OrchestrationManager(
      config,
      createThrowingMock(),
      "C:/proj",
      "user-session-3"
    );
    const result = await manager.run("Broken", {
      type: "implementation",
      complexity: "hard",
      confidence: 0.9,
    });
    check(result.ok === false, "run reports failure");
    check(result.state.failed !== undefined, "failure recorded in state");
  }

  console.log("\n10. classifier (V3)");
  {
    const clearImpl = classifyTask(
      "Implement a Java function to find the longest palindrome substring"
    );
    check(clearImpl.type === "implementation", "implementation request classified");
    check(
      clearImpl.confidence >= 0.6,
      "clear implementation stays above the routing threshold"
    );

    const clearPlanning = classifyTask(
      "Design the architecture for a multi-agent coding assistant"
    );
    check(clearPlanning.type === "planning", "planning request classified");
    check(
      clearPlanning.confidence >= 0.6,
      "clear planning stays above the routing threshold"
    );

    const clearDebug = classifyTask(
      "My Java code is throwing a NullPointerException. Help me debug it."
    );
    check(clearDebug.type === "debugging", "debugging request classified");
    check(
      clearDebug.confidence >= 0.6,
      "clear debugging stays above the routing threshold"
    );

    check(
      classifyTask("Review my code for best practices.").type === "review",
      "review request classified"
    );
    check(
      classifyTask("What is the difference between an array and a list?").type ===
        "explanation",
      "explanation request classified"
    );

    // Mixed intent: the lead imperative must win over supporting verbs.
    const mixedDesign = classifyTask(
      "Design a system that implements authentication and explain how it works"
    );
    check(
      mixedDesign.type === "planning",
      "lead 'Design' verb beats subordinate implementation/explanation signals"
    );

    const mixedMultiAgent = classifyTask(
      "Design a multi-agent system where a planner creates an implementation plan, a coder implements it, and a validator checks the result."
    );
    check(
      mixedMultiAgent.type === "planning",
      "mixed planning + implementation classifies as planning"
    );

    const mixedImplExplanation = classifyTask(
      "Implement the feature and explain how it works."
    );
    check(
      mixedImplExplanation.type === "implementation",
      "lead 'Implement' verb beats a trailing explanation"
    );

    const mixedDebugExplanation = classifyTask(
      "My code is crashing with a NullPointerException. Explain what went wrong."
    );
    check(
      mixedDebugExplanation.type === "debugging",
      "debugging wins over an explanation clause"
    );

    const debugWhy = classifyTask(
      "Why is my code crashing with a NullPointerException?"
    );
    check(
      debugWhy.type === "debugging" && debugWhy.confidence >= 0.6,
      "dominant debugging intent stays above the routing threshold"
    );

    // Stem variants of one word count as a single intent signal.
    const variants = classifyTask(
      "implementing implementation implements implement"
    );
    const singleStem = classifyTask("implement");
    check(variants.type === "implementation", "stem variants map to implementation");
    checkEqual(
      variants.confidence,
      singleStem.confidence,
      "stem variants count once (same confidence as a single stem)"
    );

    // Word-boundary matching must not produce phantom partial matches.
    const boundary = classifyTask("Let me plane the wood and recode it");
    check(
      boundary.confidence === 0,
      "partial words like 'plane'/'recode' do not match 'plan'/'code'"
    );

    // Short conversational prompts carry no intent.
    check(
      classifyTask("Hello!").confidence === 0,
      "conversational greeting has zero confidence"
    );
    check(
      classifyTask("Thanks, that was helpful").confidence === 0,
      "thanks message has zero confidence"
    );

    // Genuinely ambiguous prompts are honestly scored as a tie.
    const ambiguous = classifyTask("Explain and implement the feature.");
    check(
      ambiguous.confidence === 0,
      "perfectly ambiguous prompt has zero confidence"
    );

    // Probe-driven hardening: question openers are explanation, not
    // implementation-via-generic-words.
    check(
      classifyTask("What does this function do?").type === "explanation",
      "'what does X do' classifies as explanation"
    );
    check(
      classifyTask("I think my code has an issue").type === "debugging",
      "an 'issue' hints debugging over a lone 'code'"
    );
    const fixIt = classifyTask("Fix my code, it is broken");
    check(
      fixIt.type === "debugging" && fixIt.confidence >= 0.6,
      "'fix' maps to debugging and stays above the routing threshold"
    );
    check(
      classifyTask("How should I build this?").type === "planning",
      "'how should i build' leads planning over the subordinate 'build'"
    );
    check(
      classifyTask("Help me understand this error").type === "explanation",
      "'help me understand' wins over a bare 'error'"
    );
    const addFeature = classifyTask("Add a feature");
    check(addFeature.type === "implementation", "generic words still map to implementation");
    check(
      addFeature.confidence < 1,
      "evidence floor stops a lone generic word from claiming certainty"
    );
    check(
      classifyTask("Review my Java code for performance issues.").type ===
        "review",
      "review beats adjacent debugging words like 'issue'/'performance'"
    );

    check(
      classifyTask("Implement a scalable microservices architecture for an agent orchestrator")
        .complexity === "hard",
      "hard complexity detected"
    );

    check(
      classifyTask("Refactor the auth module to use a database").complexity === "medium",
      "medium complexity detected"
    );
    check(
      classifyTask("Add logging to this function").complexity === "simple",
      "simple complexity detected"
    );

    const gibberish = classifyTask("asdf qwer zxcv");
    check(gibberish.confidence === 0, "unknown input has zero confidence");
    check(gibberish.complexity === "medium", "unknown input defaults to medium");
  }

  console.log("\n11. routing");
  {
    const impl = getRoute("implementation");
    checkEqual(impl.model, "opencode/big-pickle", "implementation route model from config");
    checkEqual(impl.agent, "build", "implementation route agent from config");

    const planning = getRoute("planning");
    checkEqual(planning.agent, "plan", "planning route agent from config");

    let explanation: ReturnType<typeof getRoute> | undefined;
    let threw = false;
    try {
      explanation = getRoute("explanation");
    } catch {
      threw = true;
    }
    check(threw === false, "explanation route resolves without throwing");
    check(explanation !== undefined, "explanation route exists");
  }

  console.log("\n12. fallback + threshold");
  {
    const fallback = getFallbackRoute();
    checkEqual(fallback.model, "opencode/big-pickle", "fallback model from config");
    checkEqual(fallback.agent, "build", "fallback agent from config");
    check(getConfidenceThreshold() === 0.3, "confidence threshold from config");

    const planningFallback = getFallbackRoute("planning");
    checkEqual(
      planningFallback.agent,
      "plan",
      "fallback keeps the classified type's agent"
    );
    checkEqual(
      planningFallback.model,
      "opencode/big-pickle",
      "fallback swaps in the fallback model"
    );

    const missingType = getFallbackRoute("review");
    checkEqual(
      missingType.agent,
      "plan",
      "fallback resolves agent for review type"
    );
  }

  console.log("\n13. classifier demo (exact prompts)");
  {
    const demo = [
      "Design a multi-agent system where a planner creates an implementation plan, a coder implements it, and a validator checks the result.",
      "Design the architecture for a multi-agent coding assistant.",
      "Implement a Java function to find the longest palindrome substring.",
      "My Java code is throwing a NullPointerException. Help me debug it.",
      "Review my Java code for performance issues.",
      "Explain why a priority queue is useful here.",
    ];
    for (const prompt of demo) {
      const { type, complexity, confidence } = classifyTask(prompt);
      console.log(
        `  ${prompt}\n    -> ${type} (${complexity}, confidence ${confidence})`
      );
    }
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) {
    process.exit(1);
  }
}

function createAlwaysFailingMock(): OpencodeClient {
  const mock: any = {
    session: {
      async create() {
        return { data: { id: "scratch-fail" } };
      },
      async delete() {
        return { data: {} };
      },
      async prompt({ body }: { body: any }) {
        const text = String(body.parts?.[0]?.text ?? "").toLowerCase();
        let reply: string;
        if (text.includes("return your review")) {
          reply = JSON.stringify({
            passed: false,
            issues: [{ severity: "major", description: "still bad", suggestion: "fix" }],
            summary: "no",
          });
        } else if (text.includes("produce an implementation plan")) {
          reply = JSON.stringify(PLAN);
        } else if (text.includes("return your findings")) {
          reply = JSON.stringify(EXPLORER_FINDINGS);
        } else {
          reply = JSON.stringify(PLAN);
        }
        return {
          data: {
            info: { tokens: { input: 10, output: 10 } },
            parts: [{ type: "text", text: reply }],
          },
        };
      },
    },
  };
  return mock as OpencodeClient;
}

function createThrowingMock(): OpencodeClient {
  const mock: any = {
    session: {
      async create() {
        return { data: { id: "scratch-throw" } };
      },
      async delete() {
        return { data: {} };
      },
      async prompt() {
        throw new Error("provider unavailable");
      },
    },
  };
  return mock as OpencodeClient;
}

main().catch((error) => {
  console.error("selftest crashed:", error);
  process.exit(1);
});
