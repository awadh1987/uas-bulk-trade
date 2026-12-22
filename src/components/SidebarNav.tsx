"use client";

import React from "react";
import { useRouter } from "next/navigation";
import {
  BarChart3,
  Boxes,
  ChevronDown,
  Landmark,
  LayoutDashboard,
  LogOut,
  MessageSquare,
  Receipt,
  Settings2,
  ShieldCheck,
  ShoppingBag,
  Users,
  X,

  Pin,
  PinOff,
} from "lucide-react";
import { SvgAvatar } from "@/components/SvgAvatar";
import { DualLogoBadge } from "@/components/DualLogoBadge";
import { resolveBrandDisplayName, resolveEffectiveTagline } from "@/lib/branding";
import { isPlatformAdminSurfaceEnabled } from "@/lib/buildTarget";
import { isPlatformOwnerIdentity } from "@/lib/licensing/platformOwnerAuth";
import { extractSubdomainSlugFromHost } from "@/lib/tenant/tenantSlug";
import {
  getSidebarSectionsForSector,
  resolveCommercialSubTabFromHash,
  resolveSidebarCommercialItemForSubTab,
  type CommercialWorkspaceSubTab,
  type SidebarSectionDef,
  type SidebarSectionId,
  type SidebarSectionItemDef,
  type SidebarSectionItemId,
} from "@/lib/erpNavigation";
import { canAccessModule, getRoleMeta, isReadOnly } from "@/lib/permissions";
import type { ErpGroupId, LanguageCode, TabId, UasEnterpriseProfile, UasUser } from "@/types/uas";

interface SidebarNavProps {
  orgName: string;
  logoText: string;
  enterpriseProfile?: UasEnterpriseProfile | null;
  lang: LanguageCode;
  activeTab: TabId;
  activeTradingSector: "HARVEST" | "COMMERCIAL";
  activeCommercialSubTab?: CommercialWorkspaceSubTab;
  customersSection?: string;
  salesViewMode?: "sales" | "customers";
  collapsed: boolean;
  pinned?: boolean;
  onTogglePin?: () => void;
  mobileOpen: boolean;
  mobileSimulatorActive: boolean;
  currentUser: UasUser;
  onToggleCollapse: () => void;
  onCloseMobile: () => void;
  onSelectGroup: (groupId: ErpGroupId, defaultTab: TabId) => void;
  onSelectSubTab: (tab: TabId) => void;
  onSelectClientPortal: () => void;
  onSelectClientLedgers: () => void;
  onSelectSalesInvoices: () => void;
  onSelectSector: (sector: "HARVEST" | "COMMERCIAL") => void;
  onSelectCommercialSubTab?: (subTab: CommercialWorkspaceSubTab) => void;
  onOpenLogin: () => void;
  onLogout?: () => void;
  onOpenTeamChat?: () => void;
  unreadChatCount?: number;
  teamChatOpen?: boolean;
}

const SECTION_ICONS: Record<SidebarSectionId, React.ComponentType<{ className?: string }>> = {
  overview_sectors: LayoutDashboard,
  sales_portal: Users,
  procurement_vendors: Receipt,
  inventory_operations: Boxes,
  finance_accounting: Landmark,
  reports_audit: BarChart3,
  system_admin: Settings2,
};

