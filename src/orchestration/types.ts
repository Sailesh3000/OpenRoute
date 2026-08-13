import type { createOpencodeClient } from "@opencode-ai/sdk";
import type { Complexity, TaskType } from "../classifier.js";

/**
 * The subset of the OpenCode SDK client that the orchestration layer uses.
 * Kept structural so a mock client can be injected in tests.
 */
export type OpencodeClient = ReturnType<typeof createOpencodeClient>;

/** Strands agents the orchestrator can invoke. */
export type AgentId = "explorer" | "planner" | "reviewer" | "fixer";

/** A model + agent route, mirroring the existing router config format. */
export type AgentRoute = {
  /** "provider/model" string, e.g. "opencode/big-pickle". */
  model: string;
  /** OpenCode agent name, e.g. "build" or "plan". */
  agent: string;
  /** Max output tokens for the underlying OpenCode run. */
  maxTokens?: number;
  /** Sampling temperature for the underlying OpenCode run. */
  temperature?: number;
};

/** Orchestration configuration, loaded from config.yaml. */
export type OrchestrationConfig = {
  enabled: boolean;
  /** Only orchestrate when the classifier returns one of these complexities. */
  complexity: Complexity[];
  /** Only orchestrate when classifier confidence is at least this. */
  minConfidence: number;
  /** Task types eligible for orchestration. */
  types: TaskType[];
  /** Upper bound on Reviewer -> Fixer loop iterations. */
  maxIterations: number;
  /** Delete the scratch session after the run. */
  deleteScratchSession: boolean;
  /** Per-agent routes. */
  agents: Record<AgentId, AgentRoute>;
};

export type ExplorerFindings = {
  files: string[];
  relevantFiles: string[];
  existingImplementations: string[];
  dependencies: string[];
  summary: string;
};

export type ImplementationStep = {
  step: string;
  files: string[];
  description: string;
};

export type ImplementationPlan = {
  title: string;
  approach: string;
  steps: ImplementationStep[];
  risks: string[];
  verification: string[];
};

export type ReviewIssue = {
  severity: "critical" | "major" | "minor";
  description: string;
  location?: string;
  suggestion: string;
};

export type ReviewReport = {
  passed: boolean;
  issues: ReviewIssue[];
  summary: string;
};

export type AgentTimelineEntry = {
  agent: AgentId;
  ok: boolean;
  at: string;
  ms: number;
  inputTokens?: number;
  outputTokens?: number;
};

/** Serializable state of a single orchestration run. */
export type OrchestrationState = {
  version: 1;
  sessionID: string;
  scratchSessionID: string;
  directory: string;
  request: string;
  classification: {
    type: TaskType;
    complexity: Complexity;
    confidence: number;
  };
  iterations: number;
  maxIterations: number;
  explorer?: ExplorerFindings;
  plan?: ImplementationPlan;
  review?: ReviewReport;
  timeline: AgentTimelineEntry[];
  failed?: string;
};

export type OrchestrationRun = {
  ok: boolean;
  state: OrchestrationState;
};
