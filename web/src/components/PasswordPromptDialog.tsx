import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Portal } from "@/components/Portal";
import { useFocusTrap } from "@/hooks/useFocusTrap";

interface PasswordPromptDialogProps {
  open: boolean;
  title: string;
  onSubmit: (password: string) => void | Promise<void>;
  onCancel: () => void;
}

export function PasswordPromptDialog({
  open,
  title,
  onSubmit,
  onCancel,
}: PasswordPromptDialogProps) {
  const { t } = useTranslation();
  const [password, setPassword] = useState("");

  const close = () => {
    setPassword("");
    onCancel();
  };

  useEffect(() => {
    if (!open) setPassword("");
  }, [open]);

  const trapRef = useFocusTrap<HTMLFormElement>(open, close);

  if (!open) return null;

  return (
    <Portal>
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="fixed inset-0 z-50 flex items-center justify-center"
      >
        <button
          type="button"
          aria-label={t("common.cancel")}
          tabIndex={-1}
          className="absolute inset-0 bg-black/40 animate-dialog-backdrop"
          onClick={close}
        />
        <form
          ref={trapRef}
          className="relative bg-card border rounded-xl p-6 w-full max-w-sm mx-4 space-y-4 shadow-4 animate-dialog-panel"
          onSubmit={async (e) => {
            e.preventDefault();
            const value = password;
            setPassword("");
            await onSubmit(value);
          }}
        >
          <div className="space-y-1">
            <h3 className="text-title">{title}</h3>
            <p className="text-sm text-muted-foreground">
              {t("settings.confirmPasswordHint")}
            </p>
          </div>
          <label className="sr-only" htmlFor="password-prompt-input">
            {t("settings.confirmPasswordHint")}
          </label>
          <input
            id="password-prompt-input"
            type="password"
            autoComplete="current-password"
            autoFocus
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className="w-full min-h-10 px-3 py-2 rounded-md border border-input bg-background text-foreground text-sm focus:outline-none focus:ring-2 focus:ring-ring"
          />
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={close}
              className="min-h-10 px-4 py-2 rounded-lg text-sm font-medium border hover:bg-accent active:scale-[0.98] transition-[colors,transform] duration-(--duration-fast) ease-(--ease-standard) focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
            >
              {t("common.cancel")}
            </button>
            <button
              type="submit"
              disabled={!password}
              className="min-h-10 px-4 py-2 rounded-lg text-sm font-medium bg-destructive text-destructive-foreground hover:bg-destructive/90 active:scale-[0.98] disabled:opacity-50 transition-[colors,transform] duration-(--duration-fast) ease-(--ease-standard) focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
            >
              {t("common.confirm")}
            </button>
          </div>
        </form>
      </div>
    </Portal>
  );
}
