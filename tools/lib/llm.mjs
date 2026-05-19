// Adapter for subscription-LLM access via subprocess.
// Today: shells out to `claude -p`. Tomorrow: this is where we swap providers.
// See design/decisions/0002-llm-via-subscription-cli.md.

import { spawn } from "node:child_process";

const DEFAULT_MODEL = "sonnet";

export async function summarize({ system, prompt, model = DEFAULT_MODEL } = {}) {
  if (!prompt) throw new Error("summarize: prompt is required.");
  return runClaude({ system, prompt, model });
}

function runClaude({ system, prompt, model }) {
  return new Promise((resolvePromise, rejectPromise) => {
    const args = ["-p", "--model", model];
    if (system) args.push("--system-prompt", system);

    const child = spawn("claude", args, {
      stdio: ["pipe", "pipe", "pipe"],
      env: {
        ...process.env,
        // Avoid the child reading any project CLAUDE.md / hooks / MCP servers.
        // We want a clean one-shot completion.
        CLAUDE_CODE_SIMPLE: "0",
      },
    });

    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => { stdout += chunk.toString("utf8"); });
    child.stderr.on("data", (chunk) => { stderr += chunk.toString("utf8"); });

    child.on("error", (error) => rejectPromise(new Error(`claude CLI failed to start: ${error.message}`)));
    child.on("close", (code) => {
      if (code !== 0) {
        rejectPromise(new Error(`claude -p exited with code ${code}: ${stderr.trim().slice(0, 400)}`));
        return;
      }
      resolvePromise(stdout.trim());
    });

    child.stdin.end(prompt);
  });
}
