import type { ClassificationResult } from "../classifier.js";
import type { OrchestrationConfig } from "./types.js";

/**
 * Decides whether a classified request should be handled by the multi-agent
 * orchestrator instead of the existing single-agent routing.
 *
 * Kept deliberately simple so it can be unit-tested in isolation.
 */
export function shouldOrchestrate(
  config: OrchestrationConfig,
  classification: ClassificationResult
): boolean {
  if (!config.enabled) {
    return false;
  }

  if (!config.types.includes(classification.type)) {
    return false;
  }

  if (!config.complexity.includes(classification.complexity)) {
    return false;
  }

  if (classification.confidence < config.minConfidence) {
    return false;
  }

  return true;
}
