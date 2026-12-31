import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { api } from "@/lib/api";
import { useAuth } from "@/hooks/useAuth";
import { useTheme } from "@/components/ThemeProvider";
import { CURRENCIES } from "@/lib/itemDates";

const TIMEZONES = [
  { value: "UTC", label: "UTC" },
  { value: "America/New_York", label: "New York (EST/EDT)" },
  { value: "America/Chicago", label: "Chicago (CST/CDT)" },
  { value: "America/Denver", label: "Denver (MST/MDT)" },
  { value: "America/Los_Angeles", label: "Los Angeles (PST/PDT)" },
  { value: "America/Anchorage", label: "Anchorage (AKST)" },
  { value: "Pacific/Honolulu", label: "Honolulu (HST)" },
  { value: "America/Toronto", label: "Toronto (EST/EDT)" },
  { value: "America/Vancouver", label: "Vancouver (PST/PDT)" },
  { value: "America/Mexico_City", label: "Mexico City (CST/CDT)" },
  { value: "America/Sao_Paulo", label: "São Paulo (BRT)" },
  { value: "America/Argentina/Buenos_Aires", label: "Buenos Aires (ART)" },
  { value: "Europe/London", label: "London (GMT/BST)" },
  { value: "Europe/Paris", label: "Paris (CET/CEST)" },
  { value: "Europe/Berlin", label: "Berlin (CET/CEST)" },
  { value: "Europe/Madrid", label: "Madrid (CET/CEST)" },
  { value: "Europe/Rome", label: "Rome (CET/CEST)" },
  { value: "Europe/Amsterdam", label: "Amsterdam (CET/CEST)" },
  { value: "Europe/Stockholm", label: "Stockholm (CET/CEST)" },
  { value: "Europe/Moscow", label: "Moscow (MSK)" },
  { value: "Europe/Istanbul", label: "Istanbul (TRT)" },
  { value: "Africa/Cairo", label: "Cairo (EET)" },
  { value: "Africa/Lagos", label: "Lagos (WAT)" },
  { value: "Asia/Dubai", label: "Dubai (GST)" },
  { value: "Asia/Karachi", label: "Karachi (PKT)" },
  { value: "Asia/Kolkata", label: "Mumbai / Kolkata (IST)" },
  { value: "Asia/Dhaka", label: "Dhaka (BST)" },
  { value: "Asia/Bangkok", label: "Bangkok (ICT)" },
  { value: "Asia/Singapore", label: "Singapore (SGT)" },
  { value: "Asia/Shanghai", label: "上海 / Shanghai (CST)" },
  { value: "Asia/Hong_Kong", label: "香港 / Hong Kong (HKT)" },
  { value: "Asia/Taipei", label: "台北 / Taipei (CST)" },
  { value: "Asia/Tokyo", label: "東京 / Tokyo (JST)" },
  { value: "Asia/Seoul", label: "서울 / Seoul (KST)" },
  { value: "Australia/Sydney", label: "Sydney (AEST/AEDT)" },
  { value: "Australia/Melbourne", label: "Melbourne (AEST/AEDT)" },
  { value: "Pacific/Auckland", label: "Auckland (NZST/NZDT)" },
];

export function PreferencesTab() {
  const { t, i18n } = useTranslation();
  const { user, refreshUser } = useAuth();
  const { theme, setTheme } = useTheme();

  const [timezone, setTimezone] = useState(user?.timezone ?? "UTC");
  const [baseCurrency, setBaseCurrency] = useState(
    user?.base_currency ?? "USD",
  );
  const [language, setLanguage] = useState(user?.language ?? "en");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState(false);

  useEffect(() => {
    if (user) {
      setTimezone(user.timezone ?? "UTC");
      setBaseCurrency(user.base_currency ?? "USD");
      setLanguage(user.language ?? "en");
    }
  }, [user]);

  const handleSave = async (e: React.SyntheticEvent<HTMLFormElement>) => {
    e.preventDefault();
    setError("");
    setSuccess(false);
    setSaving(true);
    try {
      await api.put("/me", {
        timezone,
        base_currency: baseCurrency,
        language,
        theme,
      });
      await refreshUser();
      if (i18n.language !== language) {
        i18n.changeLanguage(language);
      }
      setSuccess(true);
      setTimeout(() => setSuccess(false), 3000);
    } catch (err: any) {
      setError(err.message || t("common.error"));
    } finally {
      setSaving(false);
    }
  };

  const inputCls =
    "w-full px-3 py-2 rounded-md border border-input bg-background text-foreground text-sm focus:outline-none focus:ring-2 focus:ring-ring";

  return (
    <form onSubmit={handleSave} className="space-y-5">
      {/* Theme */}
      <div className="bg-card border rounded-lg p-5">
        <h3 className="text-sm font-semibold text-foreground mb-3">
          {t("settings.theme")}
        </h3>
        <div className="flex flex-wrap gap-2">
          {(["light", "dark", "system"] as const).map((t_) => (
            <label key={t_} className="flex items-center gap-2 cursor-pointer">
              <input
                type="radio"
                name="theme"
                value={t_}
                checked={theme === t_}
                onChange={() => setTheme(t_)}
                className="accent-primary"
              />
              <span className="text-sm text-foreground">
                {t(`settings.theme${t_.charAt(0).toUpperCase() + t_.slice(1)}`)}
              </span>
            </label>
          ))}
        </div>
      </div>

      {/* Language */}
      <div className="bg-card border rounded-lg p-5">
        <h3 className="text-sm font-semibold text-foreground mb-3">
          {t("settings.language")}
        </h3>
        <div className="flex gap-4">
          {[
            { code: "en", label: "English" },
            { code: "zh", label: "中文" },
          ].map(({ code, label }) => (
            <label
              key={code}
              className="flex items-center gap-2 cursor-pointer"
            >
              <input
                type="radio"
                name="language"
                value={code}
                checked={language === code}
                onChange={() => setLanguage(code)}
                className="accent-primary"
              />
              <span className="text-sm text-foreground">{label}</span>
            </label>
          ))}
        </div>
      </div>

      {/* Timezone */}
      <div className="bg-card border rounded-lg p-5">
        <label
          htmlFor="pref-timezone"
          className="block text-sm font-semibold text-foreground mb-3"
        >
          {t("settings.timezone")}
        </label>
        <select
          id="pref-timezone"
          value={timezone}
          onChange={(e) => setTimezone(e.target.value)}
          className={inputCls}
        >
          {TIMEZONES.map((tz) => (
            <option key={tz.value} value={tz.value}>
              {tz.label}
            </option>
          ))}
        </select>
      </div>

      {/* Base currency */}
      <div className="bg-card border rounded-lg p-5">
        <label
          htmlFor="pref-currency"
          className="block text-sm font-semibold text-foreground mb-3"
        >
          {t("settings.baseCurrency")}
        </label>
        <select
          id="pref-currency"
          value={baseCurrency}
          onChange={(e) => setBaseCurrency(e.target.value)}
          className={inputCls}
        >
          {CURRENCIES.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>
      </div>

      {error && (
        <p className="text-sm text-destructive bg-destructive/10 px-3 py-2 rounded-md">
          {error}
        </p>
      )}
      {success && (
        <p className="text-sm text-success bg-success/10 px-3 py-2 rounded-md">
          {t("common.success")}
        </p>
      )}

      <button
        type="submit"
        disabled={saving}
        className="py-2 px-4 bg-primary hover:bg-primary/90 disabled:opacity-50 text-primary-foreground text-sm font-medium rounded-md transition-colors"
      >
        {saving ? t("common.loading") : t("common.save")}
      </button>
    </form>
  );
}
