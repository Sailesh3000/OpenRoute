import fs from "node:fs";
import path from "node:path";
import type { ClassificationResult } from "../classifier.js";
import type { OrchestrationState } from "./types.js";

export function stateDir(directory: string): string {
  return path.join(directory, ".opencode", "orchestration");
}

export function createState(input: {
  sessionID: string;
  scratchSessionID: string;
  directory: string;
  request: string;
  classification: ClassificationResult;
  maxIterations: number;
}): OrchestrationState {
  return {
    version: 1,
    sessionID: input.sessionID,
    scratchSessionID: input.scratchSessionID,
    directory: input.directory,
    request: input.request,
    classification: {
      type: input.classification.type,
      complexity: input.classification.complexity,
      confidence: input.classification.confidence,
    },
    iterations: 0,
    maxIterations: input.maxIterations,
    timeline: [],
  };
}

export function persistState(state: OrchestrationState): void {
  try {
    const dir = stateDir(state.directory);
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `run-${state.sessionID}.json`);
    fs.writeFileSync(file, JSON.stringify(state, null, 2), "utf-8");
  } catch (error) {
    // Persistence is best-effort; never fail orchestration over it.
    console.error(`[orchestration] failed to persist state: ${String(error)}`);
  }
}
