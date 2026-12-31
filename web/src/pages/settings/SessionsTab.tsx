import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Monitor } from "lucide-react";
import { api } from "@/lib/api";

interface SessionInfo {
  jti: string;
  iat: number;
  exp: number;
  ip?: string;
  ua?: string;
  current: boolean;
}

export function SessionsTab() {
  const { t } = useTranslation();
  const [sessions, setSessions] = useState<SessionInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [revoking, setRevoking] = useState<string | null>(null);
  const [revokeMsg, setRevokeMsg] = useState("");

  const fetchSessions = useCallback(async () => {
    try {
      const data = await api.get<SessionInfo[]>("/me/sessions");
      setSessions(data);
    } catch (err: any) {
      setError(err.message || t("common.error"));
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    fetchSessions();
  }, [fetchSessions]);

  const handleRevoke = async (jti: string) => {
    setRevoking(jti);
    setError("");
    setRevokeMsg("");
    try {
      await api.delete(`/me/sessions/${jti}`);
      setRevokeMsg(t("settings.revokeSuccess"));
      setTimeout(() => setRevokeMsg(""), 3000);
      await fetchSessions();
    } catch (err: any) {
      setError(err.message || t("common.error"));
    } finally {
      setRevoking(null);
    }
  };

  const formatTime = (timestamp: number) => {
    return new Date(timestamp * 1000).toLocaleString();
  };

  if (loading) {
    return (
      <div className="space-y-4">
        <div className="flex items-center gap-4 rounded-lg border bg-card px-4 py-3">
          <div className="flex-1 space-y-2">
            <div className="h-4 w-1/3 animate-pulse rounded bg-muted" />
            <div className="h-3 w-1/4 animate-pulse rounded bg-muted" />
          </div>
          <div className="h-8 w-16 animate-pulse rounded-md bg-muted" />
        </div>
        <div className="flex items-center gap-4 rounded-lg border bg-card px-4 py-3">
          <div className="flex-1 space-y-2">
            <div className="h-4 w-1/3 animate-pulse rounded bg-muted" />
            <div className="h-3 w-1/4 animate-pulse rounded bg-muted" />
          </div>
          <div className="h-8 w-16 animate-pulse rounded-md bg-muted" />
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <p className="text-xs text-muted-foreground">
        {t("settings.sessionsDescription")}
      </p>

      {error && (
        <p className="text-sm text-destructive bg-destructive/10 px-3 py-2 rounded-md">
          {error}
        </p>
      )}
      {revokeMsg && (
        <p className="text-sm text-success bg-success/10 px-3 py-2 rounded-md">
          {revokeMsg}
        </p>
      )}

      {sessions.length === 0 ? (
        <div className="bg-card border rounded-lg p-5 text-center text-sm text-muted-foreground">
          {t("settings.noSessions")}
        </div>
      ) : (
        <div className="space-y-3">
          {sessions.map((s) => (
            <div
              key={s.jti}
              className="bg-card border rounded-lg p-4 flex items-center justify-between gap-4"
            >
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2 mb-1">
                  <Monitor className="w-4 h-4 text-muted-foreground shrink-0" />
                  {s.current && (
                    <span className="inline-flex items-center text-xs text-success bg-success/10 px-2 py-0.5 rounded-full font-medium">
                      {t("settings.currentSession")}
                    </span>
                  )}
                </div>
                <div className="text-xs text-muted-foreground space-y-0.5">
                  <p>
                    {t("settings.loggedInAt")}: {formatTime(s.iat)}
                  </p>
                  <p>
                    {t("settings.expiresAt")}: {formatTime(s.exp)}
                  </p>
                  {s.ip && (
                    <p>
                      {t("settings.sessionIp")}: {s.ip}
                    </p>
                  )}
                  {s.ua && (
                    <p className="truncate" title={s.ua}>
                      {t("settings.sessionUa")}: {s.ua}
                    </p>
                  )}
                </div>
              </div>
              {!s.current && (
                <button
                  type="button"
                  onClick={() => handleRevoke(s.jti)}
                  disabled={revoking === s.jti}
                  className="shrink-0 py-1.5 px-3 bg-destructive/10 hover:bg-destructive/20 disabled:opacity-50 text-destructive text-xs font-medium rounded-md transition-colors"
                >
                  {revoking === s.jti
                    ? t("common.loading")
                    : t("settings.revoke")}
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
