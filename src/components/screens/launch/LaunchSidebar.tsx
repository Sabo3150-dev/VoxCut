import React from "react";
import {
  Plus,
  FolderOpen,
  FileCode,
  LayoutTemplate,
  Video,
  Camera,
  Smartphone,
} from "lucide-react";
import { useI18n } from "@/i18n/I18nProvider";

interface LaunchSidebarProps {
  isMacNativeWindow: boolean;
  isDesktop: boolean;
  onStartBlank: () => void;
  onImportMedia: () => void;
  onOpenProjectFile: () => void;
  onOpenTemplates: () => void;
  onOpenDualRecord: () => void;
  onOpenCameraBooth: () => void;
  onOpenPhoneTransfer: () => void;
}

export const LaunchSidebar: React.FC<LaunchSidebarProps> = ({
  isMacNativeWindow,
  isDesktop,
  onStartBlank,
  onImportMedia,
  onOpenProjectFile,
  onOpenTemplates,
  onOpenDualRecord,
  onOpenCameraBooth,
  onOpenPhoneTransfer,
}) => {
  const { t } = useI18n();
  return (
    <aside className="bg-surface-panel border-b lg:border-b-0 lg:border-r border-border-default py-1 px-1.5 flex flex-col justify-between gap-5 relative shrink-0 select-none">
      <div className="flex flex-col gap-2">
        {/* Top OS Drag Region + Brand Header */}
        <div
          className={`flex items-center gap-0.5 px-1 pt-1 min-h-7 ${
            isMacNativeWindow ? "lg:pt-6" : ""
          }`}
          data-tauri-drag-region
          style={{ WebkitAppRegion: "drag" } as React.CSSProperties}
        >
          <div className="flex items-center justify-center shrink-0 overflow-hidden">
            <img
              src="/voxcut.svg"
              alt=""
              className="w-15 h-15 object-contain"
              draggable={false}
            />
          </div>
          <span className="text-3xl font-bold text-text-primary tracking-tight">
            {t("menu.clypra")}
          </span>
        </div>

        {/* Primary Action */}
        <button
          type="button"
          onClick={onStartBlank}
          className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 rounded-md bg-accent text-white hover:bg-accent/90 text-[13px] font-semibold transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent shadow-xs"
        >
          <Plus className="w-4 h-4" aria-hidden="true" />
          <span>{t("project.newProject")}</span>
        </button>

        {/* Start Actions */}
        <nav aria-label={t("launch.nav.start")} className="flex flex-col gap-1">
          <span className="text-[11px] font-medium text-text-muted px-2 pb-1">
            {t("launch.nav.start")}
          </span>
          <button
            type="button"
            onClick={onImportMedia}
            className="flex items-center gap-2.5 px-2.5 py-2 rounded-md text-[13px] text-text-secondary hover:bg-surface-elevated hover:text-text-primary transition-colors text-left cursor-pointer"
          >
            <FolderOpen
              className="w-4 h-4 shrink-0 text-text-muted"
              aria-hidden="true"
            />
            <span className="truncate">{t("launch.importMedia")}</span>
          </button>
          <button
            type="button"
            onClick={onOpenProjectFile}
            className="flex items-center gap-2.5 px-2.5 py-2 rounded-md text-[13px] text-text-secondary hover:bg-surface-elevated hover:text-text-primary transition-colors text-left cursor-pointer"
          >
            <FileCode
              className="w-4 h-4 shrink-0 text-text-muted"
              aria-hidden="true"
            />
            <span className="truncate">{t("launch.openProjectFile")}</span>
          </button>
          <button
            type="button"
            onClick={onOpenTemplates}
            className="flex items-center gap-2.5 px-2.5 py-2 rounded-md text-[13px] text-text-secondary hover:bg-surface-elevated hover:text-text-primary transition-colors text-left cursor-pointer"
          >
            <LayoutTemplate
              className="w-4 h-4 shrink-0 text-text-muted"
              aria-hidden="true"
            />
            <span className="truncate">{t("launch.templates")}</span>
          </button>
        </nav>

        {/* Capture Tools (Desktop only) */}
        {isDesktop && (
          <nav
            aria-label={t("launch.nav.capture")}
            className="flex flex-col gap-1"
          >
            <span className="text-[11px] font-medium text-text-muted px-2 pb-1">
              {t("launch.nav.capture")}
            </span>
            <button
              type="button"
              onClick={onOpenDualRecord}
              className="flex items-center gap-2.5 px-2.5 py-2 rounded-md text-[13px] text-text-secondary hover:bg-surface-elevated hover:text-text-primary transition-colors text-left cursor-pointer"
            >
              <Video
                className="w-4 h-4 shrink-0 text-text-muted"
                aria-hidden="true"
              />
              <span className="truncate">{t("launch.recordScreenCamera")}</span>
            </button>
            <button
              type="button"
              onClick={onOpenCameraBooth}
              className="flex items-center gap-2.5 px-2.5 py-2 rounded-md text-[13px] text-text-secondary hover:bg-surface-elevated hover:text-text-primary transition-colors text-left cursor-pointer"
            >
              <Camera
                className="w-4 h-4 shrink-0 text-text-muted"
                aria-hidden="true"
              />
              <span className="truncate">{t("launch.cameraBooth")}</span>
            </button>
            <button
              type="button"
              onClick={onOpenPhoneTransfer}
              className="flex items-center gap-2.5 px-2.5 py-2 rounded-md text-[13px] text-text-secondary hover:bg-surface-elevated hover:text-text-primary transition-colors text-left cursor-pointer"
            >
              <Smartphone
                className="w-4 h-4 shrink-0 text-text-muted"
                aria-hidden="true"
              />
              <span className="truncate">{t("launch.phoneTransfer")}</span>
            </button>
          </nav>
        )}
      </div>

    </aside>
  );
};
