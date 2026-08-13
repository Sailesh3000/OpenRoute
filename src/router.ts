import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import type { TaskType } from "./classifier.js";

type Route = {
  model: string;
  agent: string;
};

type Config = {
  confidence?: {
    threshold?: number;
  };
  routes?: Partial<Record<TaskType, Route>>;
  fallback?: Route;
};

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const configPath = path.resolve(__dirname, "../config.yaml");

let config: Config = {};
try {
  config = parse(fs.readFileSync(configPath, "utf-8")) ?? {};
} catch {
  // If the config file is missing or unreadable, fall back to defaults so
  // the plugin still loads.
}

export function getRoute(taskType: TaskType): Route {
  const route = config.routes?.[taskType];

  if (!route) {
    // No explicit route for this type: degrade to the fallback route instead
    // of throwing, so routing stays graceful for partially-configured setups.
    return getFallbackRoute(taskType);
  }

  return route;
}

/**
 * The route used when a classification is not confident enough for its normal
 * route. Keeps the classified task type's agent (so a planning task still runs
 * on the `plan` agent) while swapping in the configured fallback model.
 */
export function getFallbackRoute(taskType?: TaskType): Route {
  const fallback =
    config.fallback ?? { model: "opencode-go/deepseek-v4-flash", agent: "build" };

  if (!taskType) {
    return fallback;
  }

  const typeRoute = config.routes?.[taskType];
  return { model: fallback.model, agent: typeRoute?.agent ?? fallback.agent };
}

export function getConfidenceThreshold(): number {
  return config.confidence?.threshold ?? 0.6;
}
