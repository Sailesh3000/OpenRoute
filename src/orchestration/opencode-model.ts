import {
  Model,
  type BaseModelConfig,
  type Message,
  type ModelStreamEvent,
  type StreamOptions,
  type SystemPrompt,
} from "@strands-agents/sdk";
import { log } from "./logger.js";
import type { OpencodeClient } from "./types.js";

/**
 * Configuration for the OpenCodeModel bridge.
 * Extends BaseModelConfig with the OpenCode provider/model/agent identifiers.
 */
export type OpenCodeModelConfig = BaseModelConfig & {
  providerID: string;
  modelID: string;
  agent: string;
};

type OpenCodeModelDeps = {
  client: OpencodeClient;
  sessionID: string;
  directory: string;
};

/**
 * A Strands Model that delegates inference to the OpenCode server.
 *
 * The Strands agent loop calls `stream()`, which forwards the conversation to
 * an OpenCode session via `client.session.prompt()`. OpenCode's own agent loop
 * (with its native tools and permission system) handles the actual work, then
 * the resulting assistant text is streamed back into Strands as text events.
 *
 * Because the underlying OpenCode run performs tool execution, Strands agents
 * never emit toolUse blocks through this model — they are pure reasoning
 * agents, and Strands contributes the orchestration framework (hooks, state,
 * structured prompts, iteration control) rather than its own tool executor.
 */
export class OpenCodeModel extends Model<OpenCodeModelConfig> {
  private config: OpenCodeModelConfig;
  private deps: OpenCodeModelDeps;

  constructor(deps: OpenCodeModelDeps, config: OpenCodeModelConfig) {
    super();
    this.deps = deps;
    this.config = config;
  }

  updateConfig(config: Partial<OpenCodeModelConfig>): void {
    this.config = { ...this.config, ...config };
  }

  getConfig(): OpenCodeModelConfig {
    return this.config;
  }

  async *stream(
    messages: Message[],
    options?: StreamOptions
  ): AsyncIterable<ModelStreamEvent> {
    const started = Date.now();
    const system = systemPromptToText(options?.systemPrompt);
    const body = serializeMessages(messages);
    const prompt = [system, body].filter(Boolean).join("\n\n");

    let reply = "";
    let inputTokens = 0;
    let outputTokens = 0;

    try {
      const res = await this.deps.client.session.prompt({
        path: { id: this.deps.sessionID },
        query: { directory: this.deps.directory },
        body: {
          parts: [{ type: "text", text: prompt }],
          model: {
            providerID: this.config.providerID,
            modelID: this.config.modelID,
          },
          agent: this.config.agent,
          ...(system ? { system } : {}),
        },
      });

      if (res.error) {
        throw new Error(`OpenCode run failed: ${JSON.stringify(res.error)}`);
      }

      const { info, parts } = res.data;
      if (info?.error) {
        throw new Error(`OpenCode run failed: ${JSON.stringify(info.error)}`);
      }

      reply = extractOpenCodeText(parts);
      inputTokens = info?.tokens?.input ?? 0;
      outputTokens = info?.tokens?.output ?? 0;
    } catch (error) {
      log(`OpenCodeModel stream error: ${String(error)}`, "ERROR");
      throw error;
    }

    const latencyMs = Date.now() - started;

    log(
      `model call → ${this.config.agent}/${this.config.modelID} input=${inputTokens} output=${outputTokens} ${latencyMs}ms`
    );

    yield { type: "modelMessageStartEvent", role: "assistant" };
    yield { type: "modelContentBlockStartEvent", start: undefined };
    yield {
      type: "modelContentBlockDeltaEvent",
      delta: { type: "textDelta", text: reply },
    };
    yield { type: "modelContentBlockStopEvent" };
    yield { type: "modelMessageStopEvent", stopReason: "endTurn" };
    yield {
      type: "modelMetadataEvent",
      usage: {
        inputTokens,
        outputTokens,
        totalTokens: inputTokens + outputTokens,
      },
      metrics: { latencyMs },
    };
  }
}

export function systemPromptToText(system?: SystemPrompt): string {
  if (!system) {
    return "";
  }
  if (typeof system === "string") {
    return system;
  }
  const parts: string[] = [];
  for (const block of system) {
    if (block.type === "textBlock") {
      parts.push(block.text);
    } else if (block.type === "guardContentBlock" && block.text?.text) {
      parts.push(block.text.text);
    }
  }
  return parts.join("\n\n");
}

/**
 * Serializes a Strands conversation into plain text. Reasoning blocks are
 * intentionally excluded so chain-of-thought is never surfaced.
 */
export function serializeMessages(messages: Message[]): string {
  const blocks: string[] = [];

  for (const message of messages) {
    const content: string[] = [];
    for (const block of message.content) {
      switch (block.type) {
        case "textBlock":
          content.push(block.text);
          break;
        case "toolResultBlock":
          for (const item of block.content) {
            if (item.type === "textBlock") {
              content.push(item.text);
            } else if (item.type === "jsonBlock") {
              content.push(JSON.stringify(item.json));
            }
          }
          break;
        case "toolUseBlock":
          content.push(`[tool call: ${block.name}]`);
          break;
        case "reasoningBlock":
          // Intentionally omitted — never expose chain-of-thought.
          break;
        default:
          break;
      }
    }
    if (content.length > 0) {
      blocks.push(`[${message.role}]\n${content.join("\n")}`);
    }
  }

  return blocks.join("\n\n");
}

export function extractOpenCodeText(
  parts: Array<{ type: string; text?: string }>
): string {
  return parts
    .filter((part) => part.type === "text" && typeof part.text === "string")
    .map((part) => part.text)
    .join("\n");
}
