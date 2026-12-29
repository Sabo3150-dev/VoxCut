import { useI18n } from "@/i18n/I18nProvider";
import { useProjectStore } from "@/store/projectStore";
import { EditorConnection } from "@/features/mcp/EditorConnection";

// Local MCP settings. The connection toggle itself is EditorConnection, shared
// with the VOICEVOX panel (both read the same connection store), so turning it
// on here or there is equivalent.
export const McpTab: React.FC = () => {
  const { t } = useI18n();
  const hasProject = useProjectStore((s) => !!s.project);

  return (
    <div className="space-y-2">
      <section className="rounded-xl bg-surface-card border border-border-default/70 p-4 sm:p-5 shadow-xs">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-text-muted mb-2">
          {t("settings.tabs.mcp")}
        </h3>
        <p className="text-xs leading-5 text-text-muted mb-3">
          {t("mcp.settingsDescription")}
        </p>
        {hasProject ? (
          <EditorConnection />
        ) : (
          <p className="text-xs text-amber-400">{t("mcp.openProjectRequired")}</p>
        )}
      </section>
    </div>
  );
};
