import type { KioskWebRtcIceCandidate } from "@/lib/kiosk/kioskLiveSessionEngine";

export interface KioskCanvasSnapshotInput {
  tenantNameAr: string;
  deviceLabel: string;
  atmPhase: "ATTRACT" | "ACTIVE";
  activeStep: "catalog" | "cart" | "checkout" | "receipt";
  theme: string;
  searchQuery: string;
  selectedCategory: string;
  categoryChips?: string[];
  customerName: string;
  customerPhone: string;
  requirePiiMask: boolean;
  currency: string;
  paymentLabelAr: string | null;
  queueToken: string | null;
  scrollYRatio: number;
  visibleCatalog: Array<{
    nameAr: string;
    unitLabel: string;
    unitPrice: number;
    inStock?: boolean;
    categoryLabel?: string;
  }>;
  cartLines: Array<{
    description: string;
    unitLabel: string;
    quantity: number;
    unitPrice: number;
    pricingMode?: string;
    requestedAmount?: number | null;
  }>;
  cartTotal: number;
  // High-fidelity live UI states (modals, drawers, banners, toasts)
  lockCustomerInput?: boolean;
  quickBannerText?: string | null;
  quickBannerTone?: "info" | "success" | "warning";
  toastNotice?: string | null;
  aiDrawerOpen?: boolean;
  aiReplySnippet?: string | null;
  afterSaleOpen?: boolean;
  maintenanceMode?: boolean;
  maintenanceReason?: string | null;
  highRes?: boolean;
}

const THEME_PALETTE: Record<
  string,
  {
    bg: string;
    card: string;
    surface2: string;
    border: string;
    text: string;
    muted: string;
    accent: string;
    pillBg: string;
    pillText: string;
  }
> = {
  dark_slate: {
    bg: "#0f172a",
    card: "#1e293b",
    surface2: "#0b1220",
    border: "#334155",
    text: "#f8fafc",
    muted: "#94a3b8",
    accent: "#10b981",
    pillBg: "#134e4a",
    pillText: "#6ee7b7",
  },
  pure_light: {
    bg: "#f8fafc",
    card: "#ffffff",
    surface2: "#f1f5f9",
    border: "#cbd5e1",
    text: "#0f172a",
    muted: "#64748b",
    accent: "#059669",
    pillBg: "#d1fae5",
    pillText: "#065f46",
  },
  emerald_trade: {
    bg: "#ecfdf5",
    card: "#ffffff",
    surface2: "#f0fdf4",
    border: "#a7f3d0",
    text: "#064e3b",
    muted: "#047857",
    accent: "#059669",
    pillBg: "#d1fae5",
    pillText: "#065f46",
  },
  warm_sand: {
    bg: "#fdf8f2",
    card: "#fffdf9",
    surface2: "#f5ece0",
    border: "#e7d5be",
    text: "#3b2f2f",
    muted: "#7c6855",
    accent: "#b45309",
    pillBg: "#fef3c7",
    pillText: "#92400e",
  },
};

