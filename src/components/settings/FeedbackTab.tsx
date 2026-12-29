import { useI18n } from "@/i18n/I18nProvider";
import { openExternalUrl } from "./AboutTab";

export const FeedbackTab = () => {
  const { t } = useI18n();
  return (
    <section className="flex flex-col items-start gap-3 p-4">
      <h3 className="text-base font-semibold text-text-primary">{t("settings.feedback.title")}</h3>
      <p className="text-sm text-text-muted">{t("settings.feedback.githubDescription")}</p>
      <button
        type="button"
        className="rounded-md bg-accent-primary px-4 py-2 text-sm text-white cursor-pointer"
        onClick={() => void openExternalUrl("https://github.com/Sabo3150-dev/VoxCut/issues")}
      >
        {t("settings.feedback.openIssues")}
      </button>
    </section>
  );
};
