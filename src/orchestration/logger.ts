import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const DEFAULT_LOG_FILE = path.resolve(__dirname, "../../orchestration-debug.log");
const LOG_FILE = process.env.OPENCODE_ORCH_LOG ?? DEFAULT_LOG_FILE;

export type LogLevel = "INFO" | "WARN" | "ERROR";

export function log(message: string, level: LogLevel = "INFO") {
  try {
    fs.appendFileSync(
      LOG_FILE,
      `[${new Date().toISOString()}] [${level}] ${message}\n`
    );
  } catch {
    // Never let logging break orchestration.
  }
}
