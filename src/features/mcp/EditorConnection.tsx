import { Channel, invoke } from "@tauri-apps/api/core";
import { useState } from "react";
import { create } from "zustand";
import { useI18n } from "@/i18n";
import { useProjectStore } from "@/store/projectStore";
import { useTimelineStore } from "@/store/timelineStore";
import { createEditorTools } from "./editorTools";

interface ToolCall { id: string; name: string; arguments: Record<string, unknown> }

const useConnection = create<{ active: boolean; busy: boolean }>(() => ({ active: false, busy: false }));

let dispose: (() => void) | undefined;
async function stop() {
  dispose?.();
  dispose = undefined;
  useConnection.setState({ active: false });
  await invoke("voxcut_mcp_stop");
}

async function start() {
  const project = useProjectStore.getState().project;
  if (!project) throw new Error("open_project_required");
  const tools = createEditorTools(project.id);
  const revision = useTimelineStore.getState().projectLoadRevision;
  const channel = new Channel<ToolCall>();
  channel.onmessage = ({ id, name, arguments: args }) => {
    let response;
    try {
      response = { data: tools.call(name, args) };
    } catch (reason) {
      const error = reason instanceof Error ? reason.message : "";
      response = { error: /^[a-z_]+$/.test(error) ? error : "editor_error" };
    }
    void invoke("voxcut_mcp_reply", { id, response }).catch(() => console.warn("MCP reply was not delivered"));
  };
  // A webview reload may have left its native listener behind.
  await invoke("voxcut_mcp_stop");
  await invoke("voxcut_mcp_start", { channel });
  const onChange = () => {
    if (useProjectStore.getState().project?.id !== project.id || useTimelineStore.getState().projectLoadRevision !== revision) {
      void stop().catch(() => console.warn("MCP shutdown failed"));
    }
  };
  const unsubscribeProject = useProjectStore.subscribe(onChange);
  const unsubscribeTimeline = useTimelineStore.subscribe(onChange);
  dispose = () => {
    tools.dispose();
    unsubscribeProject();
    unsubscribeTimeline();
  };
  useConnection.setState({ active: true });
  onChange();
}

if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    if (dispose) void stop().catch(() => console.warn("MCP shutdown failed"));
  });
}

export function EditorConnection() {
  const { t } = useI18n();
  const { active, busy } = useConnection();
  const [error, setError] = useState(false);

  async function toggle() {
    useConnection.setState({ busy: true });
    setError(false);
    try {
      if (active) await stop();
      else await start();
    } catch {
      setError(true);
    } finally {
      useConnection.setState({ busy: false });
    }
  }

  return (
    <div className="space-y-1 border-t border-border-default pt-2">
      <button type="button" aria-pressed={active} disabled={busy} onClick={() => void toggle()}
        className="w-full rounded border border-border-default p-1.5 text-xs hover:bg-surface-raised disabled:opacity-50">
        {t(active ? "mcp.disconnect" : "mcp.connect")}
      </button>
      <p className="text-text-muted">{t("mcp.scope")}</p>
      {error && <p role="alert" className="text-amber-400">{t("mcp.failed")}</p>}
    </div>
  );
}
