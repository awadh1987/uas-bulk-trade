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
export function renderMaskedKioskSnapshotFrame(
  input: KioskCanvasSnapshotInput
): { dataUrl: string; width: number; height: number } | null {
  if (typeof document === "undefined") return null;
  const width = 640;
  const height = 400;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;

  const pal = THEME_PALETTE[input.theme] || THEME_PALETTE.pure_light;

  // Background
  ctx.fillStyle = pal.bg;
  ctx.fillRect(0, 0, width, height);

  // Header bar
  ctx.fillStyle = pal.card;
  ctx.fillRect(0, 0, width, 46);
  ctx.strokeStyle = pal.border;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, 46);
  ctx.lineTo(width, 46);
  ctx.stroke();

  ctx.direction = "rtl";
  ctx.textAlign = "right";
  ctx.fillStyle = pal.text;
  ctx.font = "bold 15px sans-serif";
  ctx.fillText(clipText(ctx, input.tenantNameAr || "بوابة العملاء", 280), width - 16, 22);

  ctx.fillStyle = pal.muted;
  ctx.font = "11px sans-serif";
  ctx.fillText(clipText(ctx, input.deviceLabel, 240), width - 16, 38);

  // Step + Privacy Badge on left
  ctx.textAlign = "left";
  ctx.fillStyle = pal.accent;
  drawRoundedRect(ctx, 14, 11, 96, 24, 12);
  ctx.fill();
  ctx.fillStyle = "#ffffff";
  ctx.font = "bold 11px sans-serif";
  const stepLabel =
    input.atmPhase === "ATTRACT"
      ? "الشاشة الرئيسية"
      : input.activeStep === "receipt"
        ? "الإيصال"
        : input.activeStep === "checkout"
          ? "الدفع"
          : input.activeStep === "cart"
            ? "السلة"
            : "الكتالوج";
  ctx.fillText(stepLabel, 26, 27);

  if (input.requirePiiMask) {
    ctx.fillStyle = "#0284c7";
    drawRoundedRect(ctx, 118, 11, 108, 24, 12);
    ctx.fill();
    ctx.fillStyle = "#ffffff";
    ctx.font = "bold 10px sans-serif";
    ctx.fillText("PII MASKED 🔒", 128, 27);
  }

  // Scrollbar rail on far left
  ctx.fillStyle = pal.border;
  drawRoundedRect(ctx, 4, 54, 4, height - 64, 2);
  ctx.fill();
  const thumbH = 48;
  const thumbY = 54 + Math.round(Math.max(0, Math.min(1, input.scrollYRatio)) * (height - 64 - thumbH));
  ctx.fillStyle = pal.accent;
  drawRoundedRect(ctx, 4, thumbY, 4, thumbH, 2);
  ctx.fill();

  if (input.atmPhase === "ATTRACT") {
    ctx.fillStyle = pal.card;
    drawRoundedRect(ctx, 90, 110, width - 180, 180, 18);
    ctx.fill();
    ctx.strokeStyle = pal.accent;
    ctx.lineWidth = 2;
    ctx.stroke();

    ctx.textAlign = "center";
    ctx.fillStyle = pal.text;
    ctx.font = "bold 20px sans-serif";
    ctx.fillText("شاشة الخدمة الذاتية جاهزة", width / 2, 182);
    ctx.fillStyle = pal.muted;
    ctx.font = "13px sans-serif";
    ctx.fillText("بانتظار لمسة العميل لبدء طلب جديد", width / 2, 214);
  } else {
    // Search & Customer PII strip
    ctx.fillStyle = pal.card;
    drawRoundedRect(ctx, 16, 56, width - 32, 36, 10);
    ctx.fill();
    ctx.strokeStyle = pal.border;
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.textAlign = "right";
    ctx.fillStyle = pal.text;
    ctx.font = "bold 12px sans-serif";
    const searchTxt = input.searchQuery ? `بحث: ${input.searchQuery}` : `تصنيف: ${input.selectedCategory}`;
    ctx.fillText(clipText(ctx, searchTxt, 280), width - 28, 78);

    // Customer PII block (strictly redacted on read-only shadow)
    ctx.textAlign = "left";
    if (input.requirePiiMask) {
      ctx.fillStyle = pal.muted;
      ctx.font = "bold 11px sans-serif";
      const hasCustomer = Boolean(input.customerName || input.customerPhone);
      ctx.fillText(hasCustomer ? "العميل: ██████ · 77••••••" : "زائر نقدي", 26, 78);
    } else {
      ctx.fillStyle = pal.text;
      ctx.font = "bold 11px sans-serif";
      const custText = input.customerName
        ? `${input.customerName}${input.customerPhone ? ` · ${input.customerPhone}` : ""}`
        : "زائر نقدي";
      ctx.fillText(clipText(ctx, custText, 250), 26, 78);
    }

    // Left panel: Live Cart (250px wide)
    const cartX = 16;
    const cartW = 248;
    const bodyY = 102;
    const bodyH = 284;
    ctx.fillStyle = pal.card;
    drawRoundedRect(ctx, cartX, bodyY, cartW, bodyH, 12);
    ctx.fill();
    ctx.strokeStyle = pal.accent;
    ctx.lineWidth = 1.5;
    ctx.stroke();

    ctx.textAlign = "right";
    ctx.fillStyle = pal.text;
    ctx.font = "bold 13px sans-serif";
    ctx.fillText(`سلة الكشك (${input.cartLines.length})`, cartX + cartW - 12, bodyY + 24);

    if (input.cartLines.length === 0) {
      ctx.textAlign = "center";
      ctx.fillStyle = pal.muted;
      ctx.font = "12px sans-serif";
      ctx.fillText("السلة فارغة", cartX + cartW / 2, bodyY + 130);
    } else {
      const shownCart = input.cartLines.slice(0, 6);
      shownCart.forEach((line, idx) => {
        const y = bodyY + 40 + idx * 32;
        ctx.fillStyle = pal.bg;
        drawRoundedRect(ctx, cartX + 8, y, cartW - 16, 27, 6);
        ctx.fill();

        ctx.textAlign = "right";
        ctx.fillStyle = pal.text;
        ctx.font = "bold 11px sans-serif";
        ctx.fillText(clipText(ctx, line.description, 138), cartX + cartW - 14, y + 17);

        ctx.textAlign = "left";
        ctx.fillStyle = pal.accent;
        ctx.font = "bold 10px monospace";
        const qtyTag =
          line.pricingMode === "AMOUNT" && line.requestedAmount
            ? `${line.requestedAmount} (${line.quantity})`
            : `${line.quantity}×${line.unitPrice}`;
        ctx.fillText(clipText(ctx, qtyTag, 84), cartX + 14, y + 17);
      });
    }

    // Cart Footer Total
    ctx.fillStyle = pal.accent;
    drawRoundedRect(ctx, cartX + 10, bodyY + bodyH - 42, cartW - 20, 32, 8);
    ctx.fill();
    ctx.textAlign = "center";
    ctx.fillStyle = "#ffffff";
    ctx.font = "bold 13px sans-serif";
    ctx.fillText(
      `الإجمالي: ${input.cartTotal.toLocaleString("en-US", { maximumFractionDigits: 2 })} ${input.currency}`,
      cartX + cartW / 2,
      bodyY + bodyH - 21
    );

    // Right panel: Live Catalog / Receipt View (352px wide)
    const catX = 276;
    const catW = width - catX - 16;
    ctx.fillStyle = pal.card;
    drawRoundedRect(ctx, catX, bodyY, catW, bodyH, 12);
    ctx.fill();
    ctx.strokeStyle = pal.border;
    ctx.lineWidth = 1;
    ctx.stroke();

    if (input.activeStep === "receipt" && input.queueToken) {
      ctx.textAlign = "center";
      ctx.fillStyle = pal.accent;
      ctx.font = "bold 28px monospace";
      ctx.fillText(input.queueToken, catX + catW / 2, bodyY + 125);
      ctx.fillStyle = pal.text;
      ctx.font = "bold 14px sans-serif";
      ctx.fillText("تم إصدار تذكرة الدور بنجاح", catX + catW / 2, bodyY + 165);
    } else {
      ctx.textAlign = "right";
      ctx.fillStyle = pal.text;
      ctx.font = "bold 13px sans-serif";
      ctx.fillText(
        input.paymentLabelAr ? `الدفع: ${input.paymentLabelAr}` : "الأصناف المعروضة حالياً",
        catX + catW - 12,
        bodyY + 24
      );
      const shownCat = input.visibleCatalog.slice(0, 6);
      shownCat.forEach((item, idx) => {
        const col = idx % 2;
        const row = Math.floor(idx / 2);
        const cardW = (catW - 28) / 2;
        const cardH = 74;
        const cx = catX + 10 + col * (cardW + 8);
        const cy = bodyY + 38 + row * (cardH + 8);
        ctx.fillStyle = pal.bg;
        drawRoundedRect(ctx, cx, cy, cardW, cardH, 8);
        ctx.fill();
        ctx.strokeStyle = pal.border;
        ctx.stroke();

        ctx.textAlign = "right";
        ctx.fillStyle = pal.text;
        ctx.font = "bold 11px sans-serif";
        ctx.fillText(clipText(ctx, item.nameAr, cardW - 16), cx + cardW - 8, cy + 24);
        ctx.fillStyle = pal.muted;
        ctx.font = "10px sans-serif";
        ctx.fillText(clipText(ctx, item.unitLabel, cardW - 16), cx + cardW - 8, cy + 42);
        ctx.fillStyle = pal.accent;
        ctx.font = "bold 12px monospace";
        ctx.fillText(
          `${item.unitPrice.toLocaleString("en-US", { maximumFractionDigits: 2 })} ${input.currency}`,
          cx + cardW - 8,
          cy + 62
        );
      });
    }
  }

  let dataUrl = "";
  try {
    dataUrl = canvas.toDataURL("image/webp", 0.56);
    if (!dataUrl.startsWith("data:image/webp")) {
      dataUrl = canvas.toDataURL("image/jpeg", 0.58);
    }
  } catch {
    dataUrl = canvas.toDataURL("image/jpeg", 0.55);
  }
  if (dataUrl.length > 130_000) {
    dataUrl = canvas.toDataURL("image/jpeg", 0.4);
  }
  return { dataUrl, width, height };
}

export interface KioskWebRtcSenderHandlers {
  readonly onOfferReady: (sessionId: string, offerSdp: string) => void;
  readonly onIceCandidate: (sessionId: string, candidate: KioskWebRtcIceCandidate) => void;
  readonly onEnded: (reason?: string) => void;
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
      params.onEnded(reason);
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
