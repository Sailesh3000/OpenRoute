import type { OrchestrationState } from "./types.js";

/**
 * Renders the orchestration result into a compact markdown block that is
 * injected into the current turn's parts so the implementing model has the
 * full orchestrated context (findings + plan + review) without exposing any
 * agent chain-of-thought.
 */
export function renderOrchestrationContext(state: OrchestrationState): string {
  const lines: string[] = [
    "## Orchestrated context (produced by the multi-agent orchestrator)",
    "",
    "You are implementing the user's request. Use the findings and plan below.",
    "",
  ];

  if (state.explorer) {
    lines.push("### Explorer findings");
    lines.push("", state.explorer.summary);
    if (state.explorer.relevantFiles.length > 0) {
      lines.push("", "**Relevant files:**");
      for (const file of state.explorer.relevantFiles) {
        lines.push(`- ${file}`);
      }
    }
    if (state.explorer.existingImplementations.length > 0) {
      lines.push("", "**Existing implementations:**");
      for (const item of state.explorer.existingImplementations) {
        lines.push(`- ${item}`);
      }
    }
    lines.push("");
  }

  if (state.plan) {
    lines.push("### Implementation plan");
    lines.push("", `**${state.plan.title}**`, "", state.plan.approach, "");
    for (const step of state.plan.steps) {
      lines.push(`1. **${step.step}** — ${step.description}`);
      if (step.files.length > 0) {
        lines.push(`   Files: ${step.files.join(", ")}`);
      }
    }
    if (state.plan.risks.length > 0) {
      lines.push("", "**Risks:**");
      for (const risk of state.plan.risks) {
        lines.push(`- ${risk}`);
      }
    }
    if (state.plan.verification.length > 0) {
      lines.push("", "**Verification:**");
      for (const item of state.plan.verification) {
        lines.push(`- ${item}`);
      }
    }
    lines.push("");
  }

  if (state.review) {
    lines.push("### Reviewer report");
    lines.push("", state.review.summary);
    if (state.review.issues.length > 0) {
      lines.push("", "**Remaining issues:**");
      for (const issue of state.review.issues) {
        lines.push(
          `- [${issue.severity}] ${issue.description}${issue.location ? ` (${issue.location})` : ""}`
        );
        if (issue.suggestion) {
          lines.push(`  Suggestion: ${issue.suggestion}`);
        }
      }
    }
    lines.push("");
  }

  if (state.iterations > 0) {
    lines.push(
      `_Note: the plan was revised ${state.iterations} time(s) during review._`,
      ""
    );
  }

  return lines.join("\n");
}

/** Human-readable summary of what the orchestrator did (for logs). */
export function summarizeOrchestration(state: OrchestrationState): string {
  return [
    `agents run: ${state.timeline.map((entry) => entry.agent).join(", ")}`,
    `review passed: ${state.review?.passed}`,
    `iterations: ${state.iterations}`,
    state.failed ? `failure: ${state.failed}` : null,
  ]
    .filter(Boolean)
    .join(" | ");
}
