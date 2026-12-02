"use client";

import React, { useId, useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  Archive,
  Briefcase,
  Edit3,
  FilePlus2,
  FolderKanban,
  Lock,
  Plus,
  RotateCcw,
  Store,
  Trash2,
  Unlock,
  Wallet,
} from "lucide-react";
import { fmtNum } from "@/lib/formulas";
import { getSectorTerms, isHarvestSector, type TradingSectorMode } from "@/lib/sectorTerminology";
import type { LanguageCode, UasProject, UasTreasuryAccount, UasUser } from "@/types/uas";
import { SlideOverDrawer } from "@/components/SlideOverDrawer";
import { EmptyState } from "@/components/EmptyState";
import { QuickMasterCreateModal } from "@/components/QuickMasterCreateModal";
import { SelectWithOther } from "@/components/SelectWithOther";
import { ActionOverflowMenu } from "@/components/ActionOverflowMenu";

interface OwnerVendorOption {
  id: string;
  code: string;
  nameAr: string;
  nameEn?: string | null;
  phone: string;
}

interface AcquisitionBillRef {
  id: string;
  billNumber: string;
  totalAmount: number;
  paidAmount: number;
  balanceDue: number;
  status: string;
  date: string;
}

interface AcquisitionCycleItem {
  id: string;
  projectId: string;
  project: {
    id: string;
    code: string;
    nameAr: string;
    nameEn: string;
    vendorId: string | null;
    ownerVendor?: OwnerVendorOption | null;
  };
  cycleTitle: string;
  startDate: string;
  endDate: string;
  contractAmount: number;
  currency: string;
  status: string;
  notes: string | null;
  totalBilled: number;
  totalPaid: number;
  vendorBills: AcquisitionBillRef[];
}

interface ApiSubProjectItem {
  id: string;
  projectId?: string;
  code: string;
  nameAr: string;
  nameEn: string;
  budget: number;
  status?: string;
  notes?: string | null;
  vendorId?: string | null;
  actualSpend?: number;
  revenue?: number;
  netProfit?: number;
  remainingBudget?: number;
}

interface ApiProjectItem {
  id: string;
  code: string;
  name: string;
  nameAr: string;
  nameEn: string;
  type: string;
  vendorId?: string | null;
  ownerVendor?: OwnerVendorOption | null;
  budgetTotal: number;
  status: string;
  notes: string;
  isActive?: boolean;
  archivedAt?: string | null;
  subProjects: ApiSubProjectItem[];
  harvestCycles: Array<{ id: string; cycleNumber: number; name: string; isLocked: boolean }>;
  metrics: {
    revenue: number;
    actualCost: number;
    netProfit: number;
    variance: number;
    utilizationPct: number;
    isOverBudget: boolean;
  };
}

interface ProjectsManagerTabProps {
  projects: UasProject[];
  treasuryAccounts?: UasTreasuryAccount[];
  currentUser?: UasUser;
  lang: LanguageCode;
  sector?: TradingSectorMode;
  readOnly?: boolean;
  canLock?: boolean;
  canApprove?: boolean;
  canEditRecords?: boolean;
  canEditDate?: boolean;
  onAddProject: (payload: {
    name: string;
    type: string;
    parentProjectId: string;
    vendorId?: string;
    estimatedValue: number;
    plannedHarvests: number;
    notes: string;
  }) => Promise<boolean>;
  onAddHarvest: (payload: { projectId: string; name: string }) => Promise<boolean>;
  onTogglePeriodLock: (key: string) => Promise<void>;
  onRefreshState: () => Promise<void>;
  onToast: (msg: string) => void;
}

