import type { ClassificationResult } from "../classifier.js";
import { runStrandsAgent, parseJsonObject, AGENT_SYSTEM_PROMPTS } from "./agents.js";
import { log } from "./logger.js";
import { createState, persistState } from "./state.js";
import type {
  AgentRoute,
  AgentTimelineEntry,
  ExplorerFindings,
  ImplementationPlan,
  OpencodeClient,
  OrchestrationConfig,
  OrchestrationRun,
  OrchestrationState,
  ReviewReport,
} from "./types.js";

/**
 * Owns the multi-agent orchestration pipeline for a single complex request.
 *
 * The pipeline is:
 *   Explorer -> Planner -> Reviewer -> (Fixer -> Reviewer)...
 *
 * Each agent is a Strands Agent whose model is bridged to a fresh OpenCode
 * scratch session. OpenCode's own agent loop (with tools + permissions) does
 * the actual repository work. The Reviewer->Fixer loop is bounded by
 * maxIterations, and any failure results in a graceful fallback.
 */
export class OrchestrationManager {
  constructor(
    private readonly config: OrchestrationConfig,
    private readonly client: OpencodeClient,
    private readonly directory: string,
    private readonly sessionID: string
  ) {}

  async run(
    request: string,
    classification: ClassificationResult
  ): Promise<OrchestrationRun> {
    const started = Date.now();
    const scratchSessionID = await this.createScratchSession();

    const state = createState({
      sessionID: this.sessionID,
      scratchSessionID,
      directory: this.directory,
      request,
      classification,
      maxIterations: this.config.maxIterations,
    });

    log(`orchestration run started for session ${this.sessionID}`);

    try {
      state.explorer = await this.explore(request, state);
      state.plan = await this.plan(request, state);
      state.review = await this.review(request, state);

      // Bounded Reviewer -> Fixer loop.
      while (
        !state.review.passed &&
        state.iterations < this.config.maxIterations
      ) {
        state.iterations += 1;
        log(
          `review failed (${state.review.issues.length} issues), fixer iteration ${state.iterations}/${this.config.maxIterations}`
        );
        state.plan = await this.fix(request, state);
        state.review = await this.review(request, state);
      }

      state.failed = state.review.passed
        ? undefined
        : `max iterations (${this.config.maxIterations}) reached without a passing review`;

      persistState(state);

      const ms = Date.now() - started;
      log(
        `orchestration run finished in ${ms}ms, passed=${state.review.passed}, iterations=${state.iterations}`
      );

      return { ok: true, state };
    } catch (error) {
      const message = `orchestration failed: ${String(error)}`;
      log(message, "ERROR");
      state.failed = message;
      persistState(state);
      return { ok: false, state };
    } finally {
      await this.deleteScratchSession(state);
    }
  }

  private async explore(
    request: string,
    state: OrchestrationState
  ): Promise<ExplorerFindings> {
    const userText = [
      `Original request: ${request}`,
      `Repository directory: ${this.directory}`,
      "Explore the repository and return your findings as JSON.",
    ].join("\n");

    const { text, inputTokens, outputTokens } = await this.invokeAgent(
      "explorer",
      userText,
      state
    );
    const findings = parseJsonObject<ExplorerFindings>(text);
    log(`explorer findings: ${JSON.stringify(findings).slice(0, 500)}`);
    return findings;
  }

  private async plan(
    request: string,
    state: OrchestrationState
  ): Promise<ImplementationPlan> {
    const userText = [
      `Original request: ${request}`,
      "Explorer findings:",
      JSON.stringify(state.explorer, null, 2),
      "Produce an implementation plan as JSON.",
    ].join("\n");

    const { text, inputTokens, outputTokens } = await this.invokeAgent(
      "planner",
      userText,
      state
    );
    const plan = parseJsonObject<ImplementationPlan>(text);
    log(`planner plan: ${plan.title}`);
    return plan;
  }

  private async review(
    request: string,
    state: OrchestrationState
  ): Promise<ReviewReport> {
    const userText = [
      `Original request: ${request}`,
      "Explorer findings:",
      JSON.stringify(state.explorer, null, 2),
      "Implementation plan to review:",
      JSON.stringify(state.plan, null, 2),
      "Return your review as JSON.",
    ].join("\n");

    const { text } = await this.invokeAgent("reviewer", userText, state);
    const report = parseJsonObject<ReviewReport>(text);
    log(
      `reviewer verdict: passed=${report.passed} issues=${Array.isArray(report.issues) ? report.issues.length : "?"}`
    );
    return report;
  }

  private async fix(
    request: string,
    state: OrchestrationState
  ): Promise<ImplementationPlan> {
    const userText = [
      `Original request: ${request}`,
      "Current plan:",
      JSON.stringify(state.plan, null, 2),
      "Reviewer issues to address:",
      JSON.stringify(state.review?.issues ?? [], null, 2),
      "Return the revised plan as JSON.",
    ].join("\n");

    const { text } = await this.invokeAgent("fixer", userText, state);
    const plan = parseJsonObject<ImplementationPlan>(text);
    log(`fixer produced revised plan: ${plan.title}`);
    return plan;
  }

  private async invokeAgent(
    id: keyof typeof this.config.agents,
    userText: string,
    state: OrchestrationState
  ): Promise<{ text: string; inputTokens?: number; outputTokens?: number }> {
    const route: AgentRoute = this.config.agents[id];
    const started = Date.now();

    // Each agent runs against its own scratch session so the context (and
    // therefore token cost) stays small and predictable. Prior agent outputs
    // are passed explicitly via the prompt.
    const scratchSessionID = await this.createScratchSession();

    try {
      const result = await runStrandsAgent({
        id,
        client: this.client,
        sessionID: scratchSessionID,
        directory: this.directory,
        route,
        userText,
      });

      const entry: AgentTimelineEntry = {
        agent: id,
        ok: true,
        at: new Date().toISOString(),
        ms: Date.now() - started,
        inputTokens: result.inputTokens,
        outputTokens: result.outputTokens,
      };
      state.timeline.push(entry);

      return result;
    } catch (error) {
      const entry: AgentTimelineEntry = {
        agent: id,
        ok: false,
        at: new Date().toISOString(),
        ms: Date.now() - started,
      };
      state.timeline.push(entry);
      throw error;
    } finally {
      if (this.config.deleteScratchSession) {
        await this.tryDeleteSession(scratchSessionID);
      }
    }
  }

  private async createScratchSession(): Promise<string> {
    const session = await this.client.session.create({
      query: { directory: this.directory },
    });
    if (session.error) {
      throw new Error(
        `failed to create scratch session: ${JSON.stringify(session.error)}`
      );
    }
    return session.data.id;
  }

  private async deleteScratchSession(state: OrchestrationState): Promise<void> {
    if (!this.config.deleteScratchSession) {
      return;
    }
    await this.tryDeleteSession(state.scratchSessionID);
  }

  private async tryDeleteSession(sessionID: string): Promise<void> {
    try {
      await this.client.session.delete({ path: { id: sessionID } });
    } catch (error) {
      log(`failed to delete scratch session ${sessionID}: ${String(error)}`, "WARN");
    }
  }
}

export const SYSTEM_PROMPTS = AGENT_SYSTEM_PROMPTS;
