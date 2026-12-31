import { useState, useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { Check, ChevronDown, X, Radio } from "lucide-react";
import { api } from "@/lib/api";
import { cn } from "@/lib/utils";
import { CHANNELS } from "@/lib/channels";
import type { NotificationConfig } from "@/types";

export function ChannelSelector({
  selected,
  onChange,
}: {
  selected: string[];
  onChange: (channels: string[]) => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [enabledChannels, setEnabledChannels] = useState<string[]>([]);
  const [defaultChannel, setDefaultChannel] = useState("");
  const [loading, setLoading] = useState(true);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    async function fetchConfig() {
      try {
        const config = await api.get<NotificationConfig>("/me/notifications");
        setEnabledChannels(config.enabled_channels || []);
        setDefaultChannel(config.default_channel || "");
      } catch {
        setEnabledChannels([]);
        setDefaultChannel("");
      } finally {
        setLoading(false);
      }
    }
    fetchConfig();
  }, []);

  const triggerId = "channel-selector-trigger";

  // Close dropdown on click outside or Escape
  useEffect(() => {
    if (!open) return;
    function handleClick(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) {
        setOpen(false);
      }
    }
    function handleKey(e: KeyboardEvent) {
      if (e.key === "Escape") setOpen(false);
    }
    document.addEventListener("mousedown", handleClick);
    document.addEventListener("keydown", handleKey);
    return () => {
      document.removeEventListener("mousedown", handleClick);
      document.removeEventListener("keydown", handleKey);
    };
  }, [open]);

  const availableChannels = CHANNELS.filter((ch) =>
    enabledChannels.includes(ch.id),
  );
  const defaultChannelLabel = CHANNELS.find(
    (channel) => channel.id === defaultChannel,
  )?.label;
  const emptySelectionLabel = defaultChannelLabel
    ? t("channels.defaultChannelOption", { name: defaultChannelLabel })
    : t("channels.noChannelsSelected");

  const toggleChannel = (channelId: string) => {
    const newSelected = selected.includes(channelId)
      ? selected.filter((c) => c !== channelId)
      : [...selected, channelId];
    onChange(newSelected);
  };

  const clearSelection = () => {
    onChange([]);
  };

  const toggleAll = () => {
    if (selected.length === availableChannels.length) {
      onChange([]);
    } else {
      onChange(availableChannels.map((ch) => ch.id));
    }
  };

  return (
    <div className="relative" ref={ref}>
      <label htmlFor={triggerId} className="text-body-sm font-medium">
        {t("channels.selectChannels")}
      </label>
      <button
        id={triggerId}
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className={cn(
          "mt-1.5 min-h-10 w-full flex items-center justify-between px-3 py-2 rounded-lg border border-input bg-background text-body-sm text-left",
          "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring transition-[border-color,box-shadow] duration-(--duration-fast)",
          open && "ring-2 ring-ring",
        )}
      >
        <span className="truncate text-foreground">
          {selected.length === 0
            ? emptySelectionLabel
            : t("channels.selectedChannels", { count: selected.length })}
        </span>
        <ChevronDown
          aria-hidden="true"
          className={cn(
            "w-4 h-4 shrink-0 text-muted-foreground transition-transform duration-(--duration-fast)",
            open && "rotate-180",
          )}
        />
      </button>

      {open && (
        <div
          role="listbox"
          aria-multiselectable="true"
          className="absolute z-50 mt-1 w-full bg-popover border rounded-lg shadow-3 overflow-hidden animate-popover"
        >
          <div className="p-2 border-b bg-muted/30">
            <div className="flex items-center justify-between">
              <span className="text-caption text-muted-foreground">
                {availableChannels.length} {t("common.available")}
              </span>
              <div className="flex gap-1.5">
                <button
                  type="button"
                  onClick={toggleAll}
                  className="text-caption px-2 py-1 rounded-sm bg-background hover:bg-accent text-foreground transition-colors"
                >
                  {selected.length === availableChannels.length
                    ? t("common.clear")
                    : t("common.selectAll")}
                </button>
                {selected.length > 0 && (
                  <button
                    type="button"
                    onClick={clearSelection}
                    className="text-caption px-2 py-1 rounded-sm bg-background hover:bg-accent text-destructive transition-colors"
                  >
                    {t("common.clear")}
                  </button>
                )}
              </div>
            </div>
          </div>

          <div className="max-h-60 overflow-y-auto p-1 space-y-0.5">
            {loading ? (
              <div className="p-4 text-center text-body-sm text-muted-foreground">
                {t("common.loading")}
              </div>
            ) : availableChannels.length === 0 ? (
              <div className="p-4 text-center text-body-sm text-muted-foreground">
                {t("channels.noChannelsEnabled")}
              </div>
            ) : (
              <>
                <button
                  type="button"
                  role="option"
                  aria-selected={selected.length === 0}
                  className={cn(
                    "w-full text-left flex items-center gap-2 px-3 py-2 rounded-md cursor-pointer hover:bg-accent transition-colors",
                    selected.length === 0 && "bg-accent",
                  )}
                  onClick={() => onChange([])}
                >
                  <div className="w-4 h-4 shrink-0 rounded-full border flex items-center justify-center">
                    {selected.length === 0 && (
                      <Radio aria-hidden="true" className="w-3 h-3" />
                    )}
                  </div>
                  <span className="text-body-sm flex-1 truncate">
                    {emptySelectionLabel}
                  </span>
                  {selected.length === 0 && (
                    <Check
                      aria-hidden="true"
                      className="w-4 h-4 shrink-0 text-primary"
                    />
                  )}
                </button>

                {availableChannels.map((channel) => (
                  <button
                    type="button"
                    role="option"
                    aria-selected={selected.includes(channel.id)}
                    key={channel.id}
                    className={cn(
                      "w-full text-left flex items-center gap-2 px-3 py-2 rounded-md cursor-pointer hover:bg-accent transition-colors",
                      selected.includes(channel.id) && "bg-accent",
                    )}
                    onClick={() => toggleChannel(channel.id)}
                  >
                    <div className="w-4 h-4 shrink-0 rounded-full border flex items-center justify-center">
                      {selected.includes(channel.id) && (
                        <Radio aria-hidden="true" className="w-3 h-3" />
                      )}
                    </div>
                    <span className="text-body-sm flex-1 truncate">
                      {channel.label}
                    </span>
                    {selected.includes(channel.id) && (
                      <Check
                        aria-hidden="true"
                        className="w-4 h-4 shrink-0 text-primary"
                      />
                    )}
                  </button>
                ))}
              </>
            )}
          </div>
        </div>
      )}

      {selected.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {selected.map((channelId) => {
            const channel = CHANNELS.find((ch) => ch.id === channelId);
            const label = channel?.label ?? channelId;
            return (
              <span
                key={channelId}
                title={channel ? undefined : "Retired channel"}
                className="inline-flex items-center gap-1 whitespace-nowrap px-2 py-1 rounded-xs bg-primary/10 text-primary text-caption"
              >
                {label}
                <button
                  type="button"
                  aria-label={`${t("common.delete")} ${label}`}
                  onClick={() => toggleChannel(channelId)}
                  className="rounded-xs hover:text-primary/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <X aria-hidden="true" className="w-3 h-3" />
                </button>
              </span>
            );
          })}
        </div>
      )}
    </div>
  );
}
