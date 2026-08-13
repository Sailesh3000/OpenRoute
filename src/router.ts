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
    throw new Error(`No route configured for task type: ${taskType}`);
  }

  return route;
}

export function getFallbackRoute(): Route {
  return (
    config.fallback ?? { model: "opencode-go/deepseek-v4-flash", agent: "build" }
  );
}

export function getConfidenceThreshold(): number {
  return config.confidence?.threshold ?? 0.6;
}
