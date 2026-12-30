import type { KioskWebRtcIceCandidate } from "@/lib/kiosk/kioskLiveSessionEngine";

export interface KioskCanvasSnapshotInput {
  tenantNameAr: string;
  deviceLabel: string;
  atmPhase: "ATTRACT" | "ACTIVE";
  activeStep: "catalog" | "cart" | "checkout" | "receipt";
  theme: string;
  searchQuery: string;
  selectedCategory: string;
  customerName: string;
  customerPhone: string;
  requirePiiMask: boolean;
  currency: string;
  paymentLabelAr: string | null;
  queueToken: string | null;
  scrollYRatio: number;
  visibleCatalog: Array<{ nameAr: string; unitLabel: string; unitPrice: number }>;
  cartLines: Array<{
    description: string;
    unitLabel: string;
    quantity: number;
    unitPrice: number;
    pricingMode?: string;
    requestedAmount?: number | null;
  }>;
  cartTotal: number;
}

const THEME_PALETTE: Record<
  string,
  { bg: string; card: string; border: string; text: string; muted: string; accent: string }
> = {
  dark_slate: {
    bg: "#0f172a",
    card: "#1e293b",
    border: "#334155",
    text: "#f8fafc",
    muted: "#94a3b8",
    accent: "#10b981",
  },
  pure_light: {
    bg: "#f8fafc",
    card: "#ffffff",
    border: "#cbd5e1",
    text: "#0f172a",
    muted: "#64748b",
    accent: "#059669",
  },
  emerald_trade: {
    bg: "#ecfdf5",
    card: "#ffffff",
    border: "#a7f3d0",
    text: "#064e3b",
    muted: "#047857",
    accent: "#059669",
  },
  warm_sand: {
    bg: "#fdf8f2",
    card: "#fffdf9",
    border: "#e7d5be",
    text: "#3b2f2f",
    muted: "#7c6855",
    accent: "#b45309",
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
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

/**
 * Renders a bandwidth-capped, privacy-safe low-FPS visual snapshot of the live kiosk viewport.
 * Strictly masks PII customer name/phone into redaction blocks whenever `requirePiiMask` is true.
 */

let domMirrorBusy = false;
let lastDomFrameCache: { dataUrl: string; width: number; height: number; at: number } | null = null;

function inlineCloneStyles(srcEl: Element, dstEl: Element) {
  if (!(srcEl instanceof HTMLElement) || !(dstEl instanceof HTMLElement)) return;
  const cs = window.getComputedStyle(srcEl);
  const props = [
    "display", "position", "top", "right", "bottom", "left", "inset",
    "width", "height", "min-width", "max-width", "min-height", "max-height",
    "margin", "padding", "box-sizing", "overflow", "overflow-x", "overflow-y",
    "flex", "flex-direction", "flex-wrap", "justify-content", "align-items", "gap",
    "grid-template-columns", "grid-template-rows",
    "background", "background-color", "color", "border", "border-radius",
    "font-family", "font-size", "font-weight", "line-height", "text-align", "direction",
    "opacity", "visibility", "z-index", "box-shadow", "transform",
  ];
  let styleStr = "";
  for (const p of props) {
    const v = cs.getPropertyValue(p);
    if (v) styleStr += `${p}:${v};`;
  }
  dstEl.setAttribute("style", styleStr);

  if (srcEl instanceof HTMLInputElement || srcEl instanceof HTMLTextAreaElement) {
    dstEl.setAttribute("value", srcEl.value || "");
    if (dstEl instanceof HTMLTextAreaElement) dstEl.textContent = srcEl.value || "";
  }
  if (srcEl instanceof HTMLSelectElement && dstEl instanceof HTMLSelectElement) {
    dstEl.selectedIndex = srcEl.selectedIndex;
  }

  const srcKids = srcEl.children;
  const dstKids = dstEl.children;
  const len = Math.min(srcKids.length, dstKids.length);
  for (let i = 0; i < len; i++) {
    inlineCloneStyles(srcKids[i], dstKids[i]);
  }
}

export function triggerLiveKioskDomCapture(requirePiiMask: boolean): void {
  if (typeof document === "undefined" || typeof window === "undefined") return;
  if (domMirrorBusy) return;
  const now = Date.now();
  if (lastDomFrameCache && now - lastDomFrameCache.at < 350) return;

  domMirrorBusy = true;
  try {
    const vw = Math.max(640, Math.min(1440, window.innerWidth || 1280));
    const vh = Math.max(400, Math.min(900, window.innerHeight || 720));
    const outW = 960;
    const outH = Math.round((outW * vh) / vw);

    const root = document.getElementById("kiosk-live-viewport-root") || document.body;
    const clone = root.cloneNode(true) as HTMLElement;
    inlineCloneStyles(root, clone);

    // Strip scripts, canvases, videos, and fixed overlays that might taint SVG foreignObject
    clone.querySelectorAll("script, iframe, video, canvas, [data-kiosk-pointer-overlay='1']").forEach((n) => n.remove());

    if (requirePiiMask) {
      clone.querySelectorAll("input[type='tel'], input[name*='phone'], input[name*='name'], [data-kiosk-pii='1']").forEach((el) => {
        if (el instanceof HTMLInputElement) {
          el.setAttribute("value", "██████");
        } else {
          el.textContent = "██████";
        }
      });
    }

    clone.setAttribute("xmlns", "http://www.w3.org/1999/xhtml");
    clone.style.width = `${vw}px`;
    clone.style.height = `${vh}px`;
    clone.style.margin = "0";
    clone.style.overflow = "hidden";

    const serialized = new XMLSerializer().serializeToString(clone);
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${vw}" height="${vh}"><foreignObject x="0" y="0" width="100%" height="100%">${serialized}</foreignObject></svg>`;
    const svgUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;

    const img = new Image();
    img.onload = () => {
      try {
        const canvas = document.createElement("canvas");
        canvas.width = outW;
        canvas.height = outH;
        const ctx = canvas.getContext("2d");
        if (ctx) {
          ctx.drawImage(img, 0, 0, outW, outH);
          const dataUrl = canvas.toDataURL("image/webp", 0.72);
          if (dataUrl && dataUrl.startsWith("data:image/")) {
            lastDomFrameCache = { dataUrl, width: outW, height: outH, at: Date.now() };
          }
        }
      } finally {
        domMirrorBusy = false;
      }
    };
    img.onerror = () => {
      domMirrorBusy = false;
    };
    img.src = svgUrl;
  } catch {
    domMirrorBusy = false;
  }
}

export function renderMaskedKioskSnapshotFrame(
  input: KioskCanvasSnapshotInput
): { dataUrl: string; width: number; height: number } | null {
  if (typeof document === "undefined") return null;
  const width = 960;
  const height = 600;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;

  const pal = THEME_PALETTE[input.theme] || THEME_PALETTE.dark_slate;
  const isDark = input.theme === "dark_slate" || !THEME_PALETTE[input.theme];
  const surface2 = isDark ? "#0b1220" : "#f1f5f9";
  const pillBg = isDark ? "#134e4a" : "#d1fae5";
  const pillText = isDark ? "#6ee7b7" : "#065f46";

  ctx.direction = "rtl";
  ctx.fillStyle = pal.bg;
  ctx.fillRect(0, 0, width, height);

  // Header Bar
  drawRoundedRect(ctx, 16, 12, width - 32, 54, 14);
  ctx.fillStyle = pal.card;
  ctx.fill();
  ctx.strokeStyle = pal.border;
  ctx.lineWidth = 1.5;
  ctx.stroke();

  ctx.textAlign = "right";
  ctx.fillStyle = pal.text;
  ctx.font = "bold 16px sans-serif";
  ctx.fillText(clipText(ctx, input.tenantNameAr || "نقطة الخدمة الذاتية", 340), width - 34, 35);

  ctx.fillStyle = pal.muted;
  ctx.font = "12px sans-serif";
  const stepLabel =
    input.activeStep === "receipt"
      ? "إيصال الطلب"
      : input.activeStep === "checkout"
        ? "استكمال وتأكيد الطلب"
        : input.activeStep === "cart"
          ? "مراجعة السلة"
          : "تسجيل بضاعة مباشر";
  ctx.fillText(clipText(ctx, `${input.deviceLabel} • ${stepLabel}`, 360), width - 34, 54);

  drawRoundedRect(ctx, 28, 23, 126, 30, 15);
  ctx.fillStyle = pillBg;
  ctx.fill();
  ctx.textAlign = "center";
  ctx.fillStyle = pillText;
  ctx.font = "bold 12px sans-serif";
  ctx.fillText("بث مرئي مباشر ●", 91, 42);

  const rawCust = input.customerName
    ? `${input.customerName}${input.customerPhone ? ` (${input.customerPhone})` : ""}`
    : "زائر نقدي";
  const displayCust = input.requirePiiMask && input.customerName ? "عميل مسجل (مخفي PII)" : rawCust;
  drawRoundedRect(ctx, 170, 23, 250, 30, 10);
  ctx.fillStyle = surface2;
  ctx.fill();
  ctx.strokeStyle = pal.border;
  ctx.stroke();
  ctx.fillStyle = pal.text;
  ctx.font = "bold 12px sans-serif";
  ctx.fillText(clipText(ctx, displayCust, 230), 295, 42);

  if (input.atmPhase === "ATTRACT") {
    drawRoundedRect(ctx, 140, 130, width - 280, 320, 24);
    ctx.fillStyle = pal.card;
    ctx.fill();
    ctx.strokeStyle = pal.accent;
    ctx.lineWidth = 2;
    ctx.stroke();

    ctx.textAlign = "center";
    ctx.fillStyle = pal.text;
    ctx.font = "bold 28px sans-serif";
    ctx.fillText("شاشة الخدمة الذاتية جاهزة", width / 2, 235);

    ctx.fillStyle = pal.muted;
    ctx.font = "16px sans-serif";
    ctx.fillText("في انتظار العميل للضغط على «ابدأ طلب أصناف»", width / 2, 275);

    drawRoundedRect(ctx, width / 2 - 140, 315, 280, 54, 16);
    ctx.fillStyle = pal.accent;
    ctx.fill();
    ctx.fillStyle = "#ffffff";
    ctx.font = "bold 20px sans-serif";
    ctx.fillText("ابدأ طلب أصناف", width / 2, 349);
  } else {
    const leftX = 16;
    const leftW = 340;
    const rightX = 372;
    const rightW = width - rightX - 16;
    const bodyY = 78;
    const bodyH = height - bodyY - 16;

    // Left Panel: Live Cart
    drawRoundedRect(ctx, leftX, bodyY, leftW, bodyH, 16);
    ctx.fillStyle = pal.card;
    ctx.fill();
    ctx.strokeStyle = pal.border;
    ctx.lineWidth = 1.5;
    ctx.stroke();

    ctx.textAlign = "right";
    ctx.fillStyle = pal.text;
    ctx.font = "bold 15px sans-serif";
    ctx.fillText(`سلة طلبك (${input.cartLines.length})`, leftX + leftW - 18, bodyY + 28);

    if (input.queueToken) {
      drawRoundedRect(ctx, leftX + 16, bodyY + 11, 92, 24, 8);
      ctx.fillStyle = pillBg;
      ctx.fill();
      ctx.textAlign = "center";
      ctx.fillStyle = pillText;
      ctx.font = "bold 12px monospace";
      ctx.fillText(input.queueToken, leftX + 62, bodyY + 27);
    }

    let lineY = bodyY + 46;
    const maxCartRows = 5;
    if (input.cartLines.length === 0) {
      ctx.textAlign = "center";
      ctx.fillStyle = pal.muted;
      ctx.font = "13px sans-serif";
      ctx.fillText("السلة فارغة حالياً", leftX + leftW / 2, bodyY + 180);
    } else {
      for (const line of input.cartLines.slice(0, maxCartRows)) {
        drawRoundedRect(ctx, leftX + 12, lineY, leftW - 24, 62, 10);
        ctx.fillStyle = surface2;
        ctx.fill();
        ctx.strokeStyle = pal.border;
        ctx.stroke();

        ctx.textAlign = "right";
        ctx.fillStyle = pal.text;
        ctx.font = "bold 13px sans-serif";
        ctx.fillText(clipText(ctx, line.description, leftW - 44), leftX + leftW - 22, lineY + 22);

        const modeTag = line.pricingMode === "AMOUNT" ? "بالمبلغ" : "كمية";
        ctx.fillStyle = pal.muted;
        ctx.font = "11px sans-serif";
        ctx.fillText(
          clipText(ctx, `${line.unitLabel} • ${modeTag} (${Number(line.quantity.toFixed(2))})`, 180),
          leftX + leftW - 22,
          lineY + 44
        );

        const rowTotal =
          line.pricingMode === "AMOUNT" && line.requestedAmount
            ? line.requestedAmount
            : line.quantity * line.unitPrice;
        ctx.textAlign = "left";
        ctx.fillStyle = pal.accent;
        ctx.font = "bold 13px monospace";
        ctx.fillText(
          `${rowTotal.toLocaleString("en-US", { maximumFractionDigits: 2 })}`,
          leftX + 22,
          lineY + 44
        );

        lineY += 70;
      }
    }

    if (input.paymentLabelAr) {
      ctx.textAlign = "right";
      ctx.fillStyle = pal.muted;
      ctx.font = "11px sans-serif";
      ctx.fillText(
        clipText(ctx, `الدفع المفضل: ${input.paymentLabelAr}`, leftW - 32),
        leftX + leftW - 16,
        bodyY + bodyH - 64
      );
    }

    drawRoundedRect(ctx, leftX + 12, bodyY + bodyH - 52, leftW - 24, 40, 12);
    ctx.fillStyle = pal.accent;
    ctx.fill();
    ctx.textAlign = "center";
    ctx.fillStyle = "#ffffff";
    ctx.font = "bold 14px sans-serif";
    ctx.fillText(
      `الإجمالي: ${input.cartTotal.toLocaleString("en-US", { maximumFractionDigits: 2 })} ${input.currency}`,
      leftX + leftW / 2,
      bodyY + bodyH - 27
    );

    // Right Panel: Live Search, Category & Catalog
    drawRoundedRect(ctx, rightX, bodyY, rightW, bodyH, 16);
    ctx.fillStyle = pal.card;
    ctx.fill();
    ctx.strokeStyle = pal.border;
    ctx.lineWidth = 1.5;
    ctx.stroke();

    drawRoundedRect(ctx, rightX + 14, bodyY + 14, rightW - 28, 38, 12);
    ctx.fillStyle = surface2;
    ctx.fill();
    ctx.strokeStyle = input.searchQuery ? pal.accent : pal.border;
    ctx.stroke();

    ctx.textAlign = "right";
    ctx.fillStyle = input.searchQuery ? pal.text : pal.muted;
    ctx.font = input.searchQuery ? "bold 13px sans-serif" : "12px sans-serif";
    ctx.fillText(
      clipText(
        ctx,
        input.searchQuery ? `بحث نشط: ${input.searchQuery}` : "ابحث باسم الصنف، SKU، أو امسح الباركود...",
        rightW - 52
      ),
      rightX + rightW - 28,
      bodyY + 37
    );

    drawRoundedRect(ctx, rightX + rightW - 184, bodyY + 62, 170, 26, 13);
    ctx.fillStyle = pal.accent;
    ctx.fill();
    ctx.textAlign = "center";
    ctx.fillStyle = "#ffffff";
    ctx.font = "bold 11px sans-serif";
    ctx.fillText(
      clipText(ctx, `التصنيف: ${input.selectedCategory || "الكل"}`, 154),
      rightX + rightW - 99,
      bodyY + 79
    );

    ctx.textAlign = "left";
    ctx.fillStyle = pal.muted;
    ctx.font = "11px monospace";
    ctx.fillText(`SCROLL ${Math.round((input.scrollYRatio || 0) * 100)}%`, rightX + 18, bodyY + 79);

    let itemY = bodyY + 100;
    const items = input.visibleCatalog.slice(0, 6);
    if (items.length === 0) {
      ctx.textAlign = "center";
      ctx.fillStyle = pal.muted;
      ctx.font = "14px sans-serif";
      ctx.fillText("لا توجد أصناف مطابقة للفلتر الحالي", rightX + rightW / 2, bodyY + 230);
    } else {
      for (const it of items) {
        drawRoundedRect(ctx, rightX + 14, itemY, rightW - 28, 60, 12);
        ctx.fillStyle = surface2;
        ctx.fill();
        ctx.strokeStyle = pal.border;
        ctx.stroke();

        ctx.textAlign = "right";
        ctx.fillStyle = pal.text;
        ctx.font = "bold 14px sans-serif";
        ctx.fillText(clipText(ctx, it.nameAr, rightW - 210), rightX + rightW - 28, itemY + 26);

        ctx.fillStyle = pal.muted;
        ctx.font = "11px sans-serif";
        ctx.fillText(clipText(ctx, `الوحدة: ${it.unitLabel}`, 180), rightX + rightW - 28, itemY + 46);

        drawRoundedRect(ctx, rightX + 26, itemY + 14, 148, 32, 16);
        ctx.fillStyle = pal.accent;
        ctx.fill();
        ctx.textAlign = "center";
        ctx.fillStyle = "#ffffff";
        ctx.font = "bold 12px sans-serif";
        ctx.fillText(
          clipText(
            ctx,
            `+ ${it.unitLabel} ${it.unitPrice.toLocaleString("en-US", { maximumFractionDigits: 2 })}`,
            136
          ),
          rightX + 100,
          itemY + 34
        );

        itemY += 68;
      }
    }
  }

  try {
    const webp = canvas.toDataURL("image/webp", 0.78);
    if (webp && webp.startsWith("data:image/webp")) {
      return { dataUrl: webp, width, height };
    }
  } catch {
    // fallback to jpeg
  }
  return {
    dataUrl: canvas.toDataURL("image/jpeg", 0.78),
    width,
    height,
  };
}

export interface KioskWebRtcSenderHandlers {
  onOfferReady: (sessionId: string, offerSdp: string) => void;
  onIceCandidate: (sessionId: string, candidate: KioskWebRtcIceCandidate) => void;
  onEnded?: (sessionId: string) => void;
}

export interface ActiveKioskWebRtcSender {
  readonly sessionId: string;
  readonly pc: RTCPeerConnection;
  readonly stream: MediaStream;
  readonly isDisposed: () => boolean;
  readonly stop: () => void;
}

/**
 * Starts an opt-in low-bandwidth WebRTC screen/tab capture stream from the kiosk.
 * Returns null gracefully if the browser/device does not support getDisplayMedia or permission is denied.
 * Guarantees idempotent disposal on track-ended, ICE/connection failure, or explicit stop() with zero leaked senders.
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
        frameRate: { ideal: 4, max: 8 },
        width: { ideal: 960, max: 1280 },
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
    if (notifyEnded) {
      if (reason) params.onEnded?.(reason);
    }
  };

  const videoTrack = stream.getVideoTracks()[0];
  if (!videoTrack) {
    dispose(false);
    return null;
  }

  videoTrack.onended = () => {
    dispose(true, "track_ended");
  };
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
    isDisposed: () => disposed,
    stop: () => dispose(false, "manual_stop"),
  };
}
