import { AlertTriangle } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Portal } from "@/components/Portal";
import { useFocusTrap } from "@/hooks/useFocusTrap";

interface ConfirmDialogProps {
  open: boolean;
  title?: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  variant?: "danger" | "primary";
  onConfirm: () => void;
  onCancel: () => void;
}

export function ConfirmDialog({
  open,
  title,
  message,
  confirmLabel,
  cancelLabel,
  variant = "primary",
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  const { t } = useTranslation();
  const trapRef = useFocusTrap<HTMLDivElement>(open, onCancel);

  if (!open) return null;

  return (
    <Portal>
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title || message}
        className="fixed inset-0 z-50 flex items-center justify-center"
      >
        <button
          type="button"
          aria-label={t("common.cancel")}
          tabIndex={-1}
          className="absolute inset-0 bg-black/40 animate-dialog-backdrop"
          onClick={onCancel}
        />
        <div
          ref={trapRef}
          className="relative bg-card border rounded-xl p-6 w-full max-w-sm mx-4 space-y-4 shadow-4 animate-dialog-panel"
        >
          <div className="flex items-start gap-3">
            <AlertTriangle
              aria-hidden="true"
              className={cn(
                "w-5 h-5 shrink-0 mt-0.5",
                variant === "danger" ? "text-destructive" : "text-primary",
              )}
            />
            <div className="space-y-1">
              {title && <h3 className="text-title">{title}</h3>}
              <p className="text-body-sm text-muted-foreground">{message}</p>
            </div>
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              data-autofocus
              onClick={onCancel}
              className="min-h-10 px-4 py-2 rounded-md text-body-sm font-medium border hover:bg-accent active:scale-[0.98] transition-[color,background-color,transform] duration-(--duration-fast) ease-(--ease-standard) focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
            >
              {cancelLabel || t("common.cancel")}
            </button>
            <button
              type="button"
              onClick={onConfirm}
              className={cn(
                "min-h-10 px-4 py-2 rounded-md text-body-sm font-medium active:scale-[0.98] transition-[color,background-color,transform] duration-(--duration-fast) ease-(--ease-standard) focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2",
                variant === "danger"
                  ? "bg-destructive text-destructive-foreground hover:bg-destructive/90"
                  : "bg-primary text-primary-foreground hover:bg-primary/90",
              )}
            >
              {confirmLabel || t("common.confirm")}
            </button>
          </div>
        </div>
      </div>
    </Portal>
  );
}

function cn(...classes: (string | undefined | false)[]) {
  return classes.filter(Boolean).join(" ");
}