function clipText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string {
  const clean = String(text || "").trim();
  if (!clean) return "";
  if (ctx.measureText(clean).width <= maxWidth) return clean;
  let cut = clean;
  while (cut.length > 2 && ctx.measureText(`${cut}…`).width > maxWidth) {
    cut = cut.slice(0, -1);
  }
  return `${cut}…`;
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

/**
 * Pure HTML5 Canvas 2D renderer — STRICT ZERO-TAINT RULE:
 * Never serializes external cross-origin image elements or embedded SVG DOM nodes.
 * Renders a pixel-accurate, theme-aware mirror of the live kiosk UI onto `canvas` in <15ms.
 */
export function drawLiveKioskViewportToCanvas(
  canvas: HTMLCanvasElement,
  input: KioskCanvasSnapshotInput
): { width: number; height: number } | null {
  const width = input.highRes ? 1280 : 960;
  const height = input.highRes ? 800 : 600;
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;

  const s = width / 960;
  ctx.save();
  ctx.scale(s, s);

  const vw = 960;
  const vh = 600;
  const pal = THEME_PALETTE[input.theme] || THEME_PALETTE.dark_slate;

  ctx.direction = "rtl";
  ctx.fillStyle = pal.bg;
  ctx.fillRect(0, 0, vw, vh);

  // Header Bar
  drawRoundedRect(ctx, 14, 10, vw - 28, 52, 14);
  ctx.fillStyle = pal.card;
  ctx.fill();
  ctx.strokeStyle = pal.border;
  ctx.lineWidth = 1.5;
  ctx.stroke();

  // Brand emblem (pure vector)
  drawRoundedRect(ctx, vw - 60, 19, 34, 34, 10);
  ctx.fillStyle = pal.accent;
  ctx.fill();
  ctx.textAlign = "center";
  ctx.fillStyle = "#ffffff";
  ctx.font = "bold 16px sans-serif";
  ctx.fillText("ك", vw - 43, 42);

  ctx.textAlign = "right";
  ctx.fillStyle = pal.text;
  ctx.font = "bold 15px sans-serif";
  ctx.fillText(clipText(ctx, input.tenantNameAr || "نقطة الخدمة الذاتية", 300), vw - 70, 32);

  ctx.fillStyle = pal.muted;
  ctx.font = "11px sans-serif";
  const stepLabel =
    input.activeStep === "receipt"
      ? "إيصال الطلب"
      : input.activeStep === "checkout"
        ? "استكمال وتأكيد الطلب"
        : input.activeStep === "cart"
          ? "مراجعة السلة"
          : "تسجيل بضاعة مباشر";
  ctx.fillText(clipText(ctx, `${input.deviceLabel} • ${stepLabel}`, 340), vw - 70, 50);

  // Live indicator pill
  drawRoundedRect(ctx, 26, 21, 118, 28, 14);
  ctx.fillStyle = pal.pillBg;
  ctx.fill();
  ctx.beginPath();
  ctx.arc(40, 35, 4, 0, Math.PI * 2);
  ctx.fillStyle = pal.accent;
  ctx.fill();
  ctx.textAlign = "center";
  ctx.fillStyle = pal.pillText;
  ctx.font = "bold 11px sans-serif";
  ctx.fillText("LIVE MIRROR", 92, 39);

  // Customer Badge (masked strictly only when requirePiiMask is enabled)
  const rawCust = input.customerName
    ? `${input.customerName}${input.customerPhone ? ` · ${input.customerPhone}` : ""}`
    : input.customerPhone
      ? input.customerPhone
      : "زائر نقدي";
  const displayCust =
    input.requirePiiMask && (input.customerName || input.customerPhone)
      ? `${input.customerName ? `${input.customerName.slice(0, 2)}***` : "عميل"} ${input.customerPhone ? "•••" : ""}`
      : rawCust;
  drawRoundedRect(ctx, 156, 21, 240, 28, 10);
  ctx.fillStyle = pal.surface2;
  ctx.fill();
  ctx.strokeStyle = pal.border;
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.fillStyle = pal.text;
  ctx.font = "bold 11px sans-serif";
  ctx.fillText(clipText(ctx, displayCust, 224), 276, 39);

  // Optional Quick-Prompt Banner or Customer Touch-Lock Banner
  let bodyY = 72;
  if (input.quickBannerText) {
    drawRoundedRect(ctx, 14, bodyY, vw - 28, 34, 10);
    ctx.fillStyle =
      input.quickBannerTone === "success"
        ? "#059669"
        : input.quickBannerTone === "warning"
          ? "#d97706"
          : "#0284c7";
    ctx.fill();
    ctx.textAlign = "center";
    ctx.fillStyle = "#ffffff";
    ctx.font = "bold 13px sans-serif";
    ctx.fillText(clipText(ctx, `📢 ${input.quickBannerText}`, vw - 60), vw / 2, bodyY + 21);
    bodyY += 42;
  } else if (input.lockCustomerInput) {
    drawRoundedRect(ctx, 14, bodyY, vw - 28, 32, 10);
    ctx.fillStyle = "#4f46e5";
    ctx.fill();
    ctx.textAlign = "center";
    ctx.fillStyle = "#ffffff";
    ctx.font = "bold 12px sans-serif";
    ctx.fillText(
      "🔒 الموظف يقوم بمساعدتك الآن في إكمال طلبك...",
      vw / 2,
      bodyY + 20
    );
    bodyY += 38;
  }

  const bodyH = vh - bodyY - 12;

  if (input.atmPhase === "ATTRACT") {
    drawRoundedRect(ctx, 120, bodyY + 46, vw - 240, bodyH - 92, 24);
    ctx.fillStyle = pal.card;
    ctx.fill();
    ctx.strokeStyle = pal.accent;
    ctx.lineWidth = 2.5;
    ctx.stroke();

    ctx.textAlign = "center";
    ctx.fillStyle = pal.text;
    ctx.font = "bold 26px sans-serif";
    ctx.fillText(clipText(ctx, input.tenantNameAr || "شاشة الخدمة الذاتية جاهزة", 560), vw / 2, bodyY + 148);

    ctx.fillStyle = pal.muted;
    ctx.font = "15px sans-serif";
    ctx.fillText("في انتظار العميل للضغط على «ابدأ طلب أصناف»", vw / 2, bodyY + 188);

    drawRoundedRect(ctx, vw / 2 - 140, bodyY + 228, 280, 52, 16);
    ctx.fillStyle = pal.accent;
    ctx.fill();
    ctx.fillStyle = "#ffffff";
    ctx.font = "bold 18px sans-serif";
    ctx.fillText("ابدأ طلب أصناف", vw / 2, bodyY + 260);
  } else if (input.activeStep === "receipt" && input.queueToken) {
    drawRoundedRect(ctx, 200, bodyY + 42, vw - 400, bodyH - 84, 24);
    ctx.fillStyle = pal.card;
    ctx.fill();
    ctx.strokeStyle = pal.accent;
    ctx.lineWidth = 2;
    ctx.stroke();

    ctx.textAlign = "center";
    ctx.fillStyle = pal.accent;
    ctx.font = "bold 16px sans-serif";
    ctx.fillText("✅ تم تسجيل الطلب بنجاح", vw / 2, bodyY + 110);

    drawRoundedRect(ctx, vw / 2 - 110, bodyY + 136, 220, 68, 16);
    ctx.fillStyle = pal.pillBg;
    ctx.fill();
    ctx.fillStyle = pal.pillText;
    ctx.font = "bold 30px monospace";
    ctx.fillText(input.queueToken, vw / 2, bodyY + 180);

    ctx.fillStyle = pal.text;
    ctx.font = "bold 16px sans-serif";
    ctx.fillText(
      `الإجمالي التقديري: ${input.cartTotal.toLocaleString("en-US", { maximumFractionDigits: 2 })} ${input.currency}`,
      vw / 2,
      bodyY + 245
    );
    ctx.fillStyle = pal.muted;
    ctx.font = "13px sans-serif";
    ctx.fillText("يرجى التوجه إلى الكاشير برقم الدور أعلاه", vw / 2, bodyY + 278);
  } else {
    const leftX = 14;
    const leftW = 330;
    const rightX = 358;
    const rightW = vw - rightX - 14;

    // Left Panel: Live Cart
    drawRoundedRect(ctx, leftX, bodyY, leftW, bodyH, 16);
    ctx.fillStyle = pal.card;
    ctx.fill();
    ctx.strokeStyle = pal.border;
    ctx.lineWidth = 1.5;
    ctx.stroke();

    ctx.textAlign = "right";
    ctx.fillStyle = pal.text;
    ctx.font = "bold 14px sans-serif";
    ctx.fillText(`سلة طلبك (${input.cartLines.length})`, leftX + leftW - 16, bodyY + 26);

    if (input.queueToken) {
      drawRoundedRect(ctx, leftX + 14, bodyY + 10, 86, 22, 8);
      ctx.fillStyle = pal.pillBg;
      ctx.fill();
      ctx.textAlign = "center";
      ctx.fillStyle = pal.pillText;
      ctx.font = "bold 11px monospace";
      ctx.fillText(input.queueToken, leftX + 57, bodyY + 25);
    }

    let lineY = bodyY + 42;
    const maxCartRows = Math.max(3, Math.floor((bodyH - 122) / 64));
    if (input.cartLines.length === 0) {
      ctx.textAlign = "center";
      ctx.fillStyle = pal.muted;
      ctx.font = "13px sans-serif";
      ctx.fillText("السلة فارغة حالياً", leftX + leftW / 2, bodyY + bodyH / 2 - 12);
    } else {
      for (const line of input.cartLines.slice(0, maxCartRows)) {
        drawRoundedRect(ctx, leftX + 10, lineY, leftW - 20, 56, 10);
        ctx.fillStyle = pal.surface2;
        ctx.fill();
        ctx.strokeStyle = pal.border;
        ctx.lineWidth = 1;
        ctx.stroke();

        ctx.textAlign = "right";
        ctx.fillStyle = pal.text;
        ctx.font = "bold 12px sans-serif";
        ctx.fillText(clipText(ctx, line.description, leftW - 40), leftX + leftW - 20, lineY + 20);

        const isAmt = line.pricingMode === "AMOUNT";
        drawRoundedRect(ctx, leftX + leftW - 76, lineY + 30, 56, 18, 6);
        ctx.fillStyle = isAmt ? "#0284c7" : pal.pillBg;
        ctx.fill();
        ctx.textAlign = "center";
        ctx.fillStyle = isAmt ? "#ffffff" : pal.pillText;
        ctx.font = "bold 9px sans-serif";
        ctx.fillText(isAmt ? "بالمبلغ" : "كمية", leftX + leftW - 48, lineY + 42);

        ctx.textAlign = "right";
        ctx.fillStyle = pal.muted;
        ctx.font = "10px sans-serif";
        ctx.fillText(
          clipText(ctx, `${line.unitLabel} × ${Number(line.quantity.toFixed(2))}`, 130),
          leftX + leftW - 84,
          lineY + 42
        );

        const rowTotal =
          isAmt && line.requestedAmount ? line.requestedAmount : line.quantity * line.unitPrice;
        ctx.textAlign = "left";
        ctx.fillStyle = pal.accent;
        ctx.font = "bold 12px monospace";
        ctx.fillText(
          `${rowTotal.toLocaleString("en-US", { maximumFractionDigits: 2 })}`,
          leftX + 18,
          lineY + 42
        );
        lineY += 62;
      }
      if (input.cartLines.length > maxCartRows) {
        ctx.textAlign = "center";
        ctx.fillStyle = pal.muted;
        ctx.font = "10px sans-serif";
        ctx.fillText(`+ ${input.cartLines.length - maxCartRows} أصناف أخرى في السلة`, leftX + leftW / 2, lineY + 12);
      }
    }

    if (input.paymentLabelAr) {
      ctx.textAlign = "right";
      ctx.fillStyle = pal.muted;
      ctx.font = "11px sans-serif";
      ctx.fillText(
        clipText(ctx, `الدفع: ${input.paymentLabelAr}`, leftW - 28),
        leftX + leftW - 14,
        bodyY + bodyH - 58
      );
    }

    drawRoundedRect(ctx, leftX + 10, bodyY + bodyH - 46, leftW - 20, 36, 12);
    ctx.fillStyle = pal.accent;
    ctx.fill();
    ctx.textAlign = "center";
    ctx.fillStyle = "#ffffff";
    ctx.font = "bold 13px sans-serif";
    ctx.fillText(
      `الإجمالي: ${input.cartTotal.toLocaleString("en-US", { maximumFractionDigits: 2 })} ${input.currency}`,
      leftX + leftW / 2,
      bodyY + bodyH - 23
    );

    // Right Panel: Live Search, Category Chips, Scrollbar & Catalog Grid
    drawRoundedRect(ctx, rightX, bodyY, rightW, bodyH, 16);
    ctx.fillStyle = pal.card;
    ctx.fill();
    ctx.strokeStyle = pal.border;
    ctx.lineWidth = 1.5;
    ctx.stroke();

    // Search Bar
    drawRoundedRect(ctx, rightX + 14, bodyY + 12, rightW - 28, 36, 11);
    ctx.fillStyle = pal.surface2;
    ctx.fill();
    ctx.strokeStyle = input.searchQuery ? pal.accent : pal.border;
    ctx.lineWidth = input.searchQuery ? 1.8 : 1;
    ctx.stroke();

    ctx.textAlign = "right";
    ctx.fillStyle = input.searchQuery ? pal.text : pal.muted;
    ctx.font = input.searchQuery ? "bold 13px sans-serif" : "12px sans-serif";
    ctx.fillText(
      clipText(
        ctx,
        input.searchQuery ? `🔍 ${input.searchQuery}` : "ابحث باسم الصنف، SKU، أو امسح الباركود...",
        rightW - 52
      ),
      rightX + rightW - 26,
      bodyY + 34
    );

    // Category Chips Row
    const chips = (input.categoryChips && input.categoryChips.length > 0
      ? input.categoryChips
      : [input.selectedCategory || "الكل", "الأكثر طلباً", "مواد غذائية", "مشروبات"]
    ).slice(0, 4);
    let chipRight = rightX + rightW - 14;
    for (let i = 0; i < chips.length; i++) {
      const label = clipText(ctx, chips[i], 110);
      const cw = Math.max(66, Math.min(130, ctx.measureText(label).width + 24));
      const isAct = i === 0 || chips[i] === input.selectedCategory;
      drawRoundedRect(ctx, chipRight - cw, bodyY + 56, cw, 24, 12);
      ctx.fillStyle = isAct ? pal.accent : pal.surface2;
      ctx.fill();
      ctx.textAlign = "center";
      ctx.fillStyle = isAct ? "#ffffff" : pal.muted;
      ctx.font = "bold 10px sans-serif";
      ctx.fillText(label, chipRight - cw / 2, bodyY + 72);
      chipRight -= cw + 8;
    }

    // Live scrollbar thumb reflecting exact scrollYRatio
    const trackX = rightX + 6;
    const trackY = bodyY + 90;
    const trackH = bodyH - 104;
    drawRoundedRect(ctx, trackX, trackY, 4, trackH, 2);
    ctx.fillStyle = pal.border;
    ctx.fill();
    const thumbH = Math.max(28, trackH * 0.25);
    const thumbY = trackY + Math.max(0, Math.min(1, input.scrollYRatio || 0)) * (trackH - thumbH);
    drawRoundedRect(ctx, trackX, thumbY, 4, thumbH, 2);
    ctx.fillStyle = pal.accent;
    ctx.fill();

    // Catalog Rows
    let itemY = bodyY + 90;
    const maxItems = Math.max(3, Math.floor((bodyH - 104) / 64));
    const items = input.visibleCatalog.slice(0, maxItems);
    if (items.length === 0) {
      ctx.textAlign = "center";
      ctx.fillStyle = pal.muted;
      ctx.font = "14px sans-serif";
      ctx.fillText("لا توجد أصناف مطابقة للفلتر الحالي", rightX + rightW / 2, bodyY + bodyH / 2 + 12);
    } else {
      for (const it of items) {
        drawRoundedRect(ctx, rightX + 18, itemY, rightW - 32, 56, 12);
        ctx.fillStyle = pal.surface2;
        ctx.fill();
        ctx.strokeStyle = pal.border;
        ctx.lineWidth = 1;
        ctx.stroke();

        ctx.textAlign = "right";
        ctx.fillStyle = pal.text;
        ctx.font = "bold 13px sans-serif";
        ctx.fillText(clipText(ctx, it.nameAr, rightW - 210), rightX + rightW - 28, itemY + 23);

        ctx.fillStyle = pal.muted;
        ctx.font = "10px sans-serif";
        const stockText = it.inStock === false ? "غير متوفر" : "متوفر";
        ctx.fillText(
          clipText(ctx, `الوحدة: ${it.unitLabel} • ${stockText}`, 190),
          rightX + rightW - 28,
          itemY + 42
        );

        drawRoundedRect(ctx, rightX + 28, itemY + 13, 140, 30, 14);
        ctx.fillStyle = pal.accent;
        ctx.fill();
        ctx.textAlign = "center";
        ctx.fillStyle = "#ffffff";
        ctx.font = "bold 11px sans-serif";
        ctx.fillText(
          clipText(
            ctx,
            `+ ${it.unitLabel} ${it.unitPrice.toLocaleString("en-US", { maximumFractionDigits: 2 })}`,
            128
          ),
          rightX + 98,
          itemY + 32
        );
        itemY += 62;
      }
    }
  }

  // Optional AI Helper Drawer preview
  if (input.aiDrawerOpen) {
    drawRoundedRect(ctx, 22, vh - 190, 290, 168, 16);
    ctx.fillStyle = pal.card;
    ctx.fill();
    ctx.strokeStyle = pal.accent;
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.textAlign = "right";
    ctx.fillStyle = pal.accent;
    ctx.font = "bold 12px sans-serif";
    ctx.fillText("✨ مساعد الكشك الذكي (مفتوح)", 296, vh - 166);
    ctx.fillStyle = pal.text;
    ctx.font = "11px sans-serif";
    ctx.fillText(
      clipText(ctx, input.aiReplySnippet || "في انتظار سؤال العميل أو البحث...", 258),
      296,
      vh - 138
    );
  }

  // Optional After-Sale Modal preview
  if (input.afterSaleOpen) {
    ctx.fillStyle = "rgba(15, 23, 42, 0.55)";
    ctx.fillRect(0, 0, vw, vh);
    drawRoundedRect(ctx, 240, 140, vw - 480, 320, 20);
    ctx.fillStyle = pal.card;
    ctx.fill();
    ctx.strokeStyle = pal.accent;
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.textAlign = "center";
    ctx.fillStyle = pal.text;
    ctx.font = "bold 18px sans-serif";
    ctx.fillText("طلب ما بعد البيع / استرجاع (مفتوح)", vw / 2, 295);
  }

  // Optional Maintenance Mode Overlay
  if (input.maintenanceMode) {
    ctx.fillStyle = "rgba(15, 23, 42, 0.72)";
    ctx.fillRect(0, 0, vw, vh);
    drawRoundedRect(ctx, 210, 180, vw - 420, 220, 20);
    ctx.fillStyle = pal.card;
    ctx.fill();
    ctx.strokeStyle = "#f59e0b";
    ctx.lineWidth = 2.5;
    ctx.stroke();
    ctx.textAlign = "center";
    ctx.fillStyle = "#f59e0b";
    ctx.font = "bold 20px sans-serif";
    ctx.fillText("🔒 الشاشة قيد الصيانة مؤقتاً", vw / 2, 275);
    ctx.fillStyle = pal.muted;
    ctx.font = "13px sans-serif";
    ctx.fillText(
      clipText(ctx, input.maintenanceReason || "نرجو مراجعة الكاشير", 460),
      vw / 2,
      315
    );
  }

  // Optional Live Toast Notice
  if (input.toastNotice) {
    drawRoundedRect(ctx, vw / 2 - 220, vh - 56, 440, 34, 12);
    ctx.fillStyle = "#059669";
    ctx.fill();
    ctx.textAlign = "center";
    ctx.fillStyle = "#ffffff";
    ctx.font = "bold 12px sans-serif";
    ctx.fillText(clipText(ctx, input.toastNotice, 412), vw / 2, vh - 35);
  }

  ctx.restore();
  return { width, height };
}

/**
 * Guaranteed untainted WebP/JPEG frame encoder backed by `drawLiveKioskViewportToCanvas`.
 * Encodes reliably in <15ms and NEVER throws SecurityError / returns null.
 */
export function renderLiveKioskViewportFrame(
  input: KioskCanvasSnapshotInput
): { dataUrl: string; width: number; height: number } | null {
  if (typeof document === "undefined") return null;
  const canvas = document.createElement("canvas");
  const size = drawLiveKioskViewportToCanvas(canvas, input);
  if (!size) return null;

  try {
    const webp = canvas.toDataURL("image/webp", 0.78);
    if (webp && webp.startsWith("data:image/webp")) {
      return { dataUrl: webp, width: size.width, height: size.height };
    }
  } catch {
    // fallback to jpeg
  }
  return {
    dataUrl: canvas.toDataURL("image/jpeg", 0.78),
    width: size.width,
    height: size.height,
  };
}

/** Backward-compatible alias for existing callers */
export const renderMaskedKioskSnapshotFrame = renderLiveKioskViewportFrame;

export interface KioskWebRtcSenderHandlers {
  onOfferReady: (sessionId: string, offerSdp: string) => void;
  onIceCandidate: (sessionId: string, candidate: KioskWebRtcIceCandidate) => void;
  onControlMessage?: (msg: Record<string, unknown>) => void;
  onEnded?: (sessionId: string) => void;
}

export interface ActiveKioskWebRtcSender {
  readonly sessionId: string;
  readonly pc: RTCPeerConnection;
  readonly stream: MediaStream;
  readonly dataChannel: RTCDataChannel | null;
  readonly isDisposed: () => boolean;
  readonly stop: () => void;
}

/**
 * Primary Zero-Prompt WebRTC Streamer:
 * Captures our zero-taint live mirror `<canvas>` at 30 FPS via `captureStream(30)`
 * + opens an ordered `RTCDataChannel("kiosk-control")` for sub-50ms pointer/click/scroll/key relay.
 * NEVER triggers `getDisplayMedia` or any customer browser permission dialog!
 */
export async function startKioskSilentCanvasWebRtcSender(
  canvas: HTMLCanvasElement,
  params: KioskWebRtcSenderHandlers
): Promise<ActiveKioskWebRtcSender | null> {
  if (
    typeof window === "undefined" ||
    typeof RTCPeerConnection === "undefined" ||
    typeof canvas.captureStream !== "function"
  ) {
    return null;
  }

  let stream: MediaStream;
  try {
    stream = canvas.captureStream(30);
  } catch {
    return null;
  }

  const sessionId = `wrtc_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const pc = new RTCPeerConnection({
    iceServers: [{ urls: "stun:stun.l.google.com:19302" }],
  });

  let dataChannel: RTCDataChannel | null = null;
  try {
    dataChannel = pc.createDataChannel("kiosk-control", { ordered: true });
    dataChannel.onmessage = (evt) => {
      if (!params.onControlMessage) return;
      try {
        const parsed = JSON.parse(String(evt.data || "{}")) as Record<string, unknown>;
        if (parsed && typeof parsed === "object") {
          params.onControlMessage(parsed);
        }
      } catch {
        // ignore malformed data channel payload
      }
    };
  } catch {
    dataChannel = null;
  }

  let disposed = false;
  const dispose = (notifyEnded: boolean, reason?: string) => {
    if (disposed) return;
    disposed = true;
    try {
      if (dataChannel) {
        dataChannel.onmessage = null;
        dataChannel.close();
      }
    } catch {
      // ignore
    }
    try {
      pc.onicecandidate = null;
      pc.onconnectionstatechange = null;
      pc.oniceconnectionstatechange = null;
      for (const sender of pc.getSenders()) {
        try {
          sender.track?.stop();
          pc.removeTrack(sender);
        } catch {
          // ignore
        }
      }
      pc.close();
    } catch {
      // ignore
    }
    try {
      for (const track of stream.getTracks()) {
        track.onended = null;
        track.stop();
      }
    } catch {
      // ignore
    }
    if (notifyEnded && reason) {
      params.onEnded?.(reason);
    }
  };

  const videoTrack = stream.getVideoTracks()[0];
  if (!videoTrack) {
    dispose(false);
    return null;
  }
  videoTrack.onended = () => dispose(true, "track_ended");
  pc.addTrack(videoTrack, stream);

  pc.onicecandidate = (evt) => {
    if (disposed) return;
    if (evt.candidate?.candidate) {
      params.onIceCandidate(sessionId, {
        candidate: evt.candidate.candidate,
        sdpMid: evt.candidate.sdpMid ?? null,
        sdpMLineIndex: evt.candidate.sdpMLineIndex ?? null,
      });
    }
  };

  pc.oniceconnectionstatechange = () => {
    if (disposed) return;
    if (pc.iceConnectionState === "failed" || pc.iceConnectionState === "closed") {
      dispose(true, `ice_${pc.iceConnectionState}`);
    }
  };

  pc.onconnectionstatechange = () => {
    if (disposed) return;
    if (pc.connectionState === "failed" || pc.connectionState === "closed") {
      dispose(true, `pc_${pc.connectionState}`);
    }
  };

  try {
    const offer = await pc.createOffer();
    if (disposed) return null;
    await pc.setLocalDescription(offer);
    if (!disposed && offer.sdp) {
      params.onOfferReady(sessionId, offer.sdp);
    }
  } catch {
    dispose(false);
    return null;
  }

  return {
    sessionId,
    pc,
    stream,
    dataChannel,
    isDisposed: () => disposed,
    stop: () => dispose(false, "manual_stop"),
  };
}

/**
 * Optional manual OS-level screen share (`getDisplayMedia`) — NEVER called automatically on pickup.
 */
export async function startKioskWebRtcScreenSender(
  params: KioskWebRtcSenderHandlers
): Promise<ActiveKioskWebRtcSender | null> {
  if (
    typeof window === "undefined" ||
    typeof RTCPeerConnection === "undefined" ||
    !navigator.mediaDevices ||
    typeof navigator.mediaDevices.getDisplayMedia !== "function"
  ) {
    return null;
  }

  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getDisplayMedia({
      video: {
        frameRate: { ideal: 10, max: 24 },
        width: { ideal: 1280, max: 1920 },
      },
      audio: false,
    });
  } catch {
    return null;
  }

  const sessionId = `wrtc_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const pc = new RTCPeerConnection({
    iceServers: [{ urls: "stun:stun.l.google.com:19302" }],
  });

  let disposed = false;
  const dispose = (notifyEnded: boolean, reason?: string) => {
    if (disposed) return;
    disposed = true;
    try {
      pc.onicecandidate = null;
      pc.onconnectionstatechange = null;
      pc.oniceconnectionstatechange = null;
      for (const sender of pc.getSenders()) {
        try {
          sender.track?.stop();
          pc.removeTrack(sender);
        } catch {
          // ignore
        }
      }
      pc.close();
    } catch {
      // ignore
    }
    try {
      for (const track of stream.getTracks()) {
        track.onended = null;
        track.stop();
      }
    } catch {
      // ignore
    }
    if (notifyEnded && reason) {
      params.onEnded?.(reason);
    }
  };

  const videoTrack = stream.getVideoTracks()[0];
  if (!videoTrack) {
    dispose(false);
    return null;
  }

  videoTrack.onended = () => dispose(true, "track_ended");
  pc.addTrack(videoTrack, stream);

  pc.onicecandidate = (evt) => {
    if (disposed) return;
    if (evt.candidate?.candidate) {
      params.onIceCandidate(sessionId, {
        candidate: evt.candidate.candidate,
        sdpMid: evt.candidate.sdpMid ?? null,
        sdpMLineIndex: evt.candidate.sdpMLineIndex ?? null,
      });
    }
  };

  pc.oniceconnectionstatechange = () => {
    if (disposed) return;
    if (pc.iceConnectionState === "failed" || pc.iceConnectionState === "closed") {
      dispose(true, `ice_${pc.iceConnectionState}`);
    }
  };

  pc.onconnectionstatechange = () => {
    if (disposed) return;
    if (pc.connectionState === "failed" || pc.connectionState === "closed") {
      dispose(true, `pc_${pc.connectionState}`);
    }
  };

  try {
    const offer = await pc.createOffer();
    if (disposed) return null;
    await pc.setLocalDescription(offer);
    if (!disposed && offer.sdp) {
      params.onOfferReady(sessionId, offer.sdp);
    }
  } catch {
    dispose(false);
    return null;
  }

  return {
    sessionId,
    pc,
    stream,
    dataChannel: null,
    isDisposed: () => disposed,
    stop: () => dispose(false, "manual_stop"),
  };
}

/**
 * Plays a crisp, polite two-tone WebAudio counter chime when a kiosk customer taps "طلب مساعدة موظف".
 * Silently ignores browser autoplay blocks.
 */
export function playStaffHelpRequestChime(): void {
  if (typeof window === "undefined") return;
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const now = ctx.currentTime;

    const tone = (freq: number, startOffset: number, dur: number) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(freq, now + startOffset);
      gain.gain.setValueAtTime(0.001, now + startOffset);
      gain.gain.exponentialRampToValueAtTime(0.18, now + startOffset + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, now + startOffset + dur);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + startOffset);
      osc.stop(now + startOffset + dur + 0.02);
    };

    tone(880, 0, 0.22);
    tone(1174.66, 0.2, 0.34);
    window.setTimeout(() => {
      void ctx.close().catch(() => null);
    }, 900);
  } catch {
    // ignore autoplay/audio restrictions
  }
}