export function ProjectsManagerTab({
  projects,
  treasuryAccounts = [],
  currentUser,
  lang,
  sector = "COMMERCIAL",
  readOnly = false,
  canLock = true,
  canApprove = true,
  canEditRecords = true,
  canEditDate = true,
  onAddProject,
  onAddHarvest,
  onTogglePeriodLock,
  onRefreshState,
  onToast,
}: ProjectsManagerTabProps) {
  const formUid = useId();
  const isAr = lang === "ar";
  const isHarvest = isHarvestSector(sector);
  const terms = getSectorTerms(sector, lang);
  const [apiProjects, setApiProjects] = useState<ApiProjectItem[]>([]);
  const [vendors, setVendors] = useState<OwnerVendorOption[]>([]);
  const [acquisitions, setAcquisitions] = useState<AcquisitionCycleItem[]>([]);
  const [vendorModalTarget, setVendorModalTarget] = useState<
    null | "project" | "editProject" | "acquisition"
  >(null);

  const [drawerMode, setDrawerMode] = useState<
    null | "project" | "editProject" | "subproject" | "editSubproject" | "harvest" | "acquisition" | "batchPayment"
  >(null);

  // Create Project state
  const [name, setName] = useState("");
  const [type, setType] = useState("مشروع رئيسي");
  const [parentProjectId, setParentProjectId] = useState(projects[0]?.id || "");
  const [vendorId, setVendorId] = useState("");
  const [budgetTotal, setBudgetTotal] = useState("1000000");
  const [plannedHarvests, setPlannedHarvests] = useState("3");
  const [notes, setNotes] = useState("");

  // Edit Project state
  const [editProjId, setEditProjId] = useState("");
  const [editProjName, setEditProjName] = useState("");
  const [editProjVendorId, setEditProjVendorId] = useState("");
  const [editProjBudget, setEditProjBudget] = useState("");
  const [editProjStatus, setEditProjStatus] = useState("ACTIVE");
  const [editProjNotes, setEditProjNotes] = useState("");

  // Sub-project create state
  const [subTargetProjectId, setSubTargetProjectId] = useState(projects[0]?.id || "");
  const [subCode, setSubCode] = useState("");
  const [subNameAr, setSubNameAr] = useState("");
  const [subNameEn, setSubNameEn] = useState("");
  const [subBudget, setSubBudget] = useState("250000");
  const [subStatus, setSubStatus] = useState("ACTIVE");
  const [subNotes, setSubNotes] = useState("");
  const [subVendorId, setSubVendorId] = useState("");

  // Sub-project edit state
  const [editSubId, setEditSubId] = useState("");
  const [editSubProjectId, setEditSubProjectId] = useState(projects[0]?.id || "");
  const [editSubCode, setEditSubCode] = useState("");
  const [editSubNameAr, setEditSubNameAr] = useState("");
  const [editSubNameEn, setEditSubNameEn] = useState("");
  const [editSubBudget, setEditSubBudget] = useState("");
  const [editSubStatus, setEditSubStatus] = useState("ACTIVE");
  const [editSubNotes, setEditSubNotes] = useState("");
  const [editSubVendorId, setEditSubVendorId] = useState("");

  // Harvest creator
  const [harvestProjId, setHarvestProjId] = useState(projects[0]?.id || "");
  const [harvestName, setHarvestName] = useState("");

  // Acquisition Cycle create / edit state
  const [editingAcqId, setEditingAcqId] = useState<string | null>(null);
  const [acqProjectId, setAcqProjectId] = useState(projects[0]?.id || "");
  const [acqVendorId, setAcqVendorId] = useState("");
  const [acqTitle, setAcqTitle] = useState("");
  const [acqStartDate, setAcqStartDate] = useState("2026-11-01");
  const [acqEndDate, setAcqEndDate] = useState("2027-04-30");
  const [acqAmount, setAcqAmount] = useState("500000");
  const [acqCurrency, setAcqCurrency] = useState("YER");
  const [acqStatus, setAcqStatus] = useState("ACTIVE");
  const [acqAutoBill, setAcqAutoBill] = useState(true);
  const [acqCapitalize, setAcqCapitalize] = useState(false);
  const [acqNotes, setAcqNotes] = useState("");

  // Owner Batch Payment Drawer state
  const [payCycle, setPayCycle] = useState<AcquisitionCycleItem | null>(null);
  const [payBillId, setPayBillId] = useState("");
  const [payTreasuryId, setPayTreasuryId] = useState(treasuryAccounts[0]?.id || "");
  const [payAmount, setPayAmount] = useState("100000");
  const [payFee, setPayFee] = useState("0");
  const [payDate, setPayDate] = useState("2026-11-10");
  const [payRef, setPayRef] = useState("");
  const [payNotes, setPayNotes] = useState("");

  const actor = currentUser
    ? { userId: currentUser.id, userDisplay: currentUser.name, userRole: currentUser.role }
    : undefined;

  const loadPortfolioData = useCallback(async () => {
    try {
      const [pRes, vRes, aRes] = await Promise.all([
        fetch("/api/projects", { cache: "no-store" }),
        fetch("/api/procurement/vendors", { cache: "no-store" }),
        fetch("/api/projects/acquisitions", { cache: "no-store" }),
      ]);
      if (pRes.ok) {
        const pData = (await pRes.json()) as { projects?: ApiProjectItem[] };
        if (pData.projects) setApiProjects(pData.projects);
      }
      if (vRes.ok) {
        const vData = (await vRes.json()) as { vendors?: OwnerVendorOption[] };
        if (vData.vendors) setVendors(vData.vendors);
      }
      if (aRes.ok) {
        const aData = (await aRes.json()) as { acquisitions?: AcquisitionCycleItem[] };
        if (aData.acquisitions) setAcquisitions(aData.acquisitions);
      }
    } catch {
      // keep fallback from props
    }
  }, []);

  const [showArchivedProjects, setShowArchivedProjects] = useState(false);

  const handleArchiveProject = useCallback(
    async (proj: ApiProjectItem) => {
      try {
        const res = await fetch("/api/system/lifecycle", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ entityType: "Project", id: proj.id, action: "ARCHIVE" }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.message || data.error);
        onToast(data.message || "تمت أرشفة المشروع بنجاح");
        await Promise.all([loadPortfolioData(), onRefreshState()]);
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : "تعذر أرشفة المشروع";
        onToast(msg);
      }
    },
    [loadPortfolioData, onRefreshState, onToast]
  );

  const handleRestoreProject = useCallback(
    async (proj: ApiProjectItem) => {
      try {
        const res = await fetch("/api/system/lifecycle", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ entityType: "Project", id: proj.id, action: "RESTORE" }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.message || data.error);
        onToast(data.message || "تمت استعادة المشروع بنجاح");
        await Promise.all([loadPortfolioData(), onRefreshState()]);
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : "تعذر استعادة المشروع";
        onToast(msg);
      }
    },
    [loadPortfolioData, onRefreshState, onToast]
  );

  const handleDeleteProject = useCallback(
    async (proj: ApiProjectItem, skipConfirm = false) => {
      if (
        !skipConfirm &&
        !confirm(
          `هل أنت متأكد من حذف المشروع (${proj.nameAr})؟ في حال وجود حركات أو قيود أو دورات مرتبطة سيتم أرشفته آلياً حفاظاً على التاريخ المالي.`
        )
      )
        return;
      try {
        const res = await fetch("/api/system/lifecycle", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ entityType: "Project", id: proj.id, action: "SAFE_DELETE" }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.message || data.error);
        onToast(data.message || "تمت العملية بنجاح");
        await Promise.all([loadPortfolioData(), onRefreshState()]);
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : "تعذر حذف المشروع";
        onToast(msg);
      }
    },
    [loadPortfolioData, onRefreshState, onToast]
  );

  useEffect(() => {
    let active = true;
    Promise.all([
      fetch("/api/projects", { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)),
      fetch("/api/procurement/vendors", { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)),
      fetch("/api/projects/acquisitions", { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)),
    ])
      .then(([pData, vData, aData]) => {
        if (!active) return;
        if (pData?.projects) setApiProjects(pData.projects as ApiProjectItem[]);
        if (vData?.vendors) setVendors(vData.vendors as OwnerVendorOption[]);
        if (aData?.acquisitions) setAcquisitions(aData.acquisitions as AcquisitionCycleItem[]);
      })
      .catch(() => null);
    return () => {
      active = false;
    };
  }, [projects]);

  async function handleCreateProject(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim()) {
      onToast("يرجى إدخال اسم المشروع");
      return;
    }
    const ok = await onAddProject({
      name: name.trim(),
      type,
      parentProjectId: type === "مشروع فرعي" ? parentProjectId : "",
      vendorId: vendorId || undefined,
      estimatedValue: Number(budgetTotal) || 0,
      plannedHarvests: Math.max(1, Number(plannedHarvests) || 1),
      notes: notes.trim(),
    });
    if (ok) {
      setName("");
      setVendorId("");
      setNotes("");
      setDrawerMode(null);
      await loadPortfolioData();
    }
  }

  function openEditProjectDrawer(proj: ApiProjectItem) {
    setEditProjId(proj.id);
    setEditProjName(proj.nameAr);
    setEditProjVendorId(proj.vendorId || proj.ownerVendor?.id || "");
    setEditProjBudget(String(proj.budgetTotal));
    setEditProjStatus(proj.status || "ACTIVE");
    setEditProjNotes(proj.notes || "");
    setDrawerMode("editProject");
  }

  async function handleSaveEditProject(e: React.FormEvent) {
    e.preventDefault();
    if (!editProjId || !editProjName.trim()) return;
    const res = await fetch("/api/projects", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        id: editProjId,
        nameAr: editProjName.trim(),
        vendorId: editProjVendorId || null,
        budgetTotal: Number(editProjBudget) || 0,
        status: editProjStatus,
        notes: editProjNotes.trim(),
        actor,
      }),
    });
    const data = (await res.json()) as { error?: string };
    if (!res.ok) {
      onToast(data.error || "تعذر تعديل بيانات المشروع");
      return;
    }
    setDrawerMode(null);
    onToast("✅ تم تحديث بيانات المشروع والمالك في قاعدة البيانات");
    await Promise.all([loadPortfolioData(), onRefreshState()]);
  }

  function openCreateSubProjectDrawer(proj?: ApiProjectItem) {
    setSubTargetProjectId(proj?.id || projects[0]?.id || "");
    setSubCode("");
    setSubNameAr("");
    setSubNameEn("");
    setSubBudget("250000");
    setSubStatus("ACTIVE");
    setSubNotes("");
    setSubVendorId("");
    setDrawerMode("subproject");
  }

  function openEditSubProjectDrawer(sp: ApiSubProjectItem, parentProjId: string) {
    setEditSubId(sp.id);
    setEditSubProjectId(sp.projectId || parentProjId);
    setEditSubCode(sp.code || "");
    setEditSubNameAr(sp.nameAr || "");
    setEditSubNameEn(sp.nameEn || "");
    setEditSubBudget(String(sp.budget || 0));
    setEditSubStatus(sp.status || "ACTIVE");
    setEditSubNotes(sp.notes || "");
    setEditSubVendorId(sp.vendorId || "");
    setDrawerMode("editSubproject");
  }

  async function handleAddSubProject(e: React.FormEvent) {
    e.preventDefault();
    const pid = subTargetProjectId || projects[0]?.id;
    if (!pid || !subNameAr.trim()) return;
    const res = await fetch("/api/projects/sub-projects", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId: pid,
        code: subCode.trim() || undefined,
        nameAr: subNameAr.trim(),
        nameEn: subNameEn.trim() || undefined,
        budget: Number(subBudget) || 0,
        status: subStatus || "ACTIVE",
        notes: subNotes.trim() || undefined,
        vendorId: subVendorId || undefined,
        actor,
      }),
    });
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    if (!res.ok) {
      onToast(data.error || "تعذر إضافة المشروع الفرعي");
      return;
    }
    setSubCode("");
    setSubNameAr("");
    setSubNameEn("");
    setSubBudget("250000");
    setSubNotes("");
    setDrawerMode(null);
    onToast("✅ تم إضافة القطاع / المشروع الفرعي بنجاح");
    await Promise.all([loadPortfolioData(), onRefreshState()]);
  }

  async function handleSaveEditSubProject(e: React.FormEvent) {
    e.preventDefault();
    if (!editSubId || !editSubNameAr.trim()) return;
    const res = await fetch("/api/projects/sub-projects", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        id: editSubId,
        projectId: editSubProjectId,
        code: editSubCode.trim() || undefined,
        nameAr: editSubNameAr.trim(),
        nameEn: editSubNameEn.trim() || undefined,
        budget: Number(editSubBudget) || 0,
        status: editSubStatus,
        notes: editSubNotes.trim() || undefined,
        vendorId: editSubVendorId || null,
        actor,
      }),
    });
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    if (!res.ok) {
      onToast(data.error || "تعذر تعديل بيانات المشروع الفرعي");
      return;
    }
    setDrawerMode(null);
    onToast("✅ تم تحديث بيانات القطاع الفرعي في قاعدة البيانات");
    await Promise.all([loadPortfolioData(), onRefreshState()]);
  }

  async function handleDeleteSubProject() {
    if (!editSubId) return;
    const confirmMsg = isAr
      ? "هل أنت متأكد من رغبتك في حذف أو أرشفة هذا القطاع الفرعي؟"
      : "Are you sure you want to delete or archive this sub-project?";
    if (!window.confirm(confirmMsg)) return;

    const res = await fetch(`/api/projects/sub-projects?id=${encodeURIComponent(editSubId)}`, {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ actor }),
    });
    const data = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
    if (!res.ok) {
      onToast(data.error || "تعذر حذف القطاع الفرعي");
      return;
    }
    setDrawerMode(null);
    onToast(data.message || "✅ تم حذف / أرشفة القطاع الفرعي بنجاح");
    await Promise.all([loadPortfolioData(), onRefreshState()]);
  }

  async function handleCreateHarvest(e: React.FormEvent) {
    e.preventDefault();
    const pid = harvestProjId || projects[0]?.id;
    if (!pid || !harvestName.trim()) {
      onToast(isHarvest ? "يرجى اختيار المشروع وإدخال اسم القطفة" : "يرجى اختيار المشروع وإدخال اسم الدفعة أو الدورة");
      return;
    }
    const ok = await onAddHarvest({ projectId: pid, name: harvestName.trim() });
    if (ok) {
      setHarvestName("");
      setDrawerMode(null);
      await loadPortfolioData();
    }
  }

  function openCreateAcquisition() {
    setEditingAcqId(null);
    const defaultProj = apiProjects[0] || projects[0];
    setAcqProjectId(defaultProj?.id || "");
    setAcqVendorId(
      (defaultProj && "vendorId" in defaultProj ? defaultProj.vendorId : "") ||
      vendors[0]?.id ||
      ""
    );
    setAcqTitle("");
    setAcqStartDate("2026-11-01");
    setAcqEndDate("2027-04-30");
    setAcqAmount("500000");
    setAcqCurrency("YER");
    setAcqStatus("ACTIVE");
    setAcqAutoBill(true);
    setAcqCapitalize(false);
    setAcqNotes("");
    setDrawerMode("acquisition");
  }

  function openEditAcquisition(ac: AcquisitionCycleItem) {
    setEditingAcqId(ac.id);
    setAcqProjectId(ac.projectId);
    setAcqVendorId(ac.project.vendorId || ac.project.ownerVendor?.id || "");
    setAcqTitle(ac.cycleTitle);
    setAcqStartDate(ac.startDate);
    setAcqEndDate(ac.endDate);
    setAcqAmount(String(ac.contractAmount));
    setAcqCurrency(ac.currency);
    setAcqStatus(ac.status);
    setAcqNotes(ac.notes || "");
    setDrawerMode("acquisition");
  }

  async function handleSaveAcquisition(e: React.FormEvent) {
    e.preventDefault();
    if (!acqTitle.trim() || (!editingAcqId && !acqProjectId)) {
      onToast("يرجى إدخال المشروع وعنوان العقد");
      return;
    }
    const isEdit = Boolean(editingAcqId);
    const res = await fetch("/api/projects/acquisitions", {
      method: isEdit ? "PATCH" : "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(
        isEdit
          ? {
            id: editingAcqId,
            cycleTitle: acqTitle.trim(),
            startDate: acqStartDate,
            endDate: acqEndDate,
            contractAmount: Number(acqAmount) || 0,
            currency: acqCurrency,
            status: acqStatus,
            notes: acqNotes.trim() || null,
            actor,
          }
          : {
            action: "CREATE_CYCLE",
            projectId: acqProjectId,
            vendorId: acqVendorId || undefined,
            cycleTitle: acqTitle.trim(),
            startDate: acqStartDate,
            endDate: acqEndDate,
            contractAmount: Number(acqAmount) || 0,
            currency: acqCurrency,
            status: acqStatus,
            autoGenerateBill: acqAutoBill,
            capitalizeAsset: acqCapitalize,
            notes: acqNotes.trim() || undefined,
            actor,
          }
      ),
    });
    const data = (await res.json()) as { error?: string };
    if (!res.ok) {
      onToast(data.error || "تعذر حفظ دورة الاستحواذ");
      return;
    }
    setDrawerMode(null);
    onToast(
      isEdit
        ? "✅ تم تعديل بيانات عقد الاستحواذ بنجاح"
        : "✅ تم تسجيل عقد الاستحواذ وتوليد الالتزام الآلي"
    );
    await Promise.all([loadPortfolioData(), onRefreshState()]);
  }

  async function handleGenerateAcquisitionBill(ac: AcquisitionCycleItem) {
    const proj = projects.find((p) => p.id === ac.projectId);
    const subProj = proj?.subProjects?.[0];
    const res = await fetch("/api/projects/acquisitions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "GENERATE_BILL",
        projectId: ac.projectId,
        subProjectId: subProj?.id || undefined,
        acquisitionCycleId: ac.id,
        vendorId: ac.project.vendorId || ac.project.ownerVendor?.id || undefined,
        amount: ac.contractAmount,
        currency: ac.currency,
        notes: `استحقاق عقد استحواذ: ${ac.cycleTitle}`,
        actor,
      }),
    });
    const data = (await res.json()) as { error?: string };
    if (!res.ok) {
      onToast(data.error || "تعذر توليد فاتورة الاستحواذ");
      return;
    }
    onToast(`✅ تم اعتماد فاتورة التزام المالك للعقد (${ac.cycleTitle}) وترحيلها للـ GL`);
    await Promise.all([loadPortfolioData(), onRefreshState()]);
  }

  function openOwnerBatchPaymentDrawer(ac: AcquisitionCycleItem) {
    setPayCycle(ac);
    const openBill = ac.vendorBills.find((b) => b.balanceDue > 0);
    setPayBillId(openBill?.id || "");
    setPayTreasuryId(treasuryAccounts[0]?.id || "");
    const suggested = openBill
      ? openBill.balanceDue
      : Math.max(0, ac.contractAmount - ac.totalPaid);
    setPayAmount(String(suggested > 0 ? suggested : ac.contractAmount));
    setPayFee("0");
    setPayDate("2026-11-10");
    setPayRef("");
    setPayNotes(`دفعة سداد مالك المشروع — ${ac.cycleTitle}`);
    setDrawerMode("batchPayment");
  }

  async function handleOwnerBatchPayment(e: React.FormEvent) {
    e.preventDefault();
    if (!payCycle) return;
    const amt = Number(payAmount) || 0;
    if (!payTreasuryId || amt <= 0) {
      onToast("يرجى اختيار الخزينة / البنك وإدخال مبلغ سداد صحيح");
      return;
    }
    const res = await fetch("/api/projects/acquisitions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "BATCH_PAYMENT",
        projectId: payCycle.projectId,
        acquisitionCycleId: payCycle.id,
        vendorId: payCycle.project.vendorId || payCycle.project.ownerVendor?.id || undefined,
        billId: payBillId || null,
        treasuryId: payTreasuryId,
        amount: amt,
        transferFee: Number(payFee) || 0,
        currency: payCycle.currency,
        date: payDate,
        referenceNumber: payRef.trim() || undefined,
        notes: payNotes.trim() || undefined,
        actor,
      }),
    });
    const data = (await res.json()) as { error?: string };
    if (!res.ok) {
      onToast(data.error || "تعذر تنفيذ سند سداد المالك");
      return;
    }
    setDrawerMode(null);
    onToast("✅ تم إصدار سند سداد مالك المشروع وخصم الخزينة وترحيل الـ GL");
    await Promise.all([loadPortfolioData(), onRefreshState()]);
  }

  const rawList: ApiProjectItem[] =
    apiProjects.length > 0
      ? apiProjects
      : projects.map((p) => ({
        id: p.id,
        code: p.code || p.id.toUpperCase(),
        name: p.name,
        nameAr: p.nameAr || p.name,
        nameEn: p.nameEn || p.name,
        type: p.type,
        vendorId: p.vendorId || null,
        ownerVendor: p.ownerVendorName
          ? { id: p.vendorId || "", code: "", nameAr: p.ownerVendorName, phone: "" }
          : null,
        budgetTotal: p.budgetTotal ?? p.estimatedValue,
        status: p.status || "ACTIVE",
        notes: p.notes,
        isActive: (p as unknown as { isActive?: boolean }).isActive ?? true,
        archivedAt: (p as unknown as { archivedAt?: string | null }).archivedAt ?? null,
        subProjects: p.subProjects || [],
        harvestCycles: (p.harvestCycles || []).map((hc) => ({
          id: hc.id,
          cycleNumber: hc.cycleNumber || hc.sortOrder,
          name: hc.name,
          isLocked: hc.isLocked,
        })),
        metrics: {
          revenue: 0,
          actualCost: 0,
          netProfit: 0,
          variance: p.budgetTotal ?? p.estimatedValue,
          utilizationPct: 0,
          isOverBudget: false,
        },
      }));

  const displayList: ApiProjectItem[] = rawList.filter((p) =>
    showArchivedProjects ? true : p.isActive !== false
  );

  return (
    <section className="space-y-6">
      <QuickMasterCreateModal
        open={vendorModalTarget !== null}
        mode="vendor"
        currentUser={currentUser}
        onClose={() => setVendorModalTarget(null)}
        onCreatedVendor={(created) => {
          setVendors((prev) => [...prev, created]);
          if (vendorModalTarget === "project") setVendorId(created.id);
          else if (vendorModalTarget === "editProject") setEditProjVendorId(created.id);
          else if (vendorModalTarget === "acquisition") setAcqVendorId(created.id);
        }}
        onToast={onToast}
      />

      {/* Toolbar */}
      <div className="card-surface rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <div className="w-10 h-10 rounded-xl accent-bg flex items-center justify-center">
            <FolderKanban className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-base font-extrabold">
              {isAr
                ? "إدارة المشاريع ومراكز التكلفة وعقود الاستحواذ"
                : "Projects, Acquisition Cycles & Harvest Controls"}
            </h2>
            <p className="text-xs text-slate-500">
              {isAr
                ? "ربط ملاك المشاريع، متابعة الموازنات، عقود الاستحواذ المتكررة، وسداد دفعات الملاك."
                : "Link project owners, track budgets vs. actuals, recurring acquisition cycles, and batch owner payments."}
            </p>
          </div>
        </div>

        {!readOnly && (
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <button
              type="button"
              onClick={() => setDrawerMode("project")}
              className="px-3.5 py-2 rounded-xl accent-bg font-extrabold flex items-center gap-1.5 shadow-sm"
            >
              <Plus className="w-4 h-4" />
              <span>{isAr ? "مشروع جديد" : "New Project"}</span>
            </button>
            <button
              type="button"
              onClick={openCreateAcquisition}
              className="px-3.5 py-2 rounded-xl border border-indigo-600/40 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-50 dark:hover:bg-indigo-950/30 font-extrabold flex items-center gap-1.5"
            >
              <Briefcase className="w-3.5 h-3.5" />
              <span>{isAr ? "عقد استحواذ / إيجار" : "Acquisition Contract"}</span>
            </button>
            <button
              type="button"
              onClick={() => setDrawerMode("subproject")}
              className="px-3.5 py-2 rounded-xl border border-emerald-600/40 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-50 dark:hover:bg-emerald-950/30 font-bold flex items-center gap-1.5"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>{isAr ? "قطاع فرعي" : "Sub-Project"}</span>
            </button>
            <button
              type="button"
              onClick={() => setDrawerMode("harvest")}
              className="px-3.5 py-2 rounded-xl border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 font-bold flex items-center gap-1.5"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>
                {isHarvest
                  ? isAr
                    ? "قطفة جديدة"
                    : "New Harvest"
                  : isAr
                    ? "دورة / دفعة جديدة"
                    : "New Batch / Cycle"}
              </span>
            </button>
          </div>
        )}
      </div>

      {/* Archive / Active Filter Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 p-2 rounded-xl bg-slate-100/70 dark:bg-slate-800/50">
        <div className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300">
          <span className="font-bold">{isAr ? "إجمالي المشاريع:" : "Total Projects:"}</span>
          <span className="font-mono font-black">{rawList.length}</span>
          <span className="text-[10px] text-slate-400">
            ({isAr ? "النشطة" : "Active"}: {rawList.filter((p) => p.isActive !== false).length} •{" "}
            {isAr ? "المؤرشفة" : "Archived"}: {rawList.filter((p) => p.isActive === false).length})
          </span>
        </div>
        <button
          type="button"
          onClick={() => setShowArchivedProjects((p) => !p)}
          className={`px-3 py-1.5 rounded-xl border text-xs font-extrabold transition ${showArchivedProjects
            ? "bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-300 dark:border-amber-700"
            : "bg-slate-200/50 dark:bg-slate-700/50 text-slate-700 dark:text-slate-300 border-slate-300 dark:border-slate-600"
            }`}
        >
          {showArchivedProjects
            ? isAr
              ? "إخفاء المشاريع المؤرشفة"
              : "Hide Archived Projects"
            : isAr
              ? "إظهار المشاريع المؤرشفة"
              : "Show Archived Projects"}
        </button>
      </div>

      {/* Full-Width Project Cards with Budget Meters, Owner Vendor & Lock Switches */}
      {displayList.length === 0 ? (
        <EmptyState
          title="لا توجد مشاريع مضافة"
          description={
            isHarvest
              ? "أضف مشروعك الزراعي الأول لبدء تتبع القطفات والموازنة والعمليات."
              : "أضف مشروعك أو فرعك التجاري الأول لبدء تتبع الدورات والموازنة والعمليات."
          }
          actionLabel={!readOnly ? "إضافة مشروع جديد" : undefined}
          onAction={!readOnly ? () => setDrawerMode("project") : undefined}
        />
      ) : (
        <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
          {displayList.map((proj, __idx0) => {
            const pct = Math.min(100, Math.max(0, proj.metrics.utilizationPct));
            const isArchived = proj.isActive === false;
            return (
              <div
                key={proj.id}
                className={`card-surface rounded-2xl p-5 space-y-4 text-xs transition ${isArchived
                  ? "border-amber-300/60 bg-amber-50/15 dark:bg-amber-950/10 dark:border-amber-800/40 opacity-80"
                  : ""
                  }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2.5">
                    <div className="w-9 h-9 rounded-xl accent-badge flex items-center justify-center">
                      <FolderKanban className="w-4 h-4" />
                    </div>
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="font-mono font-bold text-[11px] px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800">
                          {proj.code}
                        </span>
                        <h3 className="font-extrabold text-base">{proj.nameAr}</h3>
                        {isArchived && (
                          <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-200">
                            مؤرشف
                          </span>
                        )}
                      </div>
                      <p className="text-slate-500">{proj.notes}</p>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    {proj.ownerVendor && (
                      <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-indigo-50 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300 font-bold">
                        <Store className="w-3 h-3" />
                        <span>المالك: {proj.ownerVendor.nameAr}</span>
                      </span>
                    )}
                    {proj.metrics.isOverBudget && (
                      <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-rose-100 text-rose-800 font-extrabold">
                        <AlertTriangle className="w-3.5 h-3.5" />
                        <span>تجاوز الموازنة!</span>
                      </span>
                    )}
                    <span className="px-2.5 py-1 rounded-full accent-badge font-bold">{proj.status}</span>
                    {!readOnly && canEditRecords && !isArchived && (
                      <button
                        type="button"
                        onClick={() => openEditProjectDrawer(proj)}
                        className="px-2.5 py-1 rounded-lg border border-slate-300 dark:border-slate-700 hover:border-emerald-500 font-bold inline-flex items-center gap-1"
                      >
                        <Edit3 className="w-3 h-3" />
                        <span>تعديل</span>
                      </button>
                    )}
                    {!readOnly && (
                      <ActionOverflowMenu
                        size="xs"
                        align="end"
                        label="خيارات المشروع"
                        items={[
                          {
                            id: "archive",
                            label: isArchived ? "استعادة المشروع" : "أرشفة المشروع",
                            icon: isArchived ? <RotateCcw className="w-3.5 h-3.5" /> : <Archive className="w-3.5 h-3.5" />,
                            tone: isArchived ? "default" : "warning",
                            onClick: () =>
                              isArchived ? handleRestoreProject(proj) : handleArchiveProject(proj),
                          },
                          {
                            id: "delete",
                            label: isArchived ? "حذف نهائي" : "حذف المشروع",
                            icon: <Trash2 className="w-3.5 h-3.5" />,
                            tone: "danger",
                            dividerBefore: true,
                            confirmTitle: `حذف المشروع (${proj.nameAr})`,
                            confirmMessage:
                              "في حال وجود حركات أو قيود أو دورات مرتبطة سيتم أرشفته آلياً حفاظاً على التاريخ المالي.",
                            onClick: () => handleDeleteProject(proj, true),
                          },
                        ]}
                      />
                    )}
                  </div>
                </div>

                {/* Budget Envelope Meter */}
                <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 space-y-2 tabular-nums">
                  <div className="flex flex-wrap justify-between gap-2 font-bold">
                    <span>الموازنة: {fmtNum(proj.budgetTotal)} YER</span>
                    <span>المنصرف الفعلي: {fmtNum(proj.metrics.actualCost)} YER</span>
                    <span>الإيرادات: {fmtNum(proj.metrics.revenue)} YER</span>
                    <span className={proj.metrics.netProfit >= 0 ? "text-emerald-600" : "text-rose-600"}>
                      صافي الربح: {fmtNum(proj.metrics.netProfit)} YER
                    </span>
                  </div>
                  <div className="w-full h-2.5 rounded-full bg-slate-200 dark:bg-slate-700 overflow-hidden">
                    <div
                      className={`h-full transition-all ${proj.metrics.isOverBudget
                        ? "bg-rose-600"
                        : pct > 80
                          ? "bg-amber-500"
                          : "bg-emerald-600"
                        }`}
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                  <div className="flex justify-between text-[11px] text-slate-500">
                    <span>نسبة استهلاك الموازنة: {proj.metrics.utilizationPct.toFixed(1)}%</span>
                    <span>المتبقي من الموازنة: {fmtNum(proj.metrics.variance)} YER</span>
                  </div>
                </div>

                {/* Sub-Projects / Cost Centers Section */}
                <div className="rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-900/40 p-3.5 space-y-3">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <FolderKanban className="w-4 h-4 text-emerald-600" />
                      <span className="font-bold text-xs text-slate-700 dark:text-slate-300">
                        {isAr ? "المشاريع والقطاعات الفرعية (Cost Centers)" : "Sub-Projects / Cost Centers"}
                      </span>
                      <span className="text-[10px] px-2 py-0.5 rounded-full bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 font-mono font-bold">
                        {proj.subProjects.length}
                      </span>
                    </div>
                    {canEditRecords && !readOnly && (
                      <button
                        type="button"
                        onClick={() => openCreateSubProjectDrawer(proj)}
                        className="inline-flex items-center gap-1 text-[11px] font-bold text-emerald-600 hover:text-emerald-700 bg-emerald-50 dark:bg-emerald-950/40 hover:bg-emerald-100 px-2.5 py-1 rounded-lg border border-emerald-200 dark:border-emerald-800 transition"
                      >
                        <Plus className="w-3 h-3" />
                        <span>{isAr ? "+ إضافة قطاع فرعي" : "+ Add Sub-Project"}</span>
                      </button>
                    )}
                  </div>

                  {proj.subProjects.length === 0 ? (
                    <div className="text-center py-3 text-xs text-slate-400">
                      {isAr ? "لا توجد قطاعات فرعية مرتبطة بهذا المشروع حالياً" : "No sub-projects configured for this project yet"}
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2.5">
                      {proj.subProjects.map((sp) => {
                        const spSpend = sp.actualSpend || 0;
                        const spBudget = sp.budget || 0;
                        const spPct = spBudget > 0 ? Math.min(100, Math.round((spSpend / spBudget) * 100)) : 0;
                        const isOver = spSpend > spBudget && spBudget > 0;
                        return (
                          <div
                            key={sp.id}
                            className="p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-800/80 shadow-sm flex flex-col justify-between gap-2 transition hover:border-slate-300 dark:hover:border-slate-700"
                          >
                            <div className="flex items-start justify-between gap-2">
                              <div>
                                <div className="flex items-center gap-1.5">
                                  <span className="font-mono text-[10px] font-bold px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-700 text-slate-600 dark:text-slate-300">
                                    {sp.code}
                                  </span>
                                  <span
                                    className={`text-[9px] font-bold px-1.5 py-0.2 rounded-full ${sp.status === "COMPLETED"
                                      ? "bg-blue-100 text-blue-700 dark:bg-blue-950/50 dark:text-blue-300"
                                      : sp.status === "PAUSED"
                                        ? "bg-amber-100 text-amber-700 dark:bg-amber-950/50 dark:text-amber-300"
                                        : "bg-emerald-100 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300"
                                      }`}
                                  >
                                    {sp.status === "COMPLETED" ? "مكتمل" : sp.status === "PAUSED" ? "موقوف" : "نشط"}
                                  </span>
                                </div>
                                <div className="font-bold text-xs mt-1 text-slate-800 dark:text-slate-100">
                                  {sp.nameAr}
                                </div>
                                {sp.nameEn && sp.nameEn !== sp.nameAr && (
                                  <div className="text-[10px] text-slate-400 font-sans">{sp.nameEn}</div>
                                )}
                              </div>
                              {canEditRecords && !readOnly && (
                                <button
                                  type="button"
                                  onClick={() => openEditSubProjectDrawer(sp, proj.id)}
                                  className="inline-flex items-center gap-1 text-[11px] font-bold text-slate-600 hover:text-emerald-600 bg-slate-100 hover:bg-emerald-50 dark:bg-slate-700/60 dark:hover:bg-emerald-950/40 px-2 py-1 rounded-lg border border-slate-200 dark:border-slate-700 transition"
                                  title="تعديل القطاع الفرعي"
                                >
                                  <Edit3 className="w-3 h-3" />
                                  <span>تعديل</span>
                                </button>
                              )}
                            </div>

                            {/* Live Budget Progress Bar */}
                            <div className="space-y-1 pt-1 border-t border-slate-100 dark:border-slate-700/60 text-[10px]">
                              <div className="flex justify-between items-center font-semibold">
                                <span className="text-slate-500">الموازنة:</span>
                                <span className="font-mono tabular-nums text-slate-700 dark:text-slate-200">
                                  {fmtNum(spBudget)} YER
                                </span>
                              </div>
                              <div className="flex justify-between items-center font-semibold">
                                <span className="text-slate-500">المنصرف الفعلي:</span>
                                <span className={`font-mono tabular-nums font-bold ${isOver ? "text-rose-600" : "text-slate-700 dark:text-slate-200"}`}>
                                  {fmtNum(spSpend)} YER
                                </span>
                              </div>
                              <div className="w-full h-1.5 rounded-full bg-slate-100 dark:bg-slate-700 overflow-hidden">
                                <div
                                  className={`h-full transition-all ${isOver ? "bg-rose-500" : spPct > 80 ? "bg-amber-500" : "bg-emerald-500"
                                    }`}
                                  style={{ width: `${Math.min(100, spPct)}%` }}
                                />
                              </div>
                              <div className="flex justify-between text-[9px] text-slate-400">
                                <span>{spPct}% استهلاك</span>
                                <span>المتبقي: {fmtNum(sp.remainingBudget ?? (spBudget - spSpend))} YER</span>
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                {/* Harvest / Operational Cycles with Lock Switches */}
                <div>
                  <div className="font-bold text-slate-500 mb-1.5">
                    {isHarvest
                      ? "دورات الحصاد والقطفات (إغلاق الفترة المحاسبية):"
                      : "الدورات والفترات التشغيلية (إغلاق الفترة المحاسبية):"}
                  </div>
                  {proj.harvestCycles.length > 0 && (
                    <div className="md:hidden mb-2">
                      <select id={`${formUid}-f36-${__idx0}`} name={`select_field_36_${__idx0}`}
                        data-testid={`project-cycles-select-${proj.id}`}
                        aria-label={`${isHarvest ? "دورات الحصاد" : "الدورات التشغيلية"} لمشروع ${proj.name}`}
                        disabled={readOnly || !canLock}
                        value=""
                        onChange={async (e) => {
                          const cycleName = e.target.value;
                          if (!cycleName || readOnly || !canLock) return;
                          await onTogglePeriodLock(`${proj.id}::${cycleName}`);
                          await loadPortfolioData();
                        }}
                        className="w-full min-h-[44px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-bold text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-emerald-500/40 disabled:opacity-65"
                      >
                        <option value="">
                          {readOnly || !canLock
                            ? isHarvest
                              ? "استعراض دورات الحصاد..."
                              : "استعراض الدورات التشغيلية..."
                            : isHarvest
                              ? "اختر دورة حصاد لتبديل الإقفال/الفتح..."
                              : "اختر دورة تشغيلية لتبديل الإقفال/الفتح..."}
                        </option>
                        {proj.harvestCycles.map((hc) => (
                          <option key={hc.id} value={hc.name}>
                            {`${hc.isLocked ? "🔒 مغلقة" : "🔓 مفتوحة"} — ${hc.name}`}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                  <div className="hidden md:flex flex-wrap gap-2">
                    {proj.harvestCycles.map((hc) => (
                      <button
                        key={hc.id}
                        type="button"
                        disabled={readOnly || !canLock}
                        title={
                          readOnly || !canLock
                            ? isHarvest
                              ? "صلاحية إقفال القطفة مقيدة"
                              : "صلاحية إقفال الفترة مقيدة"
                            : undefined
                        }
                        onClick={async () => {
                          if (readOnly || !canLock) return;
                          await onTogglePeriodLock(`${proj.id}::${hc.name}`);
                          await loadPortfolioData();
                        }}
                        className={`px-3 py-1.5 rounded-xl border font-bold flex items-center gap-1.5 transition disabled:opacity-65 ${hc.isLocked
                          ? "border-rose-300 bg-rose-50 text-rose-700"
                          : "border-emerald-300 bg-emerald-50/70 text-emerald-800"
                          }`}
                      >
                        {hc.isLocked ? <Lock className="w-3.5 h-3.5" /> : <Unlock className="w-3.5 h-3.5" />}
                        <span>{hc.name}</span>
                        <span className="text-[10px] opacity-75">{hc.isLocked ? "مغلقة" : "مفتوحة"}</span>
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Project Acquisitions & Owner Batch-Payment Engine */}
      <div className="card-surface rounded-2xl p-5 space-y-4 overflow-x-auto">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 dark:border-slate-700 pb-3">
          <div>
            <h3 className="text-sm font-extrabold flex items-center gap-2">
              <Briefcase className="w-4 h-4 text-indigo-600" />
              <span>عقود الاستحواذ المتكررة وسداد مستحقات ملاك المشاريع (Acquisitions &amp; Owner Payouts)</span>
            </h3>
            <p className="text-xs text-slate-500">
              توثيق عقود الاستثمار / الإيجار طويل الأجل لكل فترة، توليد فواتير الالتزام الآلية (2111xx)، وسداد الدفعات من الخزينة
            </p>
          </div>
          {!readOnly && (
            <button
              type="button"
              onClick={openCreateAcquisition}
              className="px-3.5 py-2 rounded-xl accent-bg text-xs font-extrabold inline-flex items-center gap-1.5"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>إضافة عقد / فترة استحواذ</span>
            </button>
          )}
        </div>

        {acquisitions.length === 0 ? (
          <EmptyState
            title="لا توجد عقود استحواذ مشاريع مسجلة"
            description="أضف عقد استحواذ أو إيجار لمشروع مربوط بمالكه لتوليد فواتير الالتزام وجدولة السداد."
            actionLabel={!readOnly ? "إضافة عقد استحواذ" : undefined}
            onAction={!readOnly ? openCreateAcquisition : undefined}
          />
        ) : (
          <table className="w-full text-xs text-right border-collapse">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-700 bg-slate-100/80 dark:bg-slate-800/60">
                <th className="p-2.5">العقد / الدورة</th>
                <th className="p-2.5">المشروع</th>
                <th className="p-2.5">المالك (المورد)</th>
                <th className="p-2.5">الفترة التعاقدية</th>
                <th className="p-2.5">قيمة العقد</th>
                <th className="p-2.5">المفوتر / المسدد</th>
                <th className="p-2.5">الحالة</th>
                <th className="p-2.5 no-print">إجراءات</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-700">
              {acquisitions.map((ac) => {
                const remaining = Math.max(0, ac.contractAmount - ac.totalPaid);
                return (
                  <tr key={ac.id}>
                    <td className="p-2.5 font-extrabold">{ac.cycleTitle}</td>
                    <td className="p-2.5">
                      <span className="font-mono text-[10px] text-slate-400 me-1">{ac.project.code}</span>
                      <span>{ac.project.nameAr}</span>
                    </td>
                    <td className="p-2.5 font-bold text-indigo-700 dark:text-indigo-300">
                      {ac.project.ownerVendor?.nameAr || "— غير مربوط بمالك"}
                    </td>
                    <td className="p-2.5 font-mono text-[11px]">
                      {ac.startDate} → {ac.endDate}
                    </td>
                    <td className="p-2.5 font-extrabold tabular-nums">
                      {fmtNum(ac.contractAmount)} {ac.currency}
                    </td>
                    <td className="p-2.5 tabular-nums">
                      <div className="text-slate-600 dark:text-slate-300">
                        فواتير: {fmtNum(ac.totalBilled)}
                      </div>
                      <div className="text-emerald-600 font-bold">
                        مسدد: {fmtNum(ac.totalPaid)} | متبقي: {fmtNum(remaining)}
                      </div>
                    </td>
                    <td className="p-2.5">
                      <span className="px-2 py-0.5 rounded-full accent-badge font-bold text-[10px]">
                        {ac.status}
                      </span>
                    </td>
                    <td className="p-2.5 no-print">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {!readOnly && canEditRecords && (
                          <button
                            type="button"
                            onClick={() => openEditAcquisition(ac)}
                            className="px-2 py-1 rounded-lg border border-slate-300 dark:border-slate-700 font-bold hover:border-emerald-500"
                          >
                            تعديل
                          </button>
                        )}
                        {!readOnly && canApprove && ac.totalBilled < ac.contractAmount && (
                          <button
                            type="button"
                            onClick={() => void handleGenerateAcquisitionBill(ac)}
                            className="px-2 py-1 rounded-lg bg-amber-100 text-amber-900 font-bold inline-flex items-center gap-1"
                          >
                            <FilePlus2 className="w-3 h-3" />
                            <span>توليد فاتورة</span>
                          </button>
                        )}
                        {!readOnly && ac.project.vendorId && (
                          <button
                            type="button"
                            onClick={() => openOwnerBatchPaymentDrawer(ac)}
                            className="px-2.5 py-1 rounded-lg accent-bg font-bold inline-flex items-center gap-1"
                          >
                            <Wallet className="w-3 h-3" />
                            <span>سداد المالك</span>
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      {/* Create Project Drawer */}
      <SlideOverDrawer
        open={drawerMode === "project" && !readOnly}
        onClose={() => setDrawerMode(null)}
        title={isAr ? "إضافة مشروع رئيسي / فرعي" : "Create Main / Sub Project"}
        subtitle={isAr ? "تعريف المشروع وربطه بمالكه وموازنته التقديرية" : "Define project, owner vendor & budget"}
      >
        <form onSubmit={handleCreateProject} className="space-y-3 text-xs">
          <SelectWithOther id={`${formUid}-f37`} name="selectwithother_field_37"
            value={type}
            onChange={setType}
            options={[
              { value: "مشروع رئيسي", label: "مشروع رئيسي (Main Project)" },
              { value: "مشروع فرعي", label: "مشروع فرعي (Sub Project)" },
            ]}
            otherOptionLabel="نوع مشروع مخصص"
            customPlaceholder="أدخل نوع المشروع المخصص..."
            className="w-full rounded-xl border border-slate-300 bg-transparent px-3 py-2"
          />
          {type === "مشروع فرعي" && (
            <select id={`${formUid}-f38`} name="select_field_38" aria-label="اختيار قيمة"
              value={parentProjectId}
              onChange={(e) => setParentProjectId(e.target.value)}
              className="w-full rounded-xl border border-slate-300 bg-transparent px-3 py-2"
            >
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          )}
          <input id={`${formUid}-f39`} name="input_field_39" aria-label="اسم المشروع *"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="اسم المشروع *"
            className="w-full rounded-xl border border-slate-300 bg-transparent px-3 py-2"
          />
          <div>
            <div className="flex items-center justify-between mb-1">
              <label htmlFor={`${formUid}-f1`} className="font-bold">مالك المشروع / المؤجر (مورد 2111xx)</label>
              <button
                type="button"
                onClick={() => setVendorModalTarget("project")}
                className="text-[11px] font-extrabold text-emerald-600 hover:underline inline-flex items-center gap-1"
              >
                <Plus className="w-3 h-3" />
                <span>مورد / مالك جديد</span>
              </button>
            </div>
            <select id={`${formUid}-f1`} name="select_field_1"
              value={vendorId}
              onChange={(e) => setVendorId(e.target.value)}
              className="w-full rounded-xl border border-slate-300 bg-transparent px-3 py-2"
            >
              <option value="">— بدون ربط مالك حالياً —</option>
              {vendors.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.code} — {v.nameAr}
                </option>
              ))}
            </select>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <input id={`${formUid}-f40`} name="number_field_40" aria-label="الموازنة (YER)"
              type="number"
              value={budgetTotal}
              onChange={(e) => setBudgetTotal(e.target.value)}
              placeholder="الموازنة (YER)"
              className="w-full rounded-xl border border-slate-300 bg-transparent px-3 py-2 tabular-nums"
            />
            <input id={`${formUid}-f41`} name="number_field_41" aria-label={isHarvest ? "عدد القطفات" : "عدد الدورات التشغيلية"}
              type="number"
              value={plannedHarvests}
              onChange={(e) => setPlannedHarvests(e.target.value)}
              min={1}
              max={20}
              placeholder={isHarvest ? "عدد القطفات" : "عدد الدورات التشغيلية"}
              className="w-full rounded-xl border border-slate-300 bg-transparent px-3 py-2 tabular-nums"
            />
          </div>
          <input id={`${formUid}-f42`} name="input_field_42" aria-label="ملاحظات المشروع"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="ملاحظات المشروع..."
            className="w-full rounded-xl border border-slate-300 bg-transparent px-3 py-2"
          />
          <button type="submit" className="w-full py-2.5 rounded-xl accent-bg font-extrabold">
            + حفظ المشروع
          </button>
        </form>
      </SlideOverDrawer>

      {/* Edit Project Drawer */}
      <SlideOverDrawer
        open={drawerMode === "editProject" && !readOnly && canEditRecords}
        onClose={() => setDrawerMode(null)}
        title="تعديل بيانات المشروع والمالك"
        subtitle="تحديث الاسم والموازنة وحالة المشروع والمورد المالك مع توثيق Audit Diff"
      >
        <form onSubmit={handleSaveEditProject} className="space-y-3 text-xs">
          <div>
            <label htmlFor={`${formUid}-f2`} className="block font-bold mb-1">اسم المشروع *</label>
            <input id={`${formUid}-f2`} name="input_field_2"
              value={editProjName}
              onChange={(e) => setEditProjName(e.target.value)}
              required
              className="w-full rounded-xl border border-slate-300 bg-transparent px-3 py-2"
            />
          </div>
          <div>
            <div className="flex items-center justify-between mb-1">
              <label htmlFor={`${formUid}-f3`} className="font-bold">مالك المشروع (المورد)</label>
              <button
                type="button"
                onClick={() => setVendorModalTarget("editProject")}
                className="text-[11px] font-extrabold text-emerald-600 hover:underline inline-flex items-center gap-1"
              >
                <Plus className="w-3 h-3" />
                <span>مورد جديد</span>
              </button>
            </div>
            <select id={`${formUid}-f3`} name="select_field_3"
              value={editProjVendorId}
              onChange={(e) => setEditProjVendorId(e.target.value)}
              className="w-full rounded-xl border border-slate-300 bg-transparent px-3 py-2"
            >
              <option value="">— غير مرتبط بمالك —</option>
              {vendors.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.code} — {v.nameAr}
                </option>
              ))}
            </select>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label htmlFor={`${formUid}-f4`} className="block font-bold mb-1">الموازنة التقديرية (YER)</label>
              <input id={`${formUid}-f4`} name="number_field_4"
                type="number"
                value={editProjBudget}
                onChange={(e) => setEditProjBudget(e.target.value)}
                className="w-full rounded-xl border border-slate-300 bg-transparent px-3 py-2 tabular-nums"
              />
            </div>
            <div>
              <label htmlFor={`${formUid}-f5`} className="block font-bold mb-1">الحالة</label>
              <SelectWithOther id={`${formUid}-f5`} name="selectwithother_field_5"
                value={editProjStatus}
                onChange={setEditProjStatus}
                options={[
                  { value: "ACTIVE", label: "ACTIVE (نشط)" },
                  { value: "PAUSED", label: "PAUSED (متوقف مؤقتاً)" },
                  { value: "COMPLETED", label: "COMPLETED (مكتمل)" },
                ]}
                otherOptionLabel="حالة مخصصة"
                customPlaceholder="أدخل حالة المشروع..."
                className="w-full rounded-xl border border-slate-300 bg-transparent px-3 py-2"
              />
            </div>
          </div>
          <input id={`${formUid}-f43`} name="input_field_43" aria-label="ملاحظات المشروع"
            value={editProjNotes}
            onChange={(e) => setEditProjNotes(e.target.value)}
            placeholder="ملاحظات المشروع..."
            className="w-full rounded-xl border border-slate-300 bg-transparent px-3 py-2"
          />
          <button type="submit" className="w-full py-2.5 rounded-xl accent-bg font-extrabold">
            حفظ تعديلات المشروع
          </button>
        </form>
      </SlideOverDrawer>

      {/* Create / Edit Acquisition Cycle Drawer */}
      <SlideOverDrawer
        open={drawerMode === "acquisition" && !readOnly}
        onClose={() => setDrawerMode(null)}
        title={editingAcqId ? "تعديل عقد استحواذ المشروع" : "إضافة عقد / دورة استحواذ مشروع"}
        subtitle="إبرام عقد الفترة وتوليد فاتورة التزام المالك آلياً"
      >
        <form onSubmit={handleSaveAcquisition} className="space-y-3 text-xs">
          {!editingAcqId && (
            <>
              <div>
                <label htmlFor={`${formUid}-f6`} className="block font-bold mb-1">المشروع *</label>
                <select id={`${formUid}-f6`} name="select_field_6"
                  value={acqProjectId}
                  onChange={(e) => setAcqProjectId(e.target.value)}
                  className="w-full rounded-xl border border-slate-300 bg-transparent px-3 py-2"
                >
                  {projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label htmlFor={`${formUid}-f7`} className="font-bold">مالك المشروع (المورد)</label>
                  <button
                    type="button"
                    onClick={() => setVendorModalTarget("acquisition")}
                    className="text-[11px] font-extrabold text-emerald-600 hover:underline inline-flex items-center gap-1"
                  >
                    <Plus className="w-3 h-3" />
                    <span>مورد / مالك جديد</span>
                  </button>
                </div>
                <select id={`${formUid}-f7`} name="select_field_7"
                  value={acqVendorId}
                  onChange={(e) => setAcqVendorId(e.target.value)}
                  className="w-full rounded-xl border border-slate-300 bg-transparent px-3 py-2"
                >
                  <option value="">الاعتماد على المالك المرتبط بالمشروع</option>
                  {vendors.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.code} — {v.nameAr}
                    </option>
                  ))}
                </select>
              </div>
            </>
          )}

          <div>
            <label htmlFor={`${formUid}-f8`} className="block font-bold mb-1">عنوان العقد / الفترة *</label>
            <input id={`${formUid}-f8`} name="text_field_8"
              type="text"
              required
              value={acqTitle}
              onChange={(e) => setAcqTitle(e.target.value)}
              placeholder="مثال: عقد استثمار موسم 2026-2027"
              className="w-full rounded-xl border border-slate-300 bg-transparent px-3 py-2"
            />
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <label htmlFor={`${formUid}-f9`} className="block font-bold mb-1">تاريخ البدء *</label>
              <input id={`${formUid}-f9`} name="date_field_9"
                type="date"
                value={acqStartDate}
                disabled={Boolean(editingAcqId) && !canEditDate}
                onChange={(e) => setAcqStartDate(e.target.value)}
                className="w-full rounded-xl border border-slate-300 bg-transparent px-3 py-2 disabled:opacity-60"
              />
            </div>
            <div>
              <label htmlFor={`${formUid}-f10`} className="block font-bold mb-1">تاريخ الانتهاء *</label>
              <input id={`${formUid}-f10`} name="date_field_10"
                type="date"
                value={acqEndDate}
                disabled={Boolean(editingAcqId) && !canEditDate}
                onChange={(e) => setAcqEndDate(e.target.value)}
                className="w-full rounded-xl border border-slate-300 bg-transparent px-3 py-2 disabled:opacity-60"
              />
            </div>
          </div>

          <div className="grid grid-cols-3 gap-2">
            <div className="col-span-2">
              <label htmlFor={`${formUid}-f11`} className="block font-bold mb-1">قيمة التعاقد *</label>
              <input id={`${formUid}-f11`} name="number_field_11"
                type="number"
                min={1}
                value={acqAmount}
                onChange={(e) => setAcqAmount(e.target.value)}
                className="w-full rounded-xl border border-slate-300 bg-transparent px-3 py-2 tabular-nums"
              />
            </div>
            <div>
              <label htmlFor={`${formUid}-f12`} className="block font-bold mb-1">العملة</label>
              <select id={`${formUid}-f12`} name="select_field_12"
                value={acqCurrency}
                onChange={(e) => setAcqCurrency(e.target.value)}
                className="w-full rounded-xl border border-slate-300 bg-transparent px-3 py-2"
              >
                <option value="YER">YER</option>
                <option value="SAR">SAR</option>
                <option value="USD">USD</option>
              </select>
            </div>
          </div>

          {!editingAcqId && (
            <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 space-y-2 border border-slate-200 dark:border-slate-700">
              <label className="inline-flex items-center gap-2 font-bold cursor-pointer">
                <input id={`${formUid}-f44`} name="checkbox_field_44"
                  type="checkbox"
                  checked={acqAutoBill}
                  onChange={(e) => setAcqAutoBill(e.target.checked)}
                  className="rounded border-slate-300 text-emerald-600 w-4 h-4"
                />
                <span>توليد فاتورة التزام المالك آلياً وترحيلها للـ GL</span>
              </label>
              {acqAutoBill && (
                <label className="inline-flex items-center gap-2 font-bold cursor-pointer block">
                  <input id={`${formUid}-f45`} name="checkbox_field_45"
                    type="checkbox"
                    checked={acqCapitalize}
                    onChange={(e) => setAcqCapitalize(e.target.checked)}
                    className="rounded border-slate-300 text-indigo-600 w-4 h-4"
                  />
                  <span>رسملة العقد كأصل مشروع (121100) بدلاً من تكلفة استئجار (512000)</span>
                </label>
              )}
            </div>
          )}

          {editingAcqId && (
            <div>
              <label htmlFor={`${formUid}-f13`} className="block font-bold mb-1">حالة العقد</label>
              <SelectWithOther id={`${formUid}-f13`} name="selectwithother_field_13"
                value={acqStatus}
                onChange={setAcqStatus}
                options={[
                  { value: "ACTIVE", label: "ACTIVE (نشط)" },
                  { value: "COMPLETED", label: "COMPLETED (منتهي)" },
                  { value: "CANCELLED", label: "CANCELLED (ملغى)" },
                ]}
                otherOptionLabel="حالة عقد مخصصة"
                customPlaceholder="أدخل حالة العقد..."
                className="w-full rounded-xl border border-slate-300 bg-transparent px-3 py-2"
              />
            </div>
          )}

          <input id={`${formUid}-f46`} name="text_field_46" aria-label="شروط وملاحظات التعاقد"
            type="text"
            value={acqNotes}
            onChange={(e) => setAcqNotes(e.target.value)}
            placeholder="شروط وملاحظات التعاقد..."
            className="w-full rounded-xl border border-slate-300 bg-transparent px-3 py-2"
          />
          <button type="submit" className="w-full py-2.5 rounded-xl accent-bg font-extrabold">
            {editingAcqId ? "حفظ تعديلات العقد" : "+ اعتماد عقد الاستحواذ"}
          </button>
        </form>
      </SlideOverDrawer>

      {/* Owner Batch Payment Drawer */}
      <SlideOverDrawer
        open={drawerMode === "batchPayment" && Boolean(payCycle) && !readOnly}
        onClose={() => setDrawerMode(null)}
        title="سداد دفعة لمالك المشروع (Owner Batch Payment)"
        subtitle={payCycle ? `${payCycle.project.nameAr} — ${payCycle.cycleTitle}` : ""}
      >
        {payCycle && (
          <form onSubmit={handleOwnerBatchPayment} className="space-y-3 text-xs">
            <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 space-y-1">
              <div className="font-bold">
                المالك: {payCycle.project.ownerVendor?.nameAr || "—"}
              </div>
              <div className="text-slate-500 tabular-nums">
                قيمة العقد: {fmtNum(payCycle.contractAmount)} {payCycle.currency} • المسدد:{" "}
                {fmtNum(payCycle.totalPaid)}
              </div>
            </div>

            <div>
              <label htmlFor={`${formUid}-f14`} className="block font-bold mb-1">الخزينة / البنك / المحفظة المسدد منها *</label>
              <select id={`${formUid}-f14`} name="select_field_14"
                value={payTreasuryId}
                onChange={(e) => setPayTreasuryId(e.target.value)}
                className="w-full rounded-xl border border-slate-300 bg-transparent px-3 py-2"
              >
                {treasuryAccounts.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.nameAr || t.name} ({fmtNum(t.balanceYER)} YER)
                  </option>
                ))}
              </select>
            </div>

            {payCycle.vendorBills.length > 0 && (
              <div>
                <label htmlFor={`${formUid}-f15`} className="block font-bold mb-1">الفاتورة المرتبطة (اختياري)</label>
                <select id={`${formUid}-f15`} name="select_field_15"
                  value={payBillId}
                  onChange={(e) => setPayBillId(e.target.value)}
                  className="w-full rounded-xl border border-slate-300 bg-transparent px-3 py-2"
                >
                  <option value="">دفعة عامة على حساب المالك</option>
                  {payCycle.vendorBills.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.billNumber} (متبقي: {fmtNum(b.balanceDue)})
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div className="grid grid-cols-2 gap-2">
              <div>
                <label htmlFor={`${formUid}-f16`} className="block font-bold mb-1">مبلغ الدفعة ({payCycle.currency}) *</label>
                <input id={`${formUid}-f16`} name="number_field_16"
                  type="number"
                  min={1}
                  step="0.01"
                  value={payAmount}
                  onChange={(e) => setPayAmount(e.target.value)}
                  className="w-full rounded-xl border border-slate-300 bg-transparent px-3 py-2 tabular-nums"
                />
              </div>
              <div>
                <label htmlFor={`${formUid}-f17`} className="block font-bold mb-1">رسوم التحويل (531200)</label>
                <input id={`${formUid}-f17`} name="number_field_17"
                  type="number"
                  min={0}
                  step="0.01"
                  value={payFee}
                  onChange={(e) => setPayFee(e.target.value)}
                  className="w-full rounded-xl border border-slate-300 bg-transparent px-3 py-2 tabular-nums"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div>
                <label htmlFor={`${formUid}-f18`} className="block font-bold mb-1">تاريخ السداد</label>
                <input id={`${formUid}-f18`} name="date_field_18"
                  type="date"
                  value={payDate}
                  disabled={!canEditDate}
                  onChange={(e) => setPayDate(e.target.value)}
                  className="w-full rounded-xl border border-slate-300 bg-transparent px-3 py-2 disabled:opacity-60"
                />
              </div>
              <div>
                <label htmlFor={`${formUid}-f19`} className="block font-bold mb-1">مرجع التحويل / الشيك</label>
                <input id={`${formUid}-f19`} name="text_field_19"
                  type="text"
                  value={payRef}
                  onChange={(e) => setPayRef(e.target.value)}
                  placeholder="REF-001"
                  className="w-full rounded-xl border border-slate-300 bg-transparent px-3 py-2 font-mono"
                />
              </div>
            </div>

            <input id={`${formUid}-f47`} name="text_field_47" aria-label="بيان الدفعة"
              type="text"
              value={payNotes}
              onChange={(e) => setPayNotes(e.target.value)}
              placeholder="بيان الدفعة..."
              className="w-full rounded-xl border border-slate-300 bg-transparent px-3 py-2"
            />
            <button type="submit" className="w-full py-2.5 rounded-xl accent-bg font-extrabold">
              اعتماد سند سداد المالك وترحيل القيد
            </button>
          </form>
        )}
      </SlideOverDrawer>

      {/* Create Sub-Project Drawer */}
      <SlideOverDrawer
        open={drawerMode === "subproject" && !readOnly}
        onClose={() => setDrawerMode(null)}
        title={isAr ? "إضافة قطاع فرعي (Sub-Project Cost Center)" : "Add Sub-Project / Cost Center"}
        subtitle={isAr ? "ربط مركز تكلفة فرعي بمشروع رئيسي وتحديد الموازنة" : "Link cost center to project with budget"}
      >
        <form onSubmit={handleAddSubProject} className="space-y-3 text-xs">
          <div>
            <label htmlFor={`${formUid}-f20`} className="block font-bold mb-1">المشروع الرئيسي التابع له *</label>
            <select id={`${formUid}-f20`} name="select_field_20"
              value={subTargetProjectId}
              onChange={(e) => setSubTargetProjectId(e.target.value)}
              className="w-full rounded-xl border border-slate-300 bg-transparent px-3 py-2"
            >
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.nameAr || p.name}
                </option>
              ))}
            </select>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label htmlFor={`${formUid}-f21`} className="block font-bold mb-1">كود القطاع الفرعي (اختياري)</label>
              <input id={`${formUid}-f21`} name="input_field_21"
                value={subCode}
                onChange={(e) => setSubCode(e.target.value)}
                placeholder="تلقائي SUB-XX"
                className="w-full rounded-xl border border-slate-300 bg-transparent px-3 py-2 font-mono uppercase"
              />
            </div>
            <div>
              <label htmlFor={`${formUid}-f22`} className="block font-bold mb-1">حالة القطاع</label>
              <SelectWithOther id={`${formUid}-f22`} name="selectwithother_field_22"
                value={subStatus}
                onChange={setSubStatus}
                options={[
                  { value: "ACTIVE", label: "نشط (ACTIVE)" },
                  { value: "PAUSED", label: "موقوف مؤقتاً (PAUSED)" },
                  { value: "COMPLETED", label: "مكتمل (COMPLETED)" },
                ]}
                otherOptionLabel="حالة قطاع مخصصة"
                customPlaceholder="أدخل حالة القطاع..."
                className="w-full rounded-xl border border-slate-300 bg-transparent px-3 py-2"
              />
            </div>
          </div>
          <div>
            <label htmlFor={`${formUid}-f23`} className="block font-bold mb-1">اسم القطاع بالعربية *</label>
            <input id={`${formUid}-f23`} name="input_field_23"
              required
              value={subNameAr}
              onChange={(e) => setSubNameAr(e.target.value)}
              placeholder="مثال: قطاع C - البئر الشمالية"
              className="w-full rounded-xl border border-slate-300 bg-transparent px-3 py-2"
            />
          </div>
          <div>
            <label htmlFor={`${formUid}-f24`} className="block font-bold mb-1">اسم القطاع بالإنجليزية (اختياري)</label>
            <input id={`${formUid}-f24`} name="input_field_24"
              value={subNameEn}
              onChange={(e) => setSubNameEn(e.target.value)}
              placeholder="e.g. Sector C - North Well"
              className="w-full rounded-xl border border-slate-300 bg-transparent px-3 py-2 font-sans"
            />
          </div>
          <div>
            <label htmlFor={`${formUid}-f25`} className="block font-bold mb-1">موازنة القطاع التقديرية (YER) *</label>
            <input id={`${formUid}-f25`} name="number_field_25"
              type="number"
              min={0}
              step="1"
              value={subBudget}
              onChange={(e) => setSubBudget(e.target.value)}
              placeholder="250000"
              className="w-full rounded-xl border border-slate-300 bg-transparent px-3 py-2 tabular-nums"
            />
          </div>
          <div>
            <label htmlFor={`${formUid}-f26`} className="block font-bold mb-1">المقاول أو المورد المشرف (اختياري)</label>
            <select id={`${formUid}-f26`} name="select_field_26"
              value={subVendorId}
              onChange={(e) => setSubVendorId(e.target.value)}
              className="w-full rounded-xl border border-slate-300 bg-transparent px-3 py-2"
            >
              <option value="">بدون مقاول محدد</option>
              {vendors.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.nameAr} ({v.phone || v.code})
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor={`${formUid}-f27`} className="block font-bold mb-1">ملاحظات وبيانات القطاع</label>
            <textarea id={`${formUid}-f27`} name="textarea_field_27"
              rows={2}
              value={subNotes}
              onChange={(e) => setSubNotes(e.target.value)}
              placeholder="ملاحظات تشغيلية أو زراعية خاصة بهذا القطاع..."
              className="w-full rounded-xl border border-slate-300 bg-transparent px-3 py-2"
            />
          </div>
          <button type="submit" className="w-full py-2.5 rounded-xl accent-bg font-bold">
            + إنشاء القطاع الفرعي
          </button>
        </form>
      </SlideOverDrawer>

      {/* Edit Sub-Project Drawer */}
      <SlideOverDrawer
        open={drawerMode === "editSubproject" && !readOnly && canEditRecords}
        onClose={() => setDrawerMode(null)}
        title={isAr ? "تعديل القطاع الفرعي (Edit Sub-Project)" : "Edit Sub-Project"}
        subtitle={isAr ? "تحديث مركز التكلفة والموازنة والحالة مع توثيق التغييرات" : "Update cost center, budget and status with audit log"}
      >
        <form onSubmit={handleSaveEditSubProject} className="space-y-3 text-xs">
          <div>
            <label htmlFor={`${formUid}-f28`} className="block font-bold mb-1">المشروع الرئيسي التابع له *</label>
            <select id={`${formUid}-f28`} name="select_field_28"
              value={editSubProjectId}
              onChange={(e) => setEditSubProjectId(e.target.value)}
              className="w-full rounded-xl border border-slate-300 bg-transparent px-3 py-2"
            >
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.nameAr || p.name}
                </option>
              ))}
            </select>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label htmlFor={`${formUid}-f29`} className="block font-bold mb-1">كود القطاع</label>
              <input id={`${formUid}-f29`} name="input_field_29"
                value={editSubCode}
                onChange={(e) => setEditSubCode(e.target.value)}
                placeholder="SUB-01"
                className="w-full rounded-xl border border-slate-300 bg-transparent px-3 py-2 font-mono uppercase"
              />
            </div>
            <div>
              <label htmlFor={`${formUid}-f30`} className="block font-bold mb-1">الحالة</label>
              <SelectWithOther id={`${formUid}-f30`} name="selectwithother_field_30"
                value={editSubStatus}
                onChange={setEditSubStatus}
                options={[
                  { value: "ACTIVE", label: "نشط (ACTIVE)" },
                  { value: "PAUSED", label: "موقوف مؤقتاً (PAUSED)" },
                  { value: "COMPLETED", label: "مكتمل (COMPLETED)" },
                ]}
                otherOptionLabel="حالة قطاع مخصصة"
                customPlaceholder="أدخل حالة القطاع..."
                className="w-full rounded-xl border border-slate-300 bg-transparent px-3 py-2"
              />
            </div>
          </div>
          <div>
            <label htmlFor={`${formUid}-f31`} className="block font-bold mb-1">اسم القطاع بالعربية *</label>
            <input id={`${formUid}-f31`} name="input_field_31"
              required
              value={editSubNameAr}
              onChange={(e) => setEditSubNameAr(e.target.value)}
              placeholder="اسم القطاع"
              className="w-full rounded-xl border border-slate-300 bg-transparent px-3 py-2"
            />
          </div>
          <div>
            <label htmlFor={`${formUid}-f32`} className="block font-bold mb-1">اسم القطاع بالإنجليزية</label>
            <input id={`${formUid}-f32`} name="input_field_32"
              value={editSubNameEn}
              onChange={(e) => setEditSubNameEn(e.target.value)}
              placeholder="Sector Name in English"
              className="w-full rounded-xl border border-slate-300 bg-transparent px-3 py-2 font-sans"
            />
          </div>
          <div>
            <label htmlFor={`${formUid}-f33`} className="block font-bold mb-1">موازنة القطاع التقديرية (YER) *</label>
            <input id={`${formUid}-f33`} name="number_field_33"
              type="number"
              min={0}
              step="1"
              value={editSubBudget}
              onChange={(e) => setEditSubBudget(e.target.value)}
              className="w-full rounded-xl border border-slate-300 bg-transparent px-3 py-2 tabular-nums"
            />
          </div>
          <div>
            <label htmlFor={`${formUid}-f34`} className="block font-bold mb-1">المقاول أو المورد المشرف (اختياري)</label>
            <select id={`${formUid}-f34`} name="select_field_34"
              value={editSubVendorId}
              onChange={(e) => setEditSubVendorId(e.target.value)}
              className="w-full rounded-xl border border-slate-300 bg-transparent px-3 py-2"
            >
              <option value="">بدون مقاول محدد</option>
              {vendors.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.nameAr} ({v.phone || v.code})
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor={`${formUid}-f35`} className="block font-bold mb-1">ملاحظات وبيانات القطاع</label>
            <textarea id={`${formUid}-f35`} name="textarea_field_35"
              rows={2}
              value={editSubNotes}
              onChange={(e) => setEditSubNotes(e.target.value)}
              placeholder="ملاحظات..."
              className="w-full rounded-xl border border-slate-300 bg-transparent px-3 py-2"
            />
          </div>
          <div className="flex gap-2 pt-2">
            <button type="submit" className="flex-1 py-2.5 rounded-xl accent-bg font-bold">
              {isAr ? "حفظ تعديلات القطاع الفرعي" : "Save Changes"}
            </button>
            <button
              type="button"
              onClick={handleDeleteSubProject}
              className="px-3 py-2.5 rounded-xl border border-rose-200 dark:border-rose-900/60 bg-rose-50 dark:bg-rose-950/40 text-rose-600 dark:text-rose-400 font-bold hover:bg-rose-100 transition"
              title={isAr ? "حذف أو أرشفة القطاع الفرعي" : "Delete / Archive"}
            >
              {isAr ? "حذف / أرشفة" : "Delete"}
            </button>
          </div>
        </form>
      </SlideOverDrawer>

      <SlideOverDrawer
        open={drawerMode === "harvest" && !readOnly}
        onClose={() => setDrawerMode(null)}
        title={isHarvest ? "إضافة قطفة / مرشة جديدة" : "إضافة دورة / دفعة تشغيلية جديدة"}
        subtitle={
          isHarvest
            ? "إنشاء دورة حصاد جديدة ضمن المشروع المختار"
            : "إنشاء دورة تشغيلية أو دفعة جديدة ضمن المشروع أو الفرع المختار"
        }
      >
        <form onSubmit={handleCreateHarvest} className="space-y-3 text-xs">
          <select id={`${formUid}-f48`} name="select_field_48" aria-label="اختيار قيمة"
            value={harvestProjId}
            onChange={(e) => setHarvestProjId(e.target.value)}
            className="w-full rounded-xl border border-slate-300 bg-transparent px-3 py-2"
          >
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
          <input id={`${formUid}-f49`} name="input_field_49" aria-label={isHarvest ? "مثال: القطفة الرابعة - شتاء 2026" : "مثال: دورة التوريد الرابعة - 2026"}
            value={harvestName}
            onChange={(e) => setHarvestName(e.target.value)}
            placeholder={
              isHarvest
                ? "مثال: القطفة الرابعة - شتاء 2026"
                : "مثال: دورة التوريد الرابعة - 2026"
            }
            className="w-full rounded-xl border border-slate-300 bg-transparent px-3 py-2"
          />
          <button type="submit" className="w-full py-2.5 rounded-xl accent-bg font-bold">
            + إضافة {terms.cycleShort}
          </button>
        </form>
      </SlideOverDrawer>
    </section>
  );
}
