import { Agent, type Message } from "@strands-agents/sdk";
import { OpenCodeModel } from "./opencode-model.js";
import { log } from "./logger.js";
import type { AgentId, AgentRoute, OpencodeClient } from "./types.js";

export const AGENT_SYSTEM_PROMPTS: Record<AgentId, string> = {
  explorer: `You are the Explorer agent in a multi-agent coding orchestrator.
Your job is to understand the repository and gather the information needed to implement the user's request.

Use the available read-only tools (read, glob, grep) to:
- Understand the repository structure
- Find the files most relevant to the request
- Identify existing implementations and dependencies

Do NOT modify any files. Do NOT run bash.

Return ONLY a JSON object (no markdown fences, no commentary) with exactly this shape:
{
  "files": ["paths you examined"],
  "relevantFiles": ["paths most relevant to the task"],
  "existingImplementations": ["existing code or modules related to the request"],
  "dependencies": ["relevant packages or modules"],
  "summary": "2-4 sentence summary of findings"
}`,

  planner: `You are the Planner agent in a multi-agent coding orchestrator.
Your job is to produce an explicit, actionable implementation plan for the user's request using the Explorer's findings.

Consider architectural tradeoffs and identify risks. Do NOT modify any files.

Return ONLY a JSON object (no markdown fences, no commentary) with exactly this shape:
{
  "title": "short title",
  "approach": "2-4 sentence description of the approach and tradeoffs",
  "steps": [
    { "step": "step title", "files": ["files to touch"], "description": "what to do" }
  ],
  "risks": ["risk 1", "risk 2"],
  "verification": ["how to verify the implementation, e.g. tests or commands"]
}`,

  reviewer: `You are the Reviewer agent in a multi-agent coding orchestrator.
Your job is to review an implementation plan against the original request and the Explorer's findings.

Check for:
- Correctness of the approach
- Whether the plan actually satisfies the original request
- Missing files or steps, regressions, and security problems
- Unnecessary complexity

Do NOT modify any files.

Return ONLY a JSON object (no markdown fences, no commentary) with exactly this shape:
{
  "passed": true or false,
  "issues": [
    { "severity": "critical" | "major" | "minor", "description": "...", "location": "optional", "suggestion": "..." }
  ],
  "summary": "1-2 sentence verdict"
}`,

  fixer: `You are the Fixer agent in a multi-agent coding orchestrator.
Your job is to revise an implementation plan to address the issues raised by the Reviewer.

Keep every part of the plan that the reviewer did not object to, and update the rest.
Do NOT modify any files.

Return ONLY a revised plan as a JSON object (no markdown fences, no commentary) with exactly this shape:
{
  "title": "short title",
  "approach": "2-4 sentence description of the approach and tradeoffs",
  "steps": [
    { "step": "step title", "files": ["files to touch"], "description": "what to do" }
  ],
  "risks": ["risk 1", "risk 2"],
  "verification": ["how to verify the implementation, e.g. tests or commands"]
}`,
};

type RunAgentInput = {
  id: AgentId;
  client: OpencodeClient;
  sessionID: string;
  directory: string;
  route: AgentRoute;
  userText: string;
};

type RunAgentResult = {
  text: string;
  inputTokens?: number;
  outputTokens?: number;
};

/**
 * Runs a single Strands agent. The agent's model is bridged to an OpenCode
 * session, so the actual tool work happens inside OpenCode with its native
 * permission system. Strands provides the agent loop, hooks, and structure.
 */
export async function runStrandsAgent(
  input: RunAgentInput
): Promise<RunAgentResult> {
  const [providerID, ...modelParts] = input.route.model.split("/");
  const modelID = modelParts.join("/");

  const model = new OpenCodeModel(
    { client: input.client, sessionID: input.sessionID, directory: input.directory },
    {
      providerID,
      modelID,
      agent: input.route.agent,
      maxTokens: input.route.maxTokens,
      temperature: input.route.temperature,
    }
  );

  const agent = new Agent({
    name: input.id,
    description: AGENT_SYSTEM_PROMPTS[input.id],
    systemPrompt: AGENT_SYSTEM_PROMPTS[input.id],
    model,
    printer: false,
    // No Strands tools are registered; all repository tool work happens
    // inside OpenCode's own agent loop via the model bridge.
    sandbox: false,
  });

  const started = Date.now();
  const result = await agent.invoke(input.userText, { limits: { turns: 2 } });
  const elapsedMs = Date.now() - started;

  const text = extractAssistantText(result.lastMessage);
  const inputTokens = result.contextSize;
  const outputTokens = result.metrics?.latestAgentInvocation?.usage?.outputTokens;

  log(`agent ${input.id} finished in ${elapsedMs}ms (${text.length} chars)`);

  return {
    text,
    inputTokens,
    outputTokens,
  };
}

function extractAssistantText(message: Message): string {
  return message.content
    .filter((block) => block.type === "textBlock")
    .map((block) => (block as { text: string }).text)
    .join("\n");
}

/**
 * Tolerantly parses a JSON object from a model response, stripping markdown
 * fences and surrounding prose.
 */
export function parseJsonObject<T>(text: string): T {
  let candidate = text.trim();

  const fence = candidate.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (fence) {
    candidate = fence[1].trim();
  }

  const open = candidate.indexOf("{");
  const close = candidate.lastIndexOf("}");
  if (open >= 0 && close > open) {
    candidate = candidate.slice(open, close + 1);
  }

  return JSON.parse(candidate) as T;
}