export function SidebarNav({
  logoText,
  enterpriseProfile,
  lang,
  activeTab,
  activeTradingSector,
  activeCommercialSubTab,
  customersSection,
  salesViewMode,
  collapsed,
  pinned: pinnedProp,
  onTogglePin,
  mobileOpen,
  mobileSimulatorActive,
  currentUser,
  onToggleCollapse,
  onCloseMobile,
  onSelectSubTab,
  onSelectClientPortal,
  onSelectClientLedgers,
  onSelectSalesInvoices,
  onSelectSector,
  onSelectCommercialSubTab,
  onOpenLogin,
  onLogout,
  onOpenTeamChat,
  unreadChatCount = 0,
  teamChatOpen = false,
}: SidebarNavProps) {
  const isAr = lang === "ar";
  const roleMeta = getRoleMeta(currentUser);
  const readOnly = isReadOnly(currentUser);

  const pinned = pinnedProp !== undefined ? pinnedProp : collapsed === false;
  const handleTogglePin = onTogglePin || onToggleCollapse || (() => undefined);

  const [hoverExpanded, setHoverExpanded] = React.useState(false);
  const [focusExpanded, setFocusExpanded] = React.useState(false);
  const [manualExpanded, setManualExpanded] = React.useState(false);

  const asideRef = React.useRef<HTMLElement | null>(null);
  const closeTimerRef = React.useRef<number | null>(null);
  const blurTimerRef = React.useRef<number | null>(null);

  React.useEffect(() => {
    return () => {
      if (closeTimerRef.current !== null) window.clearTimeout(closeTimerRef.current);
      if (blurTimerRef.current !== null) window.clearTimeout(blurTimerRef.current);
    };
  }, []);

  const clearCloseTimers = () => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
    if (blurTimerRef.current !== null) {
      window.clearTimeout(blurTimerRef.current);
      blurTimerRef.current = null;
    }
  };

  const handlePointerEnter = () => {
    clearCloseTimers();
    setHoverExpanded(true);
  };

  const handlePointerLeave = () => {
    if (closeTimerRef.current !== null) window.clearTimeout(closeTimerRef.current);
    closeTimerRef.current = window.setTimeout(() => {
      setHoverExpanded(false);
      setManualExpanded(false);
      closeTimerRef.current = null;
    }, 260);
  };

  const handleFocusCapture = () => {
    clearCloseTimers();
    setFocusExpanded(true);
  };

  const handleBlurCapture = () => {
    if (blurTimerRef.current !== null) window.clearTimeout(blurTimerRef.current);
    blurTimerRef.current = window.setTimeout(() => {
      if (asideRef.current && !asideRef.current.contains(document.activeElement)) {
        setFocusExpanded(false);
      }
      blurTimerRef.current = null;
    }, 150);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLElement>) => {
    if (e.key === "Escape" && !pinned) {
      clearCloseTimers();
      setHoverExpanded(false);
      setFocusExpanded(false);
      setManualExpanded(false);
    }
  };

  const router = useRouter();
  const [procSubTab, setProcSubTab] = React.useState<"pos" | "bills" | "payments" | "vendors">("pos");
  const [commSubTab, setCommSubTab] = React.useState<CommercialWorkspaceSubTab>("orders");
  const [sysSubTab, setSysSubTab] = React.useState<"default" | "superadmin-licenses" | "control-panel">("default");
  const effectiveCommSubTab = activeCommercialSubTab ?? commSubTab;

  React.useEffect(() => {
    if (typeof window === "undefined") return;
    const handleCommercialSubTab = (event: Event) => {
      const detail = (event as CustomEvent<string>).detail;
      setCommSubTab(resolveCommercialSubTabFromHash(detail));
    };
    window.addEventListener("uas:commercial-subtab", handleCommercialSubTab);
    return () => window.removeEventListener("uas:commercial-subtab", handleCommercialSubTab);
  }, []);

  const currentContext = `${activeTab}:${activeTradingSector}:${effectiveCommSubTab}`;
  const [sectionToggles, setSectionToggles] = React.useState<
    Partial<Record<SidebarSectionId, { open: boolean; atContext: string }>>
  >({});

  const showPlatformAdminNav = React.useMemo(() => {
    if (!isPlatformAdminSurfaceEnabled()) return false;
    const isRootHost =
      typeof window === "undefined" || !extractSubdomainSlugFromHost(window.location.host);
    if (!isRootHost) return false;
    return isPlatformOwnerIdentity({
      role: currentUser?.role,
      email: currentUser?.email,
      username: currentUser?.username,
    });
  }, [currentUser?.email, currentUser?.role, currentUser?.username]);

  const visibleSections = getSidebarSectionsForSector(activeTradingSector)
    .map((section) => ({
      ...section,
      items: section.items.filter((item) => {
        if (
          (item.id === "superadmin_licenses" || item.id === "control_panel") &&
          !showPlatformAdminNav
        ) {
          return false;
        }
        return !item.requiredModule || canAccessModule(currentUser, item.requiredModule);
      }),
    }))
    .filter((section) => section.items.length > 0);

  const dispatchSubTabEvent = (
    storageKey: string,
    eventName: string,
    value: string
  ) => {
    if (typeof window !== "undefined") {
      try {
        window.sessionStorage.setItem(storageKey, value);
      } catch {
        // ignore storage restrictions
      }
      window.dispatchEvent(new CustomEvent(eventName, { detail: value }));
    }
  };

  const isItemActive = (itemId: SidebarSectionItemId): boolean => {
    switch (itemId) {
      case "sector_commercial":
        return (
          activeTab === "commercial" &&
          resolveSidebarCommercialItemForSubTab(effectiveCommSubTab) === "sector_commercial"
        );
      case "dashboard":
        return activeTab === "dashboard";
      case "sales_invoices":
        return activeTab === "sales" && salesViewMode !== "customers";
      case "client_ledgers":
        return activeTab === "customers" && customersSection !== "portal";
      case "client_portal":
        return activeTab === "customers" && customersSection === "portal";
      case "commercial_orders":
        return (
          activeTab === "commercial" &&
          resolveSidebarCommercialItemForSubTab(effectiveCommSubTab) === "commercial_orders"
        );
      case "proc_pos":
        return activeTab === "procurement" && procSubTab === "pos";
      case "proc_bills":
        return activeTab === "procurement" && procSubTab === "bills";
      case "proc_payments":
        return activeTab === "procurement" && procSubTab === "payments";
      case "proc_vendors":
        return activeTab === "procurement" && procSubTab === "vendors";
      case "commercial_dispatch":
        return (
          activeTab === "commercial" &&
          resolveSidebarCommercialItemForSubTab(effectiveCommSubTab) === "commercial_dispatch"
        );
      case "coa":
        return activeTab === "coa" || activeTab === "accounting";
      case "superadmin_licenses":
        return activeTab === "system" && sysSubTab === "superadmin-licenses";
      case "control_panel":
        return activeTab === "system" && sysSubTab === "control-panel";
      case "system":
        return (
          activeTab === "system" &&
          sysSubTab !== "superadmin-licenses" &&
          sysSubTab !== "control-panel"
        );
      default:
        return activeTab === itemId;
    }
  };

  const handleItemClick = (itemId: SidebarSectionItemId, isMobileDrawer: boolean) => {
    switch (itemId) {
      case "sector_commercial":
        setCommSubTab("orders");
        dispatchSubTabEvent("uas_commercial_subtab", "uas:commercial-subtab", "orders");
        if (onSelectCommercialSubTab) {
          onSelectCommercialSubTab("orders");
        } else {
          onSelectSector("COMMERCIAL");
        }
        break;
      case "dashboard":
        onSelectSubTab("dashboard");
        break;
      case "sales_invoices":
        onSelectSalesInvoices();
        break;
      case "client_ledgers":
        onSelectClientLedgers();
        break;
      case "client_portal":
        onSelectClientPortal();
        break;
      case "commercial_orders":
        setCommSubTab("warehouse");
        dispatchSubTabEvent("uas_commercial_subtab", "uas:commercial-subtab", "warehouse");
        if (onSelectCommercialSubTab) {
          onSelectCommercialSubTab("warehouse");
        } else {
          onSelectSector("COMMERCIAL");
        }
        break;
      case "proc_pos":
      case "proc_bills":
      case "proc_payments":
      case "proc_vendors": {
        const sub = itemId.replace("proc_", "") as "pos" | "bills" | "payments" | "vendors";
        setProcSubTab(sub);
        dispatchSubTabEvent("uas_procurement_subtab", "uas:procurement-subtab", sub);
        onSelectSubTab("procurement");
        break;
      }
      case "commercial_dispatch":
        setCommSubTab("core2");
        dispatchSubTabEvent("uas_core2_subtab", "uas:core2-subtab", "inbound");
        dispatchSubTabEvent("uas_commercial_subtab", "uas:commercial-subtab", "core2");
        if (onSelectCommercialSubTab) {
          onSelectCommercialSubTab("core2");
        } else {
          onSelectSector("COMMERCIAL");
        }
        break;
      case "superadmin_licenses":
        router.push("/superadmin/licenses");
        break;
      case "control_panel":
        router.push("/control-panel");
        break;
      case "system":
        setSysSubTab("default");
        dispatchSubTabEvent("uas_system_subtab", "uas:system-subtab", "branding");
        onSelectSubTab("system");
        break;
      default:
        onSelectSubTab(itemId as TabId);
        break;
    }
    if (isMobileDrawer) {
      onCloseMobile();
    }
  };

  const isSectionExpanded = (section: SidebarSectionDef, isSectionActive: boolean): boolean => {
    const entry = sectionToggles[section.id];
    if (!entry) {
      return isSectionActive || section.defaultExpanded;
    }
    if (isSectionActive && !entry.open && entry.atContext !== currentContext) {
      return true;
    }
    return entry.open;
  };

  const toggleSection = (section: SidebarSectionDef, isSectionActive: boolean) => {
    const currentlyOpen = isSectionExpanded(section, isSectionActive);
    setSectionToggles((prev) => ({
      ...prev,
      [section.id]: { open: !currentlyOpen, atContext: currentContext },
    }));
  };

  const getSubItemClass = (active: boolean, itemId: SidebarSectionItemId): string => {
    if (active) {
      if (itemId === "sector_commercial") {
        return "bg-amber-600 text-white shadow-xs font-extrabold";
      }
      return "accent-bg shadow-xs font-extrabold";
    }
    if (itemId === "sector_commercial") {
      return "text-slate-700 dark:text-slate-200 hover:bg-amber-50 dark:hover:bg-amber-950/30 font-bold";
    }
    return "text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-slate-100 hover:bg-slate-100/80 dark:hover:bg-slate-800/60 font-bold";
  };

  const renderSectionItemButton = (
    item: SidebarSectionItemDef,
    isMobileDrawer: boolean
  ) => {
    const active = isItemActive(item.id);
    const label = isAr ? item.labelAr : item.labelEn;
    const itemIcon =
      item.id === "sector_commercial" ? (
        <ShoppingBag className="w-3.5 h-3.5 shrink-0" />
      ) : null;
    const sharedClass = `w-full text-start px-2.5 py-1.5 rounded-lg text-[11px] leading-snug transition flex items-center gap-1.5 ${getSubItemClass(
      active,
      item.id
    )}`;

    if (item.id === "sector_commercial") {
      return (
        <button
          key={item.id}
          type="button"
          data-testid="workspace-sector-tab-commercial"
          onClick={() => handleItemClick(item.id, isMobileDrawer)}
          className={sharedClass}
        >
          {itemIcon}
          <span className="truncate">{label}</span>
        </button>
      );
    }
    if (item.id === "sales_invoices") {
      return (
        <button
          key={item.id}
          type="button"
          data-testid="workspace-nav-sales-invoices"
          onClick={() => handleItemClick(item.id, isMobileDrawer)}
          className={sharedClass}
        >
          <span className="truncate">{label}</span>
        </button>
      );
    }
    if (item.id === "client_ledgers") {
      return (
        <button
          key={item.id}
          type="button"
          data-testid="workspace-nav-client-ledgers"
          onClick={() => handleItemClick(item.id, isMobileDrawer)}
          className={sharedClass}
        >
          <span className="truncate">{label}</span>
        </button>
      );
    }
    if (item.id === "client_portal") {
      return (
        <button
          key={item.id}
          type="button"
          data-testid="workspace-nav-client-portal"
          onClick={() => handleItemClick(item.id, isMobileDrawer)}
          className={sharedClass}
        >
          <span className="truncate">{label}</span>
        </button>
      );
    }
    return (
      <button
        key={item.id}
        type="button"
        data-testid={item.testId}
        onClick={() => handleItemClick(item.id, isMobileDrawer)}
        className={sharedClass}
      >
        <span className="truncate">{label}</span>
      </button>
    );
  };

  const renderSection = (section: SidebarSectionDef, isMobileDrawer: boolean, isIconRail: boolean) => {
    const Icon = SECTION_ICONS[section.id];
    const isSectionActive = section.items.some((item) => isItemActive(item.id));
    const isOpen = isSectionExpanded(section, isSectionActive);
    const label = isAr ? section.labelAr : section.labelEn;
    const primaryItem = section.items[0];

    const body = isIconRail ? (
      <button
        type="button"
        title={label}
        onClick={() => primaryItem && handleItemClick(primaryItem.id, isMobileDrawer)}
        className={`group relative w-full flex justify-center px-2 py-2.5 rounded-xl text-xs font-extrabold transition ${
          isSectionActive
            ? "accent-bg shadow-sm"
            : "text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800/80"
        }`}
      >
        <Icon className="w-4 h-4 shrink-0" />
        <span
          className={`pointer-events-none opacity-0 group-hover:opacity-100 transition-opacity absolute ${
            isAr ? "right-full mr-3" : "left-full ml-3"
          } z-50 px-2.5 py-1.5 rounded-lg bg-slate-900 text-white text-[11px] font-bold whitespace-nowrap shadow-lg`}
        >
          {label}
        </span>
      </button>
    ) : (
      <div
        className={`rounded-xl border transition ${
          isSectionActive
            ? "border-emerald-500/60 bg-emerald-50/55 dark:bg-emerald-950/30"
            : "border-slate-200/80 dark:border-slate-700/70 bg-slate-50/45 dark:bg-slate-800/35"
        }`}
      >
        <button
          type="button"
          aria-expanded={isOpen}
          onClick={() => toggleSection(section, isSectionActive)}
          className="w-full flex items-center justify-between gap-2 px-2.5 py-2 text-xs font-black text-slate-800 dark:text-slate-100 hover:bg-slate-100/70 dark:hover:bg-slate-800/60 rounded-xl transition"
        >
          <span className="flex items-center gap-2 min-w-0">
            <Icon
              className={`w-4 h-4 shrink-0 ${
                isSectionActive
                  ? "text-emerald-600 dark:text-emerald-400"
                  : "text-slate-500 dark:text-slate-400"
              }`}
            />
            <span className="truncate leading-snug">{label}</span>
          </span>
          <ChevronDown
            className={`w-3.5 h-3.5 shrink-0 text-slate-400 transition-transform duration-200 ${
              isOpen ? "rotate-180" : ""
            }`}
          />
        </button>

        {isOpen && (
          <div className="px-2 pb-2 pt-0.5">
            <div className="ms-2 ps-2 border-s-2 border-emerald-500/30 space-y-1">
              {section.items.map((item) => renderSectionItemButton(item, isMobileDrawer))}
            </div>
          </div>
        )}
      </div>
    );

    if (section.id === "sales_portal") {
      return (
        <div key={section.id} data-testid="workspace-part-sales-portal">
          {body}
        </div>
      );
    }
    if (section.id === "procurement_vendors") {
      return (
        <div key={section.id} data-testid="workspace-part-procurement">
          {body}
        </div>
      );
    }
    return <div key={section.id}>{body}</div>;
  };

  const isDesktopExpanded = pinned || hoverExpanded || focusExpanded || manualExpanded;
  const sidePositionClass = isAr ? "right-0 border-l" : "left-0 border-r";

  const sidebarContent = (isMobileDrawer: boolean) => {
    const isExpanded = isMobileDrawer || isDesktopExpanded;
    const isIconRail = !isMobileDrawer && !isExpanded;
    return (
      <div className="flex flex-col h-full select-none">
        {/* Brand Header */}
        <div
          className={`h-[60px] px-3.5 border-b border-slate-200 dark:border-slate-700/80 flex items-center ${isIconRail ? "justify-center" : "justify-between"
            } gap-2 shrink-0`}
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <DualLogoBadge
              profile={enterpriseProfile}
              logoText={logoText}
              size="md"
              iconOnly={isIconRail}
            />
            {!isIconRail && (
              <div className="min-w-0">
                <div className="text-xs font-black truncate leading-tight">
                  {enterpriseProfile?.whiteLabelEnabled
                    ? resolveBrandDisplayName(enterpriseProfile, lang)
                    : lang === "ar"
                      ? enterpriseProfile?.legalNameAr?.trim() || "النظام المحاسبي الموحد"
                      : enterpriseProfile?.legalNameEn?.trim() || "Accounting System"}
                </div>
                <div className="text-[10px] text-slate-500 font-semibold flex items-center gap-1 mt-0.5">
                  <ShieldCheck className="w-3 h-3 text-emerald-600 shrink-0" />
                  <span className="truncate">
                    {resolveEffectiveTagline(enterpriseProfile, lang)}
                  </span>
                  {enterpriseProfile?.tenantSlug && enterpriseProfile.tenantSlug !== "default" && (
                    <span className="px-1.5 py-0.2 rounded bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 font-mono text-[9px] shrink-0">
                      <bdi dir="ltr">{enterpriseProfile.tenantSlug}</bdi>
                    </span>
                  )}
                </div>
              </div>
            )}
          </div>

          {isMobileDrawer ? (
            <button
              type="button"
              onClick={onCloseMobile}
              aria-label="Close navigation"
              className="p-2 rounded-xl text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              <X className="w-4 h-4" />
            </button>
          ) : (
            !isIconRail && (
              <button
                type="button"
                data-testid="sidebar-pin-toggle"
                aria-pressed={pinned}
                aria-label={
                  isAr
                    ? pinned
                      ? "إلغاء تثبيت القائمة الجانبية"
                      : "تثبيت القائمة الجانبية"
                    : pinned
                      ? "Unpin sidebar"
                      : "Pin sidebar"
                }
                title={
                  isAr
                    ? pinned
                      ? "إلغاء تثبيت القائمة"
                      : "تثبيت القائمة"
                    : pinned
                      ? "Unpin sidebar"
                      : "Pin sidebar"
                }
                onClick={handleTogglePin}
                className={`inline-flex items-center gap-1 px-2 py-1.5 rounded-lg text-[10px] font-extrabold transition shrink-0 ${
                  pinned
                    ? "gold-badge shadow-xs"
                    : "border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
                }`}
              >
                {pinned ? (
                  <PinOff className="w-3.5 h-3.5 shrink-0" />
                ) : (
                  <Pin className="w-3.5 h-3.5 shrink-0" />
                )}
                <span>{isAr ? "تثبيت" : "Pin"}</span>
              </button>
            )
          )}
        </div>

        {/* Navigation Groups */}
        <nav className="flex-1 overflow-y-auto px-2.5 py-3">
          {onOpenTeamChat &&
            (isIconRail ? (
              <button
                type="button"
                data-testid="sidebar-team-chat-rail-btn"
                onClick={onOpenTeamChat}
                title={isAr ? "محادثات الفريق والمرفقات" : "Team Chat & Attachments"}
                aria-label={isAr ? "محادثات الفريق والمرفقات" : "Team Chat & Attachments"}
                className={`mb-2 mx-auto w-11 h-11 relative flex items-center justify-center rounded-xl border transition ${
                  teamChatOpen
                    ? "border-indigo-500 bg-indigo-600 text-white shadow-sm"
                    : "border-indigo-400/50 bg-indigo-50/75 dark:bg-indigo-950/35 hover:bg-indigo-100/80 text-indigo-700 dark:text-indigo-200"
                }`}
              >
                <MessageSquare className="w-4 h-4 shrink-0" />
                {unreadChatCount > 0 ? (
                  <span className="absolute -top-1 -end-1 min-w-[16px] h-4 px-1 rounded-full bg-rose-600 text-white text-[9px] font-black tabular-nums flex items-center justify-center leading-none">
                    {unreadChatCount}
                  </span>
                ) : (
                  <span className="absolute top-1.5 end-1.5 w-2 h-2 rounded-full bg-emerald-500" />
                )}
              </button>
            ) : (
              <button
                type="button"
                data-testid="sidebar-team-chat-btn"
                onClick={() => {
                  if (isMobileDrawer) onCloseMobile();
                  onOpenTeamChat();
                }}
                className={`mb-2.5 w-full px-3 py-2.5 rounded-2xl border flex items-center justify-between gap-2 text-start transition ${
                  teamChatOpen
                    ? "border-indigo-500 bg-indigo-600 text-white shadow-sm"
                    : "border-indigo-400/50 bg-indigo-50/75 dark:bg-indigo-950/35 hover:bg-indigo-100/80 text-indigo-900 dark:text-indigo-100"
                }`}
              >
                <span className="flex items-center gap-2.5 min-w-0">
                  <span
                    className={`w-8 h-8 rounded-xl flex items-center justify-center shrink-0 ${
                      teamChatOpen
                        ? "bg-white/20 text-white"
                        : "bg-indigo-600 text-white dark:bg-indigo-500"
                    }`}
                  >
                    <MessageSquare className="w-4 h-4" />
                  </span>
                  <span className="min-w-0">
                    <span className="block text-xs font-extrabold truncate">
                      {isAr ? "محادثات الفريق والمرفقات" : "Team Chat & Files"}
                    </span>
                    <span
                      className={`block text-[10px] truncate ${
                        teamChatOpen ? "text-indigo-100" : "text-indigo-700/80 dark:text-indigo-300/80"
                      }`}
                    >
                      {isAr ? "قنوات الأقسام، المستندات والرسائل" : "Channels, docs & direct chat"}
                    </span>
                  </span>
                </span>
                {unreadChatCount > 0 ? (
                  <span className="px-1.5 py-0.5 rounded-full bg-rose-600 text-white text-[10px] font-black tabular-nums leading-none shrink-0">
                    {unreadChatCount}
                  </span>
                ) : (
                  <span className="w-2.5 h-2.5 rounded-full bg-emerald-500 shrink-0" />
                )}
              </button>
            ))}
          <div data-testid="workspace-4part-nav" className="space-y-2">
            {visibleSections.map((section) =>
              renderSection(section, isMobileDrawer, isIconRail)
            )}
          </div>
        </nav>

        {/* Sidebar Footer: Active User & Role Card */}
        <div className="p-2.5 border-t border-slate-200 dark:border-slate-700/80 shrink-0 space-y-2">
          {isIconRail ? (
            <div className="flex flex-col items-center gap-1.5">
              <button
                type="button"
                onClick={onOpenLogin}
                title={`${currentUser.name} — ${isAr ? roleMeta.labelAr : roleMeta.shortEn}`}
                className="w-full flex justify-center py-1"
              >
                <SvgAvatar
                  char={currentUser.avatarChar}
                  avatarUrl={currentUser.avatarUrl}
                  color={currentUser.avatarColor}
                  size={36}
                  alt={currentUser.displayName || currentUser.name}
                />
              </button>
              {onLogout && (
                <button
                  type="button"
                  onClick={onLogout}
                  title={isAr ? "تسجيل الخروج" : "Logout"}
                  aria-label={isAr ? "تسجيل الخروج" : "Logout"}
                  className="p-2 rounded-xl text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 border border-transparent hover:border-rose-200 dark:hover:border-rose-800/60 transition"
                >
                  <LogOut className="w-4 h-4" />
                </button>
              )}
            </div>
          ) : (
            <div className="p-2.5 rounded-2xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-700/70 space-y-2">
              <div className="flex items-center gap-2.5">
                <SvgAvatar
                  char={currentUser.avatarChar}
                  avatarUrl={currentUser.avatarUrl}
                  color={currentUser.avatarColor}
                  size={36}
                  alt={currentUser.displayName || currentUser.name}
                />
                <div className="min-w-0 flex-1">
                  <div className="text-xs font-extrabold truncate">{currentUser.name}</div>
                  <div className="text-[10px] text-slate-500 truncate">
                    {currentUser.department || roleMeta.departmentAr}
                  </div>
                </div>
              </div>
              <div className="flex items-center justify-between gap-1.5">
                <span className={`px-2 py-0.5 rounded-md text-[10px] font-bold truncate ${roleMeta.badgeClass}`}>
                  {isAr ? roleMeta.labelAr : roleMeta.shortEn}
                </span>
                {readOnly && (
                  <span className="px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 text-[9px] font-extrabold shrink-0">
                    {isAr ? "قراءة فقط" : "Read-Only"}
                  </span>
                )}
              </div>
              {onLogout && (
                <button
                  type="button"
                  onClick={() => {
                    if (isMobileDrawer) onCloseMobile();
                    onLogout();
                  }}
                  className="w-full px-2.5 py-1.5 rounded-xl text-[11px] font-extrabold flex items-center justify-center gap-1.5 text-rose-600 dark:text-rose-400 bg-rose-50/70 dark:bg-rose-950/30 hover:bg-rose-100 dark:hover:bg-rose-950/50 border border-rose-200/70 dark:border-rose-800/50 transition"
                >
                  <LogOut className="w-3.5 h-3.5 shrink-0" />
                  <span>{isAr ? "تسجيل الخروج" : "Logout"}</span>
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    );
  };

  return (
    <>
      {/* Desktop Fixed Collapsible Sidebar (hidden in mobile simulator or < md) */}
      {!mobileSimulatorActive && (
        <aside
          ref={asideRef}
          data-testid="desktop-sidebar-nav"
          data-pinned={pinned ? "1" : "0"}
          data-expanded={isDesktopExpanded ? "1" : "0"}
          onMouseEnter={handlePointerEnter}
          onMouseLeave={handlePointerLeave}
          onFocusCapture={handleFocusCapture}
          onBlurCapture={handleBlurCapture}
          onKeyDown={handleKeyDown}
          className={`hidden md:flex flex-col fixed top-0 bottom-0 ${sidePositionClass} border-slate-200 dark:border-slate-700/80 card-surface transition-[width,box-shadow] duration-200 ease-out no-print ${
            isDesktopExpanded ? "w-[272px]" : "w-[72px]"
          } ${!pinned && isDesktopExpanded ? "z-40 shadow-2xl" : "z-30"}`}
        >
          {sidebarContent(false)}
        </aside>
      )}

      {/* Mobile / Simulator Slide-Over Sidebar Drawer */}
      {mobileOpen && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex no-print"
          onClick={onCloseMobile}
        >
          <aside
            className={`fixed top-0 bottom-0 ${sidePositionClass} w-[280px] max-w-[85vw] card-surface border-slate-200 dark:border-slate-700 shadow-2xl z-50`}
            onClick={(e) => e.stopPropagation()}
          >
            {sidebarContent(true)}
          </aside>
        </div>
      )}
    </>
  );
}

