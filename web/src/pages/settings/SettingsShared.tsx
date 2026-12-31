import { CheckCircle } from "lucide-react";
import { useTranslation } from "react-i18next";

export function StatusBadge({ ok }: { ok: boolean }) {
  const { t } = useTranslation();
  return ok ? (
    <span className="inline-flex items-center gap-1 text-xs text-success bg-success/10 px-2 py-0.5 rounded-full">
      <CheckCircle className="w-3 h-3" />
      {t("common.enabled")}
    </span>
  ) : (
    <span className="inline-flex items-center gap-1 text-xs text-muted-foreground bg-muted px-2 py-0.5 rounded-full">
      <span className="w-3 h-3 text-muted-foreground" />
      {t("common.disabled")}
    </span>
  );
}
