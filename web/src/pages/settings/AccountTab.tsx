import { useState } from "react";
import { useTranslation } from "react-i18next";
import { CheckCircle, User } from "lucide-react";
import { api } from "@/lib/api";
import { useAuth } from "@/hooks/useAuth";

export function AccountTab() {
  const { t } = useTranslation();
  const { user } = useAuth();

  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [pwError, setPwError] = useState("");
  const [pwSuccess, setPwSuccess] = useState(false);
  const [pwLoading, setPwLoading] = useState(false);

  const handleChangePassword = async (
    e: React.SyntheticEvent<HTMLFormElement>,
  ) => {
    e.preventDefault();
    setPwError("");
    setPwSuccess(false);
    setPwLoading(true);
    try {
      await api.put("/me/password", { currentPassword, newPassword });
      setPwSuccess(true);
      setCurrentPassword("");
      setNewPassword("");
    } catch (err: any) {
      setPwError(err.message || t("common.error"));
    } finally {
      setPwLoading(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Profile info */}
      <div className="bg-card border rounded-lg p-5">
        <h3 className="text-sm font-semibold text-foreground mb-3">
          {t("settings.account")}
        </h3>
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-full bg-primary/20 flex items-center justify-center">
            <User className="w-5 h-5 text-primary" />
          </div>
          <div>
            <p className="text-sm font-medium text-foreground">{user?.email}</p>
            <p className="text-xs text-muted-foreground capitalize">
              {user?.role}
            </p>
          </div>
          {user?.email_verified && (
            <CheckCircle className="w-4 h-4 text-success ml-auto" />
          )}
        </div>
      </div>

      {/* Change password */}
      <div className="bg-card border rounded-lg p-5">
        <h3 className="text-sm font-semibold text-foreground mb-4">
          {t("settings.changePassword")}
        </h3>
        <form onSubmit={handleChangePassword} className="space-y-3">
          <div>
            <label
              htmlFor="account-current-password"
              className="block text-sm font-medium text-foreground mb-1.5"
            >
              {t("settings.currentPassword")}
            </label>
            <input
              id="account-current-password"
              type="password"
              autoComplete="current-password"
              required
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
              className="w-full px-3 py-2 rounded-md border border-input bg-background text-foreground text-sm focus:outline-none focus:ring-2 focus:ring-ring"
            />
          </div>
          <div>
            <label
              htmlFor="account-new-password"
              className="block text-sm font-medium text-foreground mb-1.5"
            >
              {t("settings.newPassword")}
            </label>
            <input
              id="account-new-password"
              type="password"
              autoComplete="new-password"
              minLength={8}
              required
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              className="w-full px-3 py-2 rounded-md border border-input bg-background text-foreground text-sm focus:outline-none focus:ring-2 focus:ring-ring"
            />
          </div>
          {pwError && (
            <p className="text-sm text-destructive bg-destructive/10 px-3 py-2 rounded-md">
              {pwError}
            </p>
          )}
          {pwSuccess && (
            <p className="text-sm text-success bg-success/10 px-3 py-2 rounded-md">
              {t("common.success")}
            </p>
          )}
          <button
            type="submit"
            disabled={pwLoading}
            className="py-2 px-4 bg-primary hover:bg-primary/90 disabled:opacity-50 text-primary-foreground text-sm font-medium rounded-md transition-colors"
          >
            {pwLoading ? t("common.loading") : t("common.save")}
          </button>
        </form>
      </div>
    </div>
  );
}
