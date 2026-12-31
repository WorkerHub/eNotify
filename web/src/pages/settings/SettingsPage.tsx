import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useSearchParams } from "react-router";
import { useTranslation } from "react-i18next";
import {
  ChevronLeft,
  ChevronRight,
  DatabaseBackup,
  KeyRound,
  Monitor,
  Shield,
  Sliders,
  User,
  Webhook,
} from "lucide-react";
import { useIsMobile } from "@/hooks/useIsMobile";
import { BackupSection } from "@/components/backup/BackupSection";
import { cn } from "@/lib/utils";
import { AccountTab } from "./AccountTab";
import { SecurityTab } from "./SecurityTab";
import { SessionsTab } from "./SessionsTab";
import { ApiKeysTab } from "./ApiKeysTab";
import { IntegrationsTab } from "./IntegrationsTab";
import { PreferencesTab } from "./PreferencesTab";

type TabId =
  | "account"
  | "security"
  | "sessions"
  | "apiKeys"
  | "integrations"
  | "backup"
  | "preferences";

const VALID_TABS: TabId[] = [
  "account",
  "security",
  "apiKeys",
  "integrations",
  "backup",
  "sessions",
  "preferences",
];

export function SettingsPage() {
  const { t } = useTranslation();
  const [searchParams, setSearchParams] = useSearchParams();
  const isMobile = useIsMobile();

  const rawTab = searchParams.get("tab") as TabId | null;
  const hasExplicitTab = rawTab && VALID_TABS.includes(rawTab);
  const showMenu = !hasExplicitTab && isMobile;
  const activeTab: TabId = hasExplicitTab ? rawTab! : "account";

  const setTab = (tab: TabId) => {
    setSearchParams({ tab });
  };

  const tabBarRef = useRef<HTMLDivElement>(null);
  const tabRefs = useRef<Partial<Record<TabId, HTMLButtonElement | null>>>({});
  const [underline, setUnderline] = useState({ left: 0, top: 0, width: 0 });
  const measureUnderline = useCallback(() => {
    const btn = tabRefs.current[activeTab];
    const bar = tabBarRef.current;
    if (!btn || !bar) return;
    const b = btn.getBoundingClientRect();
    const r = bar.getBoundingClientRect();
    const next = {
      left: b.left - r.left,
      top: b.bottom - r.top - 2,
      width: b.width,
    };
    setUnderline((prev) =>
      prev.left === next.left &&
      prev.top === next.top &&
      prev.width === next.width
        ? prev
        : next,
    );
  }, [activeTab]);

  useLayoutEffect(() => {
    measureUnderline();
    const observer = new ResizeObserver(measureUnderline);
    if (tabBarRef.current) observer.observe(tabBarRef.current);
    for (const el of Object.values(tabRefs.current)) {
      if (el) observer.observe(el);
    }
    return () => observer.disconnect();
  }, [measureUnderline]);

  const tabs: { id: TabId; label: string; icon: ReactNode }[] = [
    {
      id: "account",
      label: t("settings.account"),
      icon: <User className="w-4 h-4" />,
    },
    {
      id: "security",
      label: t("settings.security"),
      icon: <Shield className="w-4 h-4" />,
    },
    {
      id: "apiKeys",
      label: t("settings.apiKeys"),
      icon: <KeyRound className="w-4 h-4" />,
    },
    {
      id: "integrations",
      label: t("settings.integrations"),
      icon: <Webhook className="w-4 h-4" />,
    },
    {
      id: "backup",
      label: t("settings.backup"),
      icon: <DatabaseBackup className="w-4 h-4" />,
    },
    {
      id: "sessions",
      label: t("settings.sessions"),
      icon: <Monitor className="w-4 h-4" />,
    },
    {
      id: "preferences",
      label: t("settings.preferences"),
      icon: <Sliders className="w-4 h-4" />,
    },
  ];

  const menuItems = [
    { id: "account" as TabId, label: t("settings.account"), icon: User },
    { id: "security" as TabId, label: t("settings.security"), icon: Shield },
    { id: "apiKeys" as TabId, label: t("settings.apiKeys"), icon: KeyRound },
    {
      id: "integrations" as TabId,
      label: t("settings.integrations"),
      icon: Webhook,
    },
    {
      id: "backup" as TabId,
      label: t("settings.backup"),
      icon: DatabaseBackup,
    },
    { id: "sessions" as TabId, label: t("settings.sessions"), icon: Monitor },
    {
      id: "preferences" as TabId,
      label: t("settings.preferences"),
      icon: Sliders,
    },
  ];

  return (
    <div className="max-w-2xl mx-auto">
      {/* Mobile sub-menu */}
      {showMenu ? (
        <div className="md:hidden">
          <h1 className="text-heading text-foreground mb-6">
            {t("settings.title")}
          </h1>
          <div className="rounded-lg border overflow-hidden divide-y">
            {menuItems.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id)}
                className="w-full flex items-center gap-3 px-4 py-3.5 bg-card hover:bg-accent transition-colors"
              >
                <item.icon className="w-5 h-5 text-muted-foreground" />
                <span className="flex-1 text-left text-body-sm text-foreground">
                  {item.label}
                </span>
                <ChevronRight className="w-4 h-4 text-muted-foreground/50" />
              </button>
            ))}
          </div>
        </div>
      ) : (
        <div>
          {isMobile ? (
            <div className="mb-4 flex items-center gap-2">
              <button
                type="button"
                onClick={() => setSearchParams({})}
                className="inline-flex min-h-10 min-w-10 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                aria-label={t("common.back")}
              >
                <ChevronLeft className="h-5 w-5" aria-hidden="true" />
              </button>
              <h1 className="text-heading text-foreground">
                {tabs.find((tab) => tab.id === activeTab)?.label ??
                  t("settings.title")}
              </h1>
            </div>
          ) : (
            <h1 className="text-heading text-foreground mb-6">
              {t("settings.title")}
            </h1>
          )}

          {/* Tab bar - desktop only */}
          <div
            ref={tabBarRef}
            role="tablist"
            aria-label={t("settings.title")}
            className="relative hidden md:flex flex-wrap gap-1 border-b mb-6"
          >
            {tabs.map((tab) => (
              <button
                key={tab.id}
                role="tab"
                aria-selected={activeTab === tab.id}
                ref={(el) => {
                  tabRefs.current[tab.id] = el;
                }}
                type="button"
                onClick={() => setTab(tab.id)}
                className={cn(
                  "flex items-center gap-1.5 min-h-10 px-3 py-2 text-body-sm whitespace-nowrap transition-colors duration-(--duration-standard) ease-(--ease-standard) focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
                  activeTab === tab.id
                    ? "text-primary font-semibold"
                    : "text-muted-foreground font-medium hover:text-foreground",
                )}
              >
                <span aria-hidden="true">{tab.icon}</span>
                {tab.label}
              </button>
            ))}
            <span
              aria-hidden="true"
              className="absolute left-0 top-0 h-0.5 rounded-full bg-primary transition-[transform,width] duration-(--duration-standard) ease-(--ease-out)"
              style={{
                width: underline.width,
                transform: `translate(${underline.left}px, ${underline.top}px)`,
              }}
            />
          </div>

          {/* Tab content */}
          {activeTab === "account" && <AccountTab />}
          {activeTab === "security" && <SecurityTab />}
          {activeTab === "apiKeys" && <ApiKeysTab />}
          {activeTab === "integrations" && <IntegrationsTab />}
          {activeTab === "backup" && <BackupSection scope="user" />}
          {activeTab === "sessions" && <SessionsTab />}
          {activeTab === "preferences" && <PreferencesTab />}
        </div>
      )}
    </div>
  );
}
