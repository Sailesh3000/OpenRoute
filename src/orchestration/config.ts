import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import type { AgentId, OrchestrationConfig } from "./types.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const CONFIG_PATH = path.resolve(__dirname, "../../config.yaml");

const DEFAULTS: OrchestrationConfig = {
  enabled: true,
  complexity: ["hard"],
  minConfidence: 0.6,
  types: ["implementation", "debugging", "planning"],
  maxIterations: 3,
  deleteScratchSession: true,
  agents: {
    explorer: { model: "opencode/big-pickle", agent: "build", maxTokens: 2000, temperature: 0.2 },
    planner: { model: "opencode-go/minimax-m2.7", agent: "plan", maxTokens: 3000, temperature: 0.2 },
    reviewer: { model: "opencode-go/deepseek-v4-flash", agent: "build", maxTokens: 2000, temperature: 0 },
    fixer: { model: "opencode-go/minimax-m2.7", agent: "plan", maxTokens: 3000, temperature: 0.2 },
  },
};

/** Loads the orchestration config from config.yaml, merging over defaults. */
export function loadOrchestrationConfig(): OrchestrationConfig {
  let raw: Record<string, unknown> = {};

  try {
    raw = parse(fs.readFileSync(CONFIG_PATH, "utf-8")) ?? {};
  } catch (error) {
    console.error(`[orchestration] failed to read ${CONFIG_PATH}: ${String(error)}`);
    return DEFAULTS;
  }

  const orch = (raw.orchestration ?? {}) as Record<string, unknown>;

  const agents = { ...DEFAULTS.agents } as OrchestrationConfig["agents"];

  const agentRaw = (orch.agents ?? {}) as Record<string, unknown>;
  for (const id of Object.keys(agents) as AgentId[]) {
    const entry = (agentRaw[id] ?? {}) as Record<string, unknown>;
    if (typeof entry.model === "string") {
      agents[id] = {
        ...agents[id],
        model: entry.model,
        agent: typeof entry.agent === "string" ? entry.agent : agents[id].agent,
        maxTokens: typeof entry.maxTokens === "number" ? entry.maxTokens : agents[id].maxTokens,
        temperature: typeof entry.temperature === "number" ? entry.temperature : agents[id].temperature,
      };
    }
  }

  return {
    enabled: typeof orch.enabled === "boolean" ? orch.enabled : DEFAULTS.enabled,
    complexity: Array.isArray(orch.complexity)
      ? (orch.complexity as OrchestrationConfig["complexity"])
      : DEFAULTS.complexity,
    minConfidence: typeof orch.minConfidence === "number" ? orch.minConfidence : DEFAULTS.minConfidence,
    types: Array.isArray(orch.types) ? (orch.types as OrchestrationConfig["types"]) : DEFAULTS.types,
    maxIterations: typeof orch.maxIterations === "number" ? orch.maxIterations : DEFAULTS.maxIterations,
    deleteScratchSession:
      typeof orch.deleteScratchSession === "boolean"
        ? orch.deleteScratchSession
        : DEFAULTS.deleteScratchSession,
    agents,
  };
}
