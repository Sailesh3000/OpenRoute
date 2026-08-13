import type { Plugin } from "@opencode-ai/plugin";
import { appendFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { classifyTask } from "./classifier.js";
import {
  getRoute,
  getFallbackRoute,
  getConfidenceThreshold,
} from "./router.js";
import { loadOrchestrationConfig } from "./orchestration/config.js";
import { shouldOrchestrate } from "./orchestration/decision.js";
import { OrchestrationManager } from "./orchestration/orchestrator.js";
import {
  renderOrchestrationContext,
  summarizeOrchestration,
} from "./orchestration/prompt.js";
import { log as orchLog } from "./orchestration/logger.js";

export const OpenCodeRouter: Plugin = async ({ client, directory }) => {
  // Router logs are written to the workspace's .opencode directory so they
  // never pollute the project itself and are covered by .gitignore. Set
  // OPENCODE_ROUTER_LOG to redirect them anywhere you like.
  const logFile =
    process.env.OPENCODE_ROUTER_LOG ??
    path.join(directory, ".opencode", "router-debug.log");

  function log(message: string) {
    try {
      mkdirSync(path.dirname(logFile), { recursive: true });
      appendFileSync(
        logFile,
        `[${new Date().toISOString()}] ${message}\n`
      );
    } catch {
      // Logging is best-effort and must never break the hook.
    }
  }

  log("🚦 PLUGIN LOADED");

  const orchestrationConfig = loadOrchestrationConfig();
  const confidenceThreshold = getConfidenceThreshold();

  return {
    "chat.message": async (input, output) => {
      const text = output.parts
        .map((part: any) => {
          if (part.type === "text") {
            return part.text;
          }

          return "";
        })
        .join("\n");

      const classification = classifyTask(text);
      const { type: taskType, confidence, complexity } = classification;

      log(`USER MESSAGE: ${text}`);
      log(`TASK TYPE: ${taskType}`);
      log(`CONFIDENCE: ${confidence}`);
      log(`COMPLEXITY: ${complexity}`);

      // Multi-agent orchestration path for complex tasks. When it succeeds,
      // the orchestrated context is injected into the current turn and the
      // existing router picks the delivery model/agent below.
      let orchestrated = false;
      try {
        if (shouldOrchestrate(orchestrationConfig, classification)) {
          log("ORCHESTRATION: STARTING");

          const manager = new OrchestrationManager(
            orchestrationConfig,
            client,
            directory,
            input.sessionID
          );

          const result = await manager.run(text, classification);
          log(
            `ORCHESTRATION: ${summarizeOrchestration(result.state)}`
          );

          if (result.ok) {
            // The hook's output parts are full server-side Part objects;
            // a synthetic text part is accepted by OpenCode and marks the
            // orchestrated context as injected rather than user-authored.
            output.parts.push({
              type: "text",
              text: renderOrchestrationContext(result.state),
              synthetic: true,
            } as any);
            orchestrated = true;
          }
        }
      } catch (error) {
        orchLog(`chat.message orchestration error: ${String(error)}`, "ERROR");
      }

      // Existing single-agent routing. This is also the delivery route for
      // orchestrated tasks (the orchestrator only adds context; it does not
      // own a second routing system).
      let route;
      try {
        route = getRoute(taskType);

        if (classification.confidence < confidenceThreshold) {
          log(
            `LOW CONFIDENCE (${classification.confidence}) → FALLBACK`
          );

          route = getFallbackRoute(taskType);
        }
      } catch (error) {
        log(`ROUTE ERROR for ${taskType}: ${String(error)} → FALLBACK`);
        route = getFallbackRoute(taskType);
      }

      const [providerID, ...modelParts] = route.model.split("/");
      const modelID = modelParts.join("/");

      output.message.model = {
        providerID,
        modelID,
      };

      output.message.agent = route.agent;

      log(`MODEL: ${route.model}`);
      log(`AGENT: ${route.agent}`);
      log(`ORCHESTRATED: ${orchestrated}`);
    },
  };
};

export default OpenCodeRouter;
