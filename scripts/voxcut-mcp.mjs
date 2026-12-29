#!/usr/bin/env node
import { createConnection } from "node:net";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";

const { identifier, version } = JSON.parse(await readFile(new URL("../src-tauri/tauri.conf.json", import.meta.url), "utf8"));
const localData = process.platform === "win32" ? process.env.LOCALAPPDATA :
  process.platform === "darwin" ? join(homedir(), "Library", "Application Support") :
    process.env.XDG_DATA_HOME || join(homedir(), ".local", "share");
const sessionPath = join(localData, identifier, "voxcut-mcp.json");

function tool(name, description, properties = {}, required = []) {
  return { name, description, inputSchema: { type: "object", properties, required, additionalProperties: false } };
}
const id = { type: "string", minLength: 1 };
const tools = [
  tool("project_get_state", "Read the open VoxCut project, timeline, media IDs and current revision."),
  tool("timeline_get", "Read timeline tracks, clips, playhead in seconds and current revision."),
  tool("vv_add_dialogue", "Add VOICEVOX dialogue. Supply the current projectId, session and revision. Omit trackId for automatic VV placement. Poll vv_get_job.", {
    projectId: id, session: id, revision: id, trackId: id,
    text: { type: "string", minLength: 1, maxLength: 2000 },
    startTime: { type: "number", minimum: 0, maximum: 86400, description: "Seconds on the timeline" },
    styleId: { type: "integer", minimum: 0, description: "VOICEVOX style ID. Defaults to the track preset or first available voice." },
  }, ["projectId", "session", "revision", "text", "startTime"]),
  tool("vv_update_dialogue", "Re-synthesize an existing VOICEVOX clip with new text and/or voice. Supply projectId, session, revision and the clipId. Poll vv_get_job.", {
    projectId: id, session: id, revision: id, clipId: id,
    text: { type: "string", minLength: 1, maxLength: 2000, description: "New dialogue text. Omit to keep the current text." },
    styleId: { type: "integer", minimum: 0, description: "New VOICEVOX style ID (speaker/style). Omit to keep the current voice." },
  }, ["projectId", "session", "revision", "clipId"]),
  tool("vv_get_job", "Check the status of a speech job in this project session.", { jobId: id }, ["jobId"]),
  tool("timeline_move_clip", "Move a clip to a new start time (and optionally another track). Supply projectId, session, revision and clipId.", {
    projectId: id, session: id, revision: id, clipId: id,
    startTime: { type: "number", minimum: 0, maximum: 86400, description: "New start time in seconds" },
    trackId: { ...id, description: "Target track. Omit to keep the current track." },
  }, ["projectId", "session", "revision", "clipId", "startTime"]),
  tool("timeline_trim_clip", "Trim a clip's left or right edge. Supply projectId, session, revision and clipId.", {
    projectId: id, session: id, revision: id, clipId: id,
    side: { type: "string", enum: ["left", "right"], description: "Which edge to trim" },
    deltaTime: { type: "number", description: "Seconds to move the edge; positive grows the right edge / moves the left edge right" },
  }, ["projectId", "session", "revision", "clipId", "side", "deltaTime"]),
  tool("timeline_split_clip", "Split a clip at a time. Supply projectId, session, revision and clipId.", {
    projectId: id, session: id, revision: id, clipId: id,
    time: { type: "number", minimum: 0, maximum: 86400, description: "Absolute timeline time in seconds to split at" },
  }, ["projectId", "session", "revision", "clipId", "time"]),
];

async function callEditor(name, args) {
  const { token, port } = JSON.parse(await readFile(sessionPath, "utf8"));
  if (!/^[0-9a-f]{32}$/.test(token) || !Number.isInteger(port) || port < 1 || port > 65535) throw new Error("invalid_session");
  const line = JSON.stringify({ token, name, arguments: args }) + "\n";
  if (Buffer.byteLength(line) > 16384) return { error: "request_too_large" };
  const socket = createConnection({ host: "127.0.0.1", port });
  socket.setTimeout(14000, () => socket.destroy(new Error("timeout")));
  try {
    socket.write(line);
    const chunks = [];
    let size = 0;
    for await (const chunk of socket) {
      size += chunk.length;
      if (size > 8 * 1024 * 1024) throw new Error("response_too_large");
      chunks.push(chunk);
    }
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } finally {
    socket.destroy();
  }
}

function send(id, result, error) {
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result, error }) + "\n");
}
function fail(id, message) {
  send(id, { isError: true, content: [{ type: "text", text: message }] });
}

for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
  let message;
  try {
    if (Buffer.byteLength(line) > 65536) throw new Error("invalid_input");
    message = JSON.parse(line);
  } catch {
    send(null, undefined, { code: -32700, message: "Parse error" });
    continue;
  }
  if (!message || message.jsonrpc !== "2.0" || typeof message.method !== "string") {
    send(null, undefined, { code: -32600, message: "Invalid request" });
    continue;
  }
  const { id, method, params } = message;
  if (id === undefined) continue;
  if (method === "initialize") {
    const supported = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
    const protocolVersion = supported.includes(params?.protocolVersion) ? params.protocolVersion : supported[0];
    send(id, { protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "voxcut", version } });
  } else if (method === "ping") {
    send(id, {});
  } else if (method === "tools/list") {
    send(id, { tools });
  } else if (method === "tools/call") {
    const args = params?.arguments ?? {};
    if (!tools.some((item) => item.name === params?.name) || typeof args !== "object" || Array.isArray(args)) {
      send(id, undefined, { code: -32602, message: "Invalid tool or arguments" });
      continue;
    }
    try {
      const { error, data } = await callEditor(params.name, args);
      if (error) fail(id, error);
      else send(id, { content: [{ type: "text", text: JSON.stringify(data) }], structuredContent: data });
    } catch {
      fail(id, "Open a project in VoxCut and enable local MCP in the VOICEVOX panel. Refresh the timeline before retrying.");
    }
  } else {
    send(id, undefined, { code: -32601, message: "Method not found" });
  }
}
