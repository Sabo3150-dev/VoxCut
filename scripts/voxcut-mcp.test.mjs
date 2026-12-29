import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

test("stdio advertises only M1 tools, rejects unknown edits and handles a missing editor", () => {
  const root = mkdtempSync(join(tmpdir(), "voxcut-stdio-"));
  try {
    const calls = [
      { id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } },
      { method: "notifications/initialized" },
      { id: 2, method: "tools/list" },
      { id: 3, method: "tools/call", params: { name: "project_save" } },
      { id: 4, method: "tools/call", params: { name: "timeline_get" } },
      { id: 5, method: "ping" },
    ];
    const result = spawnSync(process.execPath, [fileURLToPath(new URL("./voxcut-mcp.mjs", import.meta.url))], {
      env: { ...process.env, LOCALAPPDATA: root, XDG_DATA_HOME: root, HOME: root },
      encoding: "utf8", timeout: 5000,
      input: calls.map((item) => JSON.stringify({ jsonrpc: "2.0", ...item })).join("\n") + "\n",
    });
    assert.equal(result.status, 0, result.stderr);
    const replies = result.stdout.trim().split("\n").map((line) => JSON.parse(line));
    assert.deepEqual(replies.map((reply) => reply.id), [1, 2, 3, 4, 5]);
    assert.equal(replies[0].result.protocolVersion, "2025-06-18");
    assert.deepEqual(replies[1].result.tools.map((tool) => tool.name), ["project_get_state", "timeline_get", "vv_add_dialogue", "vv_get_job"]);
    assert.equal(replies[2].error.code, -32602);
    assert.equal(replies[3].result.isError, true);
    assert.match(replies[3].result.content[0].text, /VOICEVOX/);
    assert.deepEqual(replies[4].result, {});
  } finally {
    rmdirSync(root);
  }
});
