import { useState } from "react";
import { useTranslation } from "react-i18next";
import { AlertTriangle, Key, QrCode, Shield } from "lucide-react";
import QRCode from "qrcode";
import { api } from "@/lib/api";
import { useAuth } from "@/hooks/useAuth";
import { useEmailConfigured } from "@/hooks/useEmailConfigured";
import { PasswordPromptDialog } from "@/components/PasswordPromptDialog";
import {
  prepareRegistrationOptions,
  serializeRegistrationCredential,
} from "@/lib/utils";
import { StatusBadge } from "./SettingsShared";

export function SecurityTab() {
  const { t } = useTranslation();
  const { user, refreshUser } = useAuth();

  const twofa = user?.twofa;

  const { configured: emailConfigured, loading: emailInfoLoading } =
    useEmailConfigured();

  const [pendingDisable, setPendingDisable] = useState<
    "totp" | "passkey" | "email_otp" | null
  >(null);

  // TOTP setup state
  const [totpSetupData, setTotpSetupData] = useState<{
    qrCode: string;
    secret: string;
  } | null>(null);
  const [totpCode, setTotpCode] = useState("");
  const [totpError, setTotpError] = useState("");
  const [totpLoading, setTotpLoading] = useState(false);

  // Passkey
  const [passkeyLoading, setPasskeyLoading] = useState(false);
  const [passkeyError, setPasskeyError] = useState("");

  // Email OTP
  const [emailOtpLoading, setEmailOtpLoading] = useState(false);
  const [emailOtpError, setEmailOtpError] = useState("");
  const [emailOtpVerifying, setEmailOtpVerifying] = useState(false);
  const [emailOtpCode, setEmailOtpCode] = useState("");
  const [emailOtpSending, setEmailOtpSending] = useState(false);

  const startTotpSetup = async () => {
    setTotpError("");
    setTotpLoading(true);
    try {
      const res = await api.post<any>("/auth/2fa/totp/setup");
      const qrCode = await QRCode.toDataURL(res.uri);
      setTotpSetupData({ qrCode, secret: res.secret });
      setTotpCode("");
    } catch (err: any) {
      setTotpError(err.message || t("common.error"));
    } finally {
      setTotpLoading(false);
    }
  };

  const confirmTotpSetup = async (e: React.SyntheticEvent<HTMLFormElement>) => {
    e.preventDefault();
    setTotpError("");
    setTotpLoading(true);
    try {
      await api.post("/auth/2fa/totp/enable", { code: totpCode });
      setTotpSetupData(null);
      setTotpCode("");
      await refreshUser();
    } catch (err: any) {
      setTotpError(err.message || t("common.error"));
    } finally {
      setTotpLoading(false);
    }
  };

  const disableTotp = async (password: string) => {
    setTotpLoading(true);
    try {
      await api.post("/auth/2fa/totp/disable", { password });
      await refreshUser();
    } catch (err: any) {
      setTotpError(err.message || t("common.error"));
    } finally {
      setTotpLoading(false);
    }
  };

  const registerPasskey = async () => {
    setPasskeyError("");
    setPasskeyLoading(true);
    try {
      const opts = await api.post<any>("/auth/2fa/passkey/register/options");
      const credential = await navigator.credentials.create({
        publicKey: prepareRegistrationOptions(opts),
      });
      if (!credential) throw new Error("No credential returned");
      const serialized = serializeRegistrationCredential(
        credential as PublicKeyCredential,
      );
      await api.post("/auth/2fa/passkey/register/verify", serialized);
      await refreshUser();
    } catch (err: any) {
      setPasskeyError(err.message || t("common.error"));
    } finally {
      setPasskeyLoading(false);
    }
  };

  const disablePasskey = async (password: string) => {
    setPasskeyLoading(true);
    try {
      await api.post("/auth/2fa/passkey/disable", { password });
      await refreshUser();
    } catch (err: any) {
      setPasskeyError(err.message || t("common.error"));
    } finally {
      setPasskeyLoading(false);
    }
  };

  const sendEmailOtpVerify = async () => {
    setEmailOtpError("");
    setEmailOtpSending(true);
    try {
      await api.post("/auth/2fa/email-otp/send-verify");
      setEmailOtpVerifying(true);
      setEmailOtpCode("");
    } catch (err: any) {
      setEmailOtpError(err.message || t("common.error"));
    } finally {
      setEmailOtpSending(false);
    }
  };

  const confirmEmailOtpEnable = async (
    e: React.SyntheticEvent<HTMLFormElement>,
  ) => {
    e.preventDefault();
    setEmailOtpError("");
    setEmailOtpLoading(true);
    try {
      await api.post("/auth/2fa/email-otp/enable", { code: emailOtpCode });
      setEmailOtpVerifying(false);
      setEmailOtpCode("");
      await refreshUser();
    } catch (err: any) {
      setEmailOtpError(err.message || t("common.error"));
    } finally {
      setEmailOtpLoading(false);
    }
  };

  const disableEmailOtp = async (password: string) => {
    setEmailOtpError("");
    setEmailOtpLoading(true);
    try {
      await api.post("/auth/2fa/email-otp/disable", { password });
      await refreshUser();
    } catch (err: any) {
      setEmailOtpError(err.message || t("common.error"));
    } finally {
      setEmailOtpLoading(false);
    }
  };

  const submitDisable = async (password: string) => {
    const which = pendingDisable;
    setPendingDisable(null);
    if (which === "totp") await disableTotp(password);
    else if (which === "passkey") await disablePasskey(password);
    else if (which === "email_otp") await disableEmailOtp(password);
  };

  return (
    <div className="space-y-4">
      <PasswordPromptDialog
        open={pendingDisable !== null}
        title={t("settings.confirmPasswordTitle")}
        onSubmit={submitDisable}
        onCancel={() => setPendingDisable(null)}
      />
      {/* TOTP */}
      <div className="bg-card border rounded-lg p-5">
        <div className="flex items-center justify-between mb-1">
          <div className="flex items-center gap-2">
            <Key className="w-4 h-4 text-muted-foreground" />
            <h3 className="text-sm font-semibold text-foreground">
              {t("auth.totp")}
            </h3>
          </div>
          <StatusBadge ok={!!twofa?.totp_enabled} />
        </div>
        <p className="text-xs text-muted-foreground mb-4">
          {t("settings.totpDescription")}
        </p>

        {totpError && (
          <p className="text-sm text-destructive bg-destructive/10 px-3 py-2 rounded-md mb-3">
            {totpError}
          </p>
        )}

        {!twofa?.totp_enabled && !totpSetupData && (
          <button
            type="button"
            onClick={startTotpSetup}
            disabled={totpLoading}
            className="py-1.5 px-3 bg-primary hover:bg-primary/90 disabled:opacity-50 text-primary-foreground text-xs font-medium rounded-md transition-colors"
          >
            {totpLoading ? t("common.loading") : t("auth.setup2fa")}
          </button>
        )}

        {totpSetupData && (
          <div className="space-y-4">
            <div className="flex justify-center">
              <img
                src={totpSetupData.qrCode}
                alt="TOTP QR code"
                className="w-40 h-40 rounded-md border"
              />
            </div>
            <p className="text-xs text-center text-muted-foreground break-all bg-muted px-3 py-2 rounded-md font-mono">
              {totpSetupData.secret}
            </p>
            <form onSubmit={confirmTotpSetup} className="flex gap-2">
              <input
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                value={totpCode}
                onChange={(e) => setTotpCode(e.target.value.replace(/\D/g, ""))}
                placeholder="000000"
                className="flex-1 px-3 py-2 rounded-md border border-input bg-background text-foreground text-sm text-center tracking-widest font-mono focus:outline-none focus:ring-2 focus:ring-ring"
              />
              <button
                type="submit"
                disabled={totpLoading || totpCode.length < 6}
                className="py-2 px-3 bg-primary hover:bg-primary/90 disabled:opacity-50 text-primary-foreground text-sm font-medium rounded-md transition-colors"
              >
                {t("common.confirm")}
              </button>
            </form>
          </div>
        )}

        {twofa?.totp_enabled && (
          <button
            type="button"
            onClick={() => setPendingDisable("totp")}
            disabled={totpLoading}
            className="py-1.5 px-3 bg-destructive/10 hover:bg-destructive/20 disabled:opacity-50 text-destructive text-xs font-medium rounded-md transition-colors"
          >
            {totpLoading ? t("common.loading") : t("common.disable")}
          </button>
        )}
      </div>

      {/* Email OTP */}
      <div className="bg-card border rounded-lg p-5">
        <div className="flex items-center justify-between mb-1">
          <div className="flex items-center gap-2">
            <Shield className="w-4 h-4 text-muted-foreground" />
            <h3 className="text-sm font-semibold text-foreground">
              {t("auth.emailOtp")}
            </h3>
          </div>
          <StatusBadge ok={!!twofa?.email_otp_enabled} />
        </div>
        <p className="text-xs text-muted-foreground mb-4">
          {t("settings.emailOtpDescription")}
        </p>

        {emailOtpError && (
          <p className="text-sm text-destructive bg-destructive/10 px-3 py-2 rounded-md mb-3">
            {emailOtpError}
          </p>
        )}

        {/* §3.9: an enabled email OTP record survives a site without email
            delivery (disable must stay possible), so warn instead of hiding. */}
        {!emailInfoLoading && !emailConfigured && twofa?.email_otp_enabled && (
          <div className="flex items-start gap-2 mb-3">
            <AlertTriangle className="w-4 h-4 text-warning shrink-0 mt-0.5" />
            <p className="text-xs text-muted-foreground">
              {t("settings.emailOtpUnavailableWarning")}
            </p>
          </div>
        )}

        {!twofa?.email_otp_enabled &&
          !emailOtpVerifying &&
          !emailInfoLoading &&
          (emailConfigured ? (
            <button
              type="button"
              onClick={sendEmailOtpVerify}
              disabled={emailOtpSending}
              className="py-1.5 px-3 bg-primary hover:bg-primary/90 disabled:opacity-50 text-primary-foreground text-xs font-medium rounded-md transition-colors"
            >
              {emailOtpSending ? t("common.loading") : t("common.enable")}
            </button>
          ) : (
            /* §3.9: no email delivery → no enable affordance, muted note only. */
            <p className="text-xs text-muted-foreground">
              {t("settings.emailOtpUnavailable")}
            </p>
          ))}

        {!twofa?.email_otp_enabled && emailOtpVerifying && (
          <div className="space-y-3">
            <p className="text-xs text-muted-foreground">
              {t("settings.emailOtpVerifyPrompt")}
            </p>
            <form onSubmit={confirmEmailOtpEnable} className="flex gap-2">
              <input
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                value={emailOtpCode}
                onChange={(e) =>
                  setEmailOtpCode(e.target.value.replace(/\D/g, ""))
                }
                placeholder="000000"
                className="flex-1 px-3 py-2 rounded-md border border-input bg-background text-foreground text-sm text-center tracking-widest font-mono focus:outline-none focus:ring-2 focus:ring-ring"
              />
              <button
                type="submit"
                disabled={emailOtpLoading || emailOtpCode.length < 6}
                className="py-2 px-3 bg-primary hover:bg-primary/90 disabled:opacity-50 text-primary-foreground text-sm font-medium rounded-md transition-colors"
              >
                {emailOtpLoading ? t("common.loading") : t("common.confirm")}
              </button>
              <button
                type="button"
                onClick={() => {
                  setEmailOtpVerifying(false);
                  setEmailOtpCode("");
                  setEmailOtpError("");
                }}
                className="py-2 px-3 bg-muted hover:bg-muted/80 text-foreground text-sm font-medium rounded-md transition-colors"
              >
                {t("common.cancel")}
              </button>
            </form>
          </div>
        )}

        {twofa?.email_otp_enabled && (
          <button
            type="button"
            onClick={() => setPendingDisable("email_otp")}
            disabled={emailOtpLoading}
            className="py-1.5 px-3 bg-destructive/10 hover:bg-destructive/20 disabled:opacity-50 text-destructive text-xs font-medium rounded-md transition-colors"
          >
            {emailOtpLoading ? t("common.loading") : t("common.disable")}
          </button>
        )}
      </div>

      {/* Passkey */}
      <div className="bg-card border rounded-lg p-5">
        <div className="flex items-center justify-between mb-1">
          <div className="flex items-center gap-2">
            <QrCode className="w-4 h-4 text-muted-foreground" />
            <h3 className="text-sm font-semibold text-foreground">
              {t("auth.passkey")}
            </h3>
          </div>
          <StatusBadge ok={!!twofa?.passkey_enabled} />
        </div>
        <p className="text-xs text-muted-foreground mb-4">
          {t("settings.passkeyDescription")}
        </p>

        {passkeyError && (
          <p className="text-sm text-destructive bg-destructive/10 px-3 py-2 rounded-md mb-3">
            {passkeyError}
          </p>
        )}

        {!twofa?.passkey_enabled ? (
          <button
            type="button"
            onClick={registerPasskey}
            disabled={passkeyLoading}
            className="py-1.5 px-3 bg-primary hover:bg-primary/90 disabled:opacity-50 text-primary-foreground text-xs font-medium rounded-md transition-colors"
          >
            {passkeyLoading ? t("common.loading") : t("common.registerPasskey")}
          </button>
        ) : (
          <button
            type="button"
            onClick={() => setPendingDisable("passkey")}
            disabled={passkeyLoading}
            className="py-1.5 px-3 bg-destructive/10 hover:bg-destructive/20 disabled:opacity-50 text-destructive text-xs font-medium rounded-md transition-colors"
          >
            {passkeyLoading ? t("common.loading") : t("common.disable")}
          </button>
        )}
      </div>
    </div>
  );
}
