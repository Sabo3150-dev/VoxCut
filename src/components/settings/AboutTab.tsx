import React, { useState, useEffect } from "react";
import { useI18n } from "@/i18n/I18nProvider";
import { getAppVersion, getAppVersionSync } from "@/lib/app/appVersion";

// ─── Brand Icons ─────────────────────────────────────────────────────────
const GithubIcon = (props: React.SVGProps<SVGSVGElement>) => (
  <svg viewBox="0 0 24 24" fill="currentColor" stroke="none" {...props}>
    <path d="M12 2C6.477 2 2 6.484 2 12.017c0 4.425 2.865 8.18 6.839 9.504.5.092.682-.217.682-.483 0-.237-.008-.868-.013-1.703-2.782.605-3.369-1.343-3.369-1.343-.454-1.158-1.11-1.466-1.11-1.466-.908-.62.069-.608.069-.608 1.003.07 1.531 1.032 1.531 1.032.892 1.53 2.341 1.088 2.91.832.092-.647.35-1.088.636-1.338-2.22-.253-4.555-1.113-4.555-4.951 0-1.093.39-1.988 1.029-2.688-.103-.253-.446-1.272.098-2.65 0 0 .84-.27 2.75 1.026A9.564 9.564 0 0112 6.844c.85.004 1.705.115 2.504.337 1.909-1.296 2.747-1.027 2.747-1.027.546 1.379.202 2.398.1 2.651.64.7 1.028 1.595 1.028 2.688 0 3.848-2.339 4.695-4.566 4.943.359.309.678.92.678 1.855 0 1.338-.012 2.419-.012 2.747 0 .268.18.58.688.482A10.019 10.019 0 0022 12.017C22 6.484 17.522 2 12 2z" />
  </svg>
);

export const openExternalUrl = async (url: string) => {
  const isTauri =
    typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
  if (isTauri) {
    try {
      const { openUrl } = await import("@tauri-apps/plugin-opener");
      await openUrl(url);
      return;
    } catch (e) {
      console.error("Tauri openUrl failed, falling back to window.open", e);
    }
  }
  window.open(url, "_blank", "noopener,noreferrer");
};

export const AboutTab: React.FC = () => {
  const [appVersion, setAppVersion] = useState<string>(() => getAppVersionSync());
  const { t } = useI18n();
  useEffect(() => {
    let isMounted = true;
    getAppVersion()
      .then((ver) => {
        if (isMounted && ver) {
          setAppVersion(ver);
        }
      })
      .catch(() => {});
    return () => {
      isMounted = false;
    };
  }, []);

  const displayVersion = appVersion
    ? appVersion.startsWith("v")
      ? appVersion
      : `v${appVersion}`
    : "";

  return (
    <div className="flex flex-col items-center text-center py-4 gap-5 max-w-xl mx-auto">
      {/* Brand & Identity */}
      <div className="flex flex-col items-center gap-3">
        <div className="w-16 h-16 flex items-center justify-center relative">
          <div className="absolute inset-0 bg-accent-primary/20 blur-xl rounded-full" />
          <img
            src="/voxcut.svg"
            alt=""
            className="w-16 h-16 object-contain relative z-10 drop-shadow-md"
          />
        </div>
        <div>
          <div className="flex items-center justify-center gap-2">
            <h3 className="text-xl font-bold text-text-primary tracking-tight">{t("menu.clypra")}</h3>
            {displayVersion && (
              <span className="text-[11px] font-mono font-medium px-2 py-0.5 rounded-md bg-surface-elevated text-text-muted border border-border-subtle">
                {displayVersion}
              </span>
            )}
          </div>
          <p className="text-xs text-text-muted max-w-xs mt-2 leading-relaxed">
            {t("settings.about.description")}
          </p>
          <p className="text-xs text-text-muted mt-2">{t("settings.about.upstreamCredit")}</p>
        </div>
      </div>

      {/* Sticker & Open Media Attributions */}
      <div className="w-full bg-surface-elevated/50 border border-border-default/60 rounded-xl p-3.5 flex flex-col gap-1.5 text-left">
        <div className="flex items-center justify-between text-xs font-semibold text-text-primary">
          <span>{t("settings.about.credits")}</span>
          <span className="text-[10px] text-text-muted font-mono font-normal">
            CC BY 4.0 &bull; CC0
          </span>
        </div>
        <p className="text-[11px] text-text-muted leading-relaxed">
          Animated emojis by{" "}
          <span className="text-text-primary font-medium">Google Noto Emoji</span> under CC BY 4.0. Vector shapes by{" "}
          <span className="text-text-primary font-medium">Kenney</span> under CC0 1.0.
        </p>
      </div>

      {/* External Links */}
      <div className="flex items-center gap-5 mt-1">
        <button
          onClick={() => openExternalUrl("https://github.com/Sabo3150-dev/VoxCut")}
          className="text-xs font-medium text-text-muted hover:text-accent-primary transition-colors flex items-center gap-1.5 cursor-pointer"
        >
          <GithubIcon className="w-3.5 h-3.5" />
          VoxCut GitHub
        </button>
      </div>

      {/* Footer / Licenses */}
      <div className="flex items-center justify-between w-full text-[11px] text-text-muted pt-3 border-t border-border-subtle">
        <div className="flex items-center gap-2">
          <span>Tauri 2.x</span>
          <span>&bull;</span>
          <span>React 19</span>
          <span>&bull;</span>
          <span>FFmpeg (GPL)</span>
        </div>
        <button
          onClick={() =>
            openExternalUrl(
              "https://github.com/Sabo3150-dev/VoxCut/blob/master/THIRD_PARTY_LICENSES.md",
            )
          }
          className="hover:text-accent-primary underline transition-colors cursor-pointer"
        >
          {t("settings.about.thirdParty")}
        </button>
      </div>
    </div>
  );
};
