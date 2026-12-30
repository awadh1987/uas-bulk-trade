"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Battery,
  BatteryCharging,
  BellRing,
  Clock,
  CopyPlus,
  Eye,
  Hand,
  LayoutGrid,
  Lock,
  MessageSquare,
  Mic,
  MicOff,
  Monitor,
  MousePointer2,
  PictureInPicture2,
  Plus,
  Radio,
  RefreshCw,
  RotateCcw,
  Search,
  Send,
  ShieldCheck,
  ShoppingCart,
  Sparkles,
  Trash2,
  Unlock,
  Video,
  VideoOff,
  Wifi,
  Wrench,
  X,
} from "lucide-react";
import type {
  KioskLiveCartLine,
  KioskLiveStatus,
  KioskLiveStep,
  KioskWebRtcIceCandidate,
  PublicKioskLiveTileView,
} from "@/lib/kiosk/kioskLiveSessionEngine";
import { playStaffHelpRequestChime } from "@/lib/kiosk/kioskVisualMirrorClient";
import type { CatalogTypeaheadItem } from "@/lib/catalog/catalogSearchEngine";
import { resolveLineAmountPricing } from "@/lib/sales/amountPricingEngine";
import { fmtNum } from "@/lib/formulas";
import { formatMoney } from "@/lib/uiFormatters";

interface LiveKioskShadowWallProps {
  readOnly?: boolean;
  softHoldOnClone?: boolean;
  onOpenDraftInComposer: (draftId: string) => void;
  onRefreshQueue?: () => Promise<void>;
  onToast: (msg: string) => void;
}

const STATUS_META: Record<KioskLiveStatus, { labelAr: string; dotCls: string; badgeCls: string }> = {
  online: {
    labelAr: "نشط الآن",
    dotCls: "bg-emerald-500 animate-pulse",
    badgeCls: "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200",
  },
  idle: {
    labelAr: "خامل",
    dotCls: "bg-slate-400",
    badgeCls: "bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300",
  },
  stalled: {
    labelAr: "متوقف (يحتاج مساعدة)",
    dotCls: "bg-amber-500 animate-ping",
    badgeCls: "bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200",
  },
  in_takeover: {
    labelAr: "تحت المساعدة",
    dotCls: "bg-indigo-500 animate-pulse",
    badgeCls: "bg-indigo-100 text-indigo-800 dark:bg-indigo-950 dark:text-indigo-200",
  },
};

const STEP_LABEL_AR: Record<KioskLiveStep, string> = {
  catalog: "تصفح الكتالوج",
  cart: "مراجعة السلة",
  checkout: "اختيار الدفع",
  receipt: "شاشة الإيصال",
};

function formatSecondsAgo(sec: number): string {
  if (sec < 5) return "الآن";
  if (sec < 60) return `منذ ${sec} ث`;
  const mins = Math.floor(sec / 60);
  if (mins < 60) return `منذ ${mins} د`;
  return `منذ ${Math.floor(mins / 60)} س`;
}

let takeoverLineKeySeq = 0;
function nextTakeoverLineKey(): string {
  takeoverLineKeySeq += 1;
  return `tk-${takeoverLineKeySeq}-${Date.now().toString(36)}`;
}

type StreamHealthMode = "live" | "reconnecting" | "snapshot-only" | "degraded";

const STREAM_HEALTH_META: Record<StreamHealthMode, { labelAr: string; badgeCls: string }> = {
  live: {
    labelAr: "بث مباشر · Live",
    badgeCls: "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200",
  },
  reconnecting: {
    labelAr: "إعادة الاتصال · Reconnecting",
    badgeCls: "bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200",
  },
  "snapshot-only": {
    labelAr: "لقطات دورية · Snapshot-Only",
    badgeCls: "bg-sky-100 text-sky-800 dark:bg-sky-950 dark:text-sky-200",
  },
  degraded: {
    labelAr: "وضع احتياطي · Degraded",
    badgeCls: "bg-rose-100 text-rose-800 dark:bg-rose-950 dark:text-rose-200",
  },
};

interface TileMonotonicWatermark {
  serverSessionToken: string;
  revision: number;
  leaseEpoch: number;
  clientStateSeq: number;
  frameSeq: number;
}

export function LiveKioskShadowWall({
  readOnly = false,
  softHoldOnClone = true,
  onOpenDraftInComposer,
  onRefreshQueue,
  onToast,
}: LiveKioskShadowWallProps) {
  const [tiles, setTiles] = useState<PublicKioskLiveTileView[]>([]);
  const [canTakeOver, setCanTakeOver] = useState(false);
  const [streamHealth, setStreamHealth] = useState<StreamHealthMode>("snapshot-only");
  const [loading, setLoading] = useState(false);

  // Selected tile for camera-like Live Shadow Panel
  const [selectedDeviceId, setSelectedDeviceId] = useState<string | null>(null);
  const [activeLeaseId, setActiveLeaseId] = useState<string | null>(null);
  const [leaseExpiresAt, setLeaseExpiresAt] = useState<string | null>(null);
  const [leaseConflictMsg, setLeaseConflictMsg] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [visualMirrorEnabled, setVisualMirrorEnabled] = useState<boolean>(true);
  const [remoteKioskSearch, setRemoteKioskSearch] = useState<string>("");
  const [webrtcConnected, setWebrtcConnected] = useState<boolean>(false);
  const [lockCustomerInput, setLockCustomerInput] = useState<boolean>(false);
  const [splitWallMode, setSplitWallMode] = useState<boolean>(false);
  const [dockedDeviceIds, setDockedDeviceIds] = useState<string[]>([]);
  const [pipDeviceId, setPipDeviceId] = useState<string | null>(null);
  const [customBannerText, setCustomBannerText] = useState<string>("");
  const [intercomActive, setIntercomActive] = useState<boolean>(false);
  const [intercomBusy, setIntercomBusy] = useState<boolean>(false);
  const [telemetryFps, setTelemetryFps] = useState<number>(0);
  const [telemetryLatencyMs, setTelemetryLatencyMs] = useState<number | null>(null);
  const [paymentMethods, setPaymentMethods] = useState<
    Array<{ id: string; labelAr: string; channelType: string }>
  >([]);
  const [editPaymentMethodId, setEditPaymentMethodId] = useState<string>("");
  const [localStaffCursor, setLocalStaffCursor] = useState<{
    xRatio: number;
    yRatio: number;
    visible: boolean;
  }>({ xRatio: 0.5, yRatio: 0.5, visible: false });
  const [localRipple, setLocalRipple] = useState<{
    seq: number;
    xRatio: number;
    yRatio: number;
  } | null>(null);
  const [mirrorScrollRatio, setMirrorScrollRatio] = useState<number>(0);

  // Co-pilot inline editing draft state while staff holds the takeover lease
  const [editLines, setEditLines] = useState<KioskLiveCartLine[]>([]);
  const [editCustomerName, setEditCustomerName] = useState("");
  const [editCustomerPhone, setEditCustomerPhone] = useState("");
  const [editNotes, setEditNotes] = useState("");
  const [editStagingHint, setEditStagingHint] = useState<"COUNTER_PICKUP" | "WAREHOUSE_STAGING">("COUNTER_PICKUP");
  const [catalogQuery, setCatalogQuery] = useState("");
  const [catalogHits, setCatalogHits] = useState<CatalogTypeaheadItem[]>([]);
  const [catalogSearching, setCatalogSearching] = useState(false);

  const activeLeaseRef = useRef<{
    deviceId: string | null;
    leaseId: string | null;
    leaseEpoch: number | null;
  }>({
    deviceId: null,
    leaseId: null,
    leaseEpoch: null,
  });
  const tileWatermarksRef = useRef<Map<string, TileMonotonicWatermark>>(new Map());
  const lastStreamSeqRef = useRef<number>(0);
  const pollFailCountRef = useRef<number>(0);
  const lastSyncedTileRevRef = useRef<number>(-1);
  const lastSyncedTokenRef = useRef<string>("");
  const pendingPatchCountRef = useRef<number>(0);
  const localCartEditedRef = useRef<boolean>(false);
  const lastPointerSentMsRef = useRef<number>(0);
  const lastStaffScrollDragMsRef = useRef<number>(0);
  const staffPointerSeqRef = useRef<number>(0);
  const staffClickSeqRef = useRef<number>(0);
  const visualEnabledRef = useRef<boolean>(true);
  const webrtcVideoRef = useRef<HTMLVideoElement | null>(null);
  const webrtcReceiverRef = useRef<{
    sessionId: string;
    pc: RTCPeerConnection;
    dc: RTCDataChannel | null;
    appliedKioskIce: Set<string>;
    iceFlushTimer: number | null;
  } | null>(null);
  const intercomSenderRef = useRef<{
    sessionId: string;
    pc: RTCPeerConnection;
    stream: MediaStream;
    appliedKioskIce: Set<string>;
  } | null>(null);
  const seenEscalationIdsRef = useRef<Set<string>>(new Set());
  const frameTimestampsRef = useRef<number[]>([]);
  const lastMeasuredFrameSeqRef = useRef<number>(0);

  useEffect(() => {
    activeLeaseRef.current = {
      deviceId: selectedDeviceId,
      leaseId: activeLeaseId,
      leaseEpoch: activeLeaseId ? activeLeaseRef.current.leaseEpoch : null,
    };
  }, [selectedDeviceId, activeLeaseId]);

  useEffect(() => {
    visualEnabledRef.current = visualMirrorEnabled;
  }, [visualMirrorEnabled]);

  const teardownWebRtcReceiver = useCallback(() => {
    if (webrtcReceiverRef.current) {
      const { pc, dc, iceFlushTimer } = webrtcReceiverRef.current;
      if (iceFlushTimer !== null) {
        window.clearTimeout(iceFlushTimer);
      }
      try {
        dc?.close();
      } catch {
        // ignore
      }
      try {
        pc.ontrack = null;
        pc.ondatachannel = null;
        pc.onicecandidate = null;
        pc.onconnectionstatechange = null;
        pc.oniceconnectionstatechange = null;
        pc.close();
      } catch {
        // ignore
      }
      webrtcReceiverRef.current = null;
    }
    if (webrtcVideoRef.current) {
      const prevStream = webrtcVideoRef.current.srcObject as MediaStream | null;
      if (prevStream && typeof prevStream.getTracks === "function") {
        for (const t of prevStream.getTracks()) {
          try {
            t.stop();
          } catch {
            // ignore
          }
        }
      }
      webrtcVideoRef.current.srcObject = null;
    }
    setWebrtcConnected(false);
  }, []);

  // Sync live mirror into local editor state monotonically without overwriting in-flight staff edits
  const hydrateEditorFromTile = useCallback((tile: PublicKioskLiveTileView, force = false) => {
    if (!force && pendingPatchCountRef.current > 0) return;
    const tokenChanged =
      Boolean(tile.serverSessionToken) && tile.serverSessionToken !== lastSyncedTokenRef.current;
    if (!force && !tokenChanged && tile.revision <= lastSyncedTileRevRef.current) return;
    lastSyncedTileRevRef.current = tile.revision;
    if (tile.serverSessionToken) lastSyncedTokenRef.current = tile.serverSessionToken;
    setEditLines(tile.cartLines);
    setEditCustomerName(tile.customerName);
    setEditCustomerPhone(tile.customerPhone);
    setEditNotes(tile.notes);
    setEditStagingHint(tile.stagingHint);
    setLockCustomerInput(Boolean(tile.lockCustomerInput));
    setEditPaymentMethodId(tile.paymentChoice?.methodId || "");
    // Avoid scroll feedback loop while staff recently dragged the mirror scroll slider
    if (tile.kioskPointer && Date.now() - lastStaffScrollDragMsRef.current > 1500) {
      setMirrorScrollRatio(tile.kioskPointer.scrollYRatio);
    }
  }, []);

  const syncWebRtcFromTile = useCallback(
    async (tile: PublicKioskLiveTileView) => {
      const webrtc = tile.visualFeed.webrtc;
      if (
        !visualEnabledRef.current ||
        !tile.visualFeed.optIn ||
        tile.visualFeed.mode !== "WEBRTC" ||
        !webrtc?.kioskOfferSdp ||
        typeof window === "undefined" ||
        typeof RTCPeerConnection === "undefined"
      ) {
        if (webrtcReceiverRef.current) teardownWebRtcReceiver();
        return;
      }

      let holder = webrtcReceiverRef.current;
      if (!holder || holder.sessionId !== webrtc.sessionId) {
        teardownWebRtcReceiver();
        const pc = new RTCPeerConnection({
          iceServers: [{ urls: "stun:stun.l.google.com:19302" }],
        });
        const nextHolder = {
          sessionId: webrtc.sessionId,
          pc,
          dc: null as RTCDataChannel | null,
          appliedKioskIce: new Set<string>(),
          iceFlushTimer: null as number | null,
        };
        webrtcReceiverRef.current = nextHolder;
        holder = nextHolder;

        pc.ondatachannel = (evt) => {
          if (evt.channel?.label === "kiosk-control") {
            nextHolder.dc = evt.channel;
          }
        };

        pc.ontrack = (evt) => {
          const stream = evt.streams[0];
          if (webrtcVideoRef.current && stream) {
            webrtcVideoRef.current.srcObject = stream;
            setWebrtcConnected(true);
          }
        };
        pc.oniceconnectionstatechange = () => {
          if (pc.iceConnectionState === "failed" || pc.iceConnectionState === "closed") {
            teardownWebRtcReceiver();
          } else if (pc.iceConnectionState === "disconnected") {
            setWebrtcConnected(false);
          }
        };
        pc.onconnectionstatechange = () => {
          if (pc.connectionState === "failed" || pc.connectionState === "closed") {
            teardownWebRtcReceiver();
          } else if (pc.connectionState === "disconnected") {
            setWebrtcConnected(false);
          }
        };
        const iceQueue: KioskWebRtcIceCandidate[] = [];
        pc.onicecandidate = (evt) => {
          if (evt.candidate?.candidate) {
            iceQueue.push({
              candidate: evt.candidate.candidate,
              sdpMid: evt.candidate.sdpMid ?? null,
              sdpMLineIndex: evt.candidate.sdpMLineIndex ?? null,
            });
            if (nextHolder.iceFlushTimer === null) {
              nextHolder.iceFlushTimer = window.setTimeout(() => {
                nextHolder.iceFlushTimer = null;
                const batch = iceQueue.splice(0, 15);
                if (batch.length === 0 || webrtcReceiverRef.current !== nextHolder) return;
                void fetch("/api/sales/kiosk-live", {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({
                    action: "VISUAL_SIGNAL",
                    deviceId: tile.deviceId,
                    webrtcSessionId: webrtc.sessionId,
                    staffIceCandidates: batch,
                  }),
                }).catch(() => null);
              }, 250);
            }
          }
        };

        try {
          await pc.setRemoteDescription({ type: "offer", sdp: webrtc.kioskOfferSdp });
          const answer = await pc.createAnswer();
          await pc.setLocalDescription(answer);
          if (answer.sdp) {
            await fetch("/api/sales/kiosk-live", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                action: "VISUAL_SIGNAL",
                deviceId: tile.deviceId,
                visualRequested: true,
                webrtcSessionId: webrtc.sessionId,
                staffAnswerSdp: answer.sdp,
              }),
            }).catch(() => null);
          }
        } catch {
          teardownWebRtcReceiver();
          return;
        }
      }

      for (const cand of webrtc.kioskIce || []) {
        if (cand.candidate && !holder.appliedKioskIce.has(cand.candidate)) {
          holder.appliedKioskIce.add(cand.candidate);
          void holder.pc.addIceCandidate(cand).catch(() => null);
        }
      }
    },
    [teardownWebRtcReceiver]
  );

  // Merge incoming tiles monotonically per device so delayed poll/SSE responses NEVER overwrite newer state
  const applyIncomingTiles = useCallback(
    (incomingTiles: PublicKioskLiveTileView[]) => {
      let mergedSelected: PublicKioskLiveTileView | null = null;
      const curDevId = activeLeaseRef.current.deviceId;

      setTiles((prevTiles) => {
        const prevById = new Map(prevTiles.map((t) => [t.deviceId, t]));
        const nextList = incomingTiles.map((inc) => {
          const prev = prevById.get(inc.deviceId);
          const wm = tileWatermarksRef.current.get(inc.deviceId);
          const sameToken = Boolean(wm && wm.serverSessionToken === inc.serverSessionToken);
          const isStaleOrder = Boolean(
            prev &&
              sameToken &&
              (inc.leaseEpoch < wm!.leaseEpoch ||
                (inc.leaseEpoch === wm!.leaseEpoch &&
                  inc.revision < wm!.revision) ||
                (inc.leaseEpoch === wm!.leaseEpoch &&
                  inc.revision === wm!.revision &&
                  (inc.clientStateSeq || 0) < wm!.clientStateSeq) ||
                (inc.leaseEpoch === wm!.leaseEpoch &&
                  inc.revision === wm!.revision &&
                  (inc.clientStateSeq || 0) === wm!.clientStateSeq &&
                  inc.visualFeed.frameSeq < wm!.frameSeq))
          );
          if (isStaleOrder && prev) {
            if (inc.deviceId === curDevId) mergedSelected = prev;
            return prev;
          }
          tileWatermarksRef.current.set(inc.deviceId, {
            serverSessionToken: inc.serverSessionToken || "",
            revision: inc.revision,
            leaseEpoch: inc.leaseEpoch || 0,
            clientStateSeq: inc.clientStateSeq || 0,
            frameSeq: inc.visualFeed.frameSeq || 0,
          });
          if (inc.deviceId === curDevId) mergedSelected = inc;
          return inc;
        });
        return nextList;
      });

      const target = mergedSelected || incomingTiles.find((t) => t.deviceId === curDevId) || null;
      // Trigger WebAudio counter chime on brand-new customer help request escalation
      for (const t of incomingTiles) {
        const key = t.aiEscalation?.active ? `${t.deviceId}:${t.aiEscalation.requestedAt}` : "";
        if (key && !seenEscalationIdsRef.current.has(key)) {
          seenEscalationIdsRef.current.add(key);
          playStaffHelpRequestChime();
          onToast(`🔔 طلب مساعدة فوري من شاشة: ${t.deviceLabel}`);
        }
      }
      if (target) {
        // Compute live FPS & latency from frame sequence arrivals
        const fSeq = target.visualFeed.frameSeq || 0;
        if (fSeq > lastMeasuredFrameSeqRef.current) {
          lastMeasuredFrameSeqRef.current = fSeq;
          const now = Date.now();
          const stamps = frameTimestampsRef.current;
          stamps.push(now);
          while (stamps.length > 10 || (stamps.length > 1 && now - stamps[0] > 5000)) {
            stamps.shift();
          }
          if (stamps.length >= 2) {
            const spanSec = Math.max(0.2, (stamps[stamps.length - 1] - stamps[0]) / 1000);
            setTelemetryFps(Math.round(((stamps.length - 1) / spanSec) * 10) / 10);
          }
          if (target.visualFeed.capturedAt) {
            const capMs = Date.parse(target.visualFeed.capturedAt);
            if (Number.isFinite(capMs)) {
              setTelemetryLatencyMs(Math.max(12, Math.min(9999, now - capMs)));
            }
          }
        }
        // Apply kiosk-side WebRTC intercom answer / ICE if intercom call is active
        const ic = target.intercom;
        if (ic && intercomSenderRef.current && intercomSenderRef.current.sessionId === ic.sessionId) {
          const pc = intercomSenderRef.current.pc;
          if (ic.kioskAnswerSdp && pc.signalingState === "have-local-offer") {
            void pc
              .setRemoteDescription({ type: "answer", sdp: ic.kioskAnswerSdp })
              .catch(() => null);
          }
          for (const cand of ic.kioskIce || []) {
            if (cand.candidate && !intercomSenderRef.current.appliedKioskIce.has(cand.candidate)) {
              intercomSenderRef.current.appliedKioskIce.add(cand.candidate);
              void pc.addIceCandidate(cand).catch(() => null);
            }
          }
        }
        // Continuously mirror exact live cart items, counts, totals, and step (zero 0-item/0-total drift!)
        hydrateEditorFromTile(target, false);
        void syncWebRtcFromTile(target);
      }
    },
    [hydrateEditorFromTile, syncWebRtcFromTile, onToast]
  );

  const fetchTilesSnapshot = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/sales/kiosk-live", { cache: "no-store" }).catch(() => null);
      if (!res?.ok) {
        pollFailCountRef.current += 1;
        if (pollFailCountRef.current >= 2) {
          setStreamHealth("degraded");
        }
        return;
      }
      pollFailCountRef.current = 0;
      const d = (await res.json().catch(() => null)) as {
        tiles?: PublicKioskLiveTileView[];
        canTakeOver?: boolean;
      } | null;
      if (Array.isArray(d?.tiles)) applyIncomingTiles(d.tiles);
      if (typeof d?.canTakeOver === "boolean") setCanTakeOver(d.canTakeOver);
      setStreamHealth((prev) => (prev === "degraded" ? "snapshot-only" : prev));
    } finally {
      setLoading(false);
    }
  }, [applyIncomingTiles]);

  // Connect to tenant-scoped SSE live stream with explicit exponential backoff reconnect + Last-Event-ID resync
  useEffect(() => {
    let active = true;
    let es: EventSource | null = null;
    let reconnectTimer: number | null = null;
    let backoffMs = 1500;

    Promise.resolve().then(() => {
      if (active) void fetchTilesSnapshot();
    });

    const connectSse = () => {
      if (!active || typeof window === "undefined") return;
      if (typeof window.EventSource === "undefined") {
        setStreamHealth("snapshot-only");
        return;
      }
      try {
        es?.close();
        const qs =
          lastStreamSeqRef.current > 0
            ? `?stream=1&lastEventId=${lastStreamSeqRef.current}`
            : "?stream=1";
        es = new EventSource(`/api/sales/kiosk-live${qs}`);
        es.onopen = () => {
          if (!active) return;
          backoffMs = 1500;
          pollFailCountRef.current = 0;
          setStreamHealth("live");
        };
        es.addEventListener("kiosk_live", (evt) => {
          if (!active) return;
          try {
            const msgEvt = evt as MessageEvent;
            const parsed = JSON.parse(msgEvt.data) as {
              streamSeq?: number;
              tiles?: PublicKioskLiveTileView[];
              canTakeOver?: boolean;
            };
            if (typeof parsed.streamSeq === "number" && parsed.streamSeq > lastStreamSeqRef.current) {
              lastStreamSeqRef.current = parsed.streamSeq;
            }
            if (Array.isArray(parsed.tiles)) applyIncomingTiles(parsed.tiles);
            if (typeof parsed.canTakeOver === "boolean") setCanTakeOver(parsed.canTakeOver);
            setStreamHealth("live");
          } catch {
            // ignore malformed event
          }
        });
        es.onerror = () => {
          if (!active) return;
          es?.close();
          es = null;
          setStreamHealth(pollFailCountRef.current >= 2 ? "degraded" : "reconnecting");
          if (reconnectTimer === null) {
            // Jittered exponential backoff (0.75x..1.25x) prevents reconnect storms on restarts
            const waitMs = Math.max(800, Math.round(backoffMs * (0.75 + Math.random() * 0.5)));
            backoffMs = Math.min(12_000, Math.round(backoffMs * 1.8));
            reconnectTimer = window.setTimeout(() => {
              reconnectTimer = null;
              if (!active) return;
              void fetchTilesSnapshot();
              connectSse();
            }, waitMs);
          }
        };
      } catch {
        setStreamHealth("snapshot-only");
      }
    };

    connectSse();

    // Light safety polling fallback when SSE reconnects or for fresh secondsSinceLastTouch
    const pollId = window.setInterval(() => {
      if (active) void fetchTilesSnapshot();
    }, 5000);

    return () => {
      active = false;
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      es?.close();
      window.clearInterval(pollId);
    };
  }, [fetchTilesSnapshot, applyIncomingTiles]);

  // Auto-release active takeover lease & shadow presence cleanly on tab close / disconnect
  useEffect(() => {
    const releaseOnUnload = () => {
      const { deviceId, leaseId } = activeLeaseRef.current;
      if (!deviceId) return;
      const sendBeaconJson = (payload: Record<string, unknown>) => {
        const body = JSON.stringify(payload);
        if (typeof navigator !== "undefined" && typeof navigator.sendBeacon === "function") {
          navigator.sendBeacon("/api/sales/kiosk-live", body);
        } else {
          void fetch("/api/sales/kiosk-live", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body,
            keepalive: true,
          }).catch(() => null);
        }
      };
      if (leaseId) {
        sendBeaconJson({
          action: "TAKEOVER_RELEASE",
          deviceId,
          sessionLeaseId: leaseId,
          reason: "انقطاع اتصال أو إغلاق تبويب الموظف",
        });
      }
      sendBeaconJson({ action: "SHADOW_CLOSE", deviceId });
    };
    window.addEventListener("pagehide", releaseOnUnload);
    window.addEventListener("beforeunload", releaseOnUnload);
    return () => {
      window.removeEventListener("pagehide", releaseOnUnload);
      window.removeEventListener("beforeunload", releaseOnUnload);
      teardownWebRtcReceiver();
    };
  }, [teardownWebRtcReceiver]);

  const selectedTile = useMemo(
    () => (selectedDeviceId ? tiles.find((t) => t.deviceId === selectedDeviceId) || null : null),
    [tiles, selectedDeviceId]
  );

  const pipTile = useMemo(
    () => (pipDeviceId ? tiles.find((t) => t.deviceId === pipDeviceId) || null : null),
    [tiles, pipDeviceId]
  );

  // Open camera-like Shadow View (logs KIOSK_SHADOW_OPEN & starts viewer presence heartbeat)
  const handleOpenShadowTile = useCallback(
    async (tile: PublicKioskLiveTileView) => {
      teardownWebRtcReceiver();
      setSelectedDeviceId(tile.deviceId);
      setLeaseConflictMsg(null);
      setVisualMirrorEnabled(true);
      localCartEditedRef.current = false;
      lastSyncedTileRevRef.current = -1;
      hydrateEditorFromTile(tile, true);
      if (tile.takeover?.isMine && tile.takeover.sessionLeaseId) {
        setActiveLeaseId(tile.takeover.sessionLeaseId);
        setLeaseExpiresAt(tile.takeover.expiresAt);
      } else {
        setActiveLeaseId(null);
        setLeaseExpiresAt(null);
      }

      const res = await fetch("/api/sales/kiosk-live", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "SHADOW_OPEN",
          deviceId: tile.deviceId,
          visualRequested: true,
        }),
      }).catch(() => null);
      if (res?.ok) {
        const d = (await res.json().catch(() => null)) as { tile?: PublicKioskLiveTileView } | null;
        if (d?.tile) {
          setTiles((prev) => prev.map((x) => (x.deviceId === d.tile!.deviceId ? d.tile! : x)));
          hydrateEditorFromTile(d.tile, true);
          void syncWebRtcFromTile(d.tile);
        }
      }
    },
    [hydrateEditorFromTile, syncWebRtcFromTile, teardownWebRtcReceiver]
  );

  const teardownIntercom = useCallback(async () => {
    const devId = activeLeaseRef.current.deviceId;
    if (intercomSenderRef.current) {
      const { pc, stream } = intercomSenderRef.current;
      try {
        for (const t of stream.getTracks()) t.stop();
      } catch {
        // ignore
      }
      try {
        pc.close();
      } catch {
        // ignore
      }
      intercomSenderRef.current = null;
    }
    setIntercomActive(false);
    if (devId) {
      await fetch("/api/sales/kiosk-live", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "INTERCOM_SIGNAL", deviceId: devId, active: false }),
      }).catch(() => null);
    }
  }, []);

  // Load tenant payment methods once for remote POS dock selector
  useEffect(() => {
    let active = true;
    fetch("/api/sales/gate-queue?action=status", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { paymentMethods?: Array<{ id: string; labelAr: string; channelType: string }> } | null) => {
        if (active && Array.isArray(d?.paymentMethods)) {
          setPaymentMethods(d.paymentMethods);
        }
      })
      .catch(() => null);
    return () => {
      active = false;
    };
  }, []);

  const handleCloseShadowPanel = useCallback(async () => {
    const devId = selectedDeviceId;
    const leaseId = activeLeaseId;
    void teardownIntercom();
    teardownWebRtcReceiver();
    setSelectedDeviceId(null);
    setActiveLeaseId(null);
    setLeaseExpiresAt(null);
    setLeaseConflictMsg(null);
    setCatalogQuery("");
    setCatalogHits([]);
    setLockCustomerInput(false);
    setLocalStaffCursor({ xRatio: 0.5, yRatio: 0.5, visible: false });
    setLocalRipple(null);
    frameTimestampsRef.current = [];
    lastMeasuredFrameSeqRef.current = 0;
    setTelemetryFps(0);
    setTelemetryLatencyMs(null);
    localCartEditedRef.current = false;
    lastSyncedTileRevRef.current = -1;

    if (devId && leaseId) {
      await fetch("/api/sales/kiosk-live", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "TAKEOVER_RELEASE",
          deviceId: devId,
          sessionLeaseId: leaseId,
          reason: "إغلاق لوحة المراقبة المباشرة",
        }),
      }).catch(() => null);
    }
    if (devId) {
      await fetch("/api/sales/kiosk-live", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "SHADOW_CLOSE", deviceId: devId }),
      }).catch(() => null);
    }
    void fetchTilesSnapshot();
  }, [selectedDeviceId, activeLeaseId, fetchTilesSnapshot, teardownWebRtcReceiver, teardownIntercom]);

  // 1-click pickup: opens live stream AND acquires Takeover immediately (zero customer permission prompt)
  const handleInstantPickup = useCallback(
    async (tile: PublicKioskLiveTileView) => {
      await handleOpenShadowTile(tile);
      if (readOnly || !canTakeOver || !tile.allowStaffTakeover) return;
      const res = await fetch("/api/sales/kiosk-live", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "TAKEOVER_ACQUIRE", deviceId: tile.deviceId }),
      }).catch(() => null);
      if (!res) return;
      const d = (await res.json().catch(() => ({}))) as {
        code?: string;
        error?: string;
        sessionLeaseId?: string;
        leaseEpoch?: number;
        expiresAt?: string;
        tile?: PublicKioskLiveTileView;
      };
      if (res.status === 409 || d.code === "LEASE_HELD") {
        setLeaseConflictMsg(d.error || "الشاشة قيد المساعدة حالياً من قِبل موظف آخر.");
        return;
      }
      if (res.ok && d.sessionLeaseId) {
        activeLeaseRef.current.leaseEpoch = typeof d.leaseEpoch === "number" ? d.leaseEpoch : null;
        setActiveLeaseId(d.sessionLeaseId);
        setLeaseExpiresAt(d.expiresAt || null);
        if (d.tile) {
          setTiles((prev) => prev.map((x) => (x.deviceId === d.tile!.deviceId ? d.tile! : x)));
          hydrateEditorFromTile(d.tile, true);
        }
        onToast(`⚡ تم استلام شاشة (${tile.deviceLabel}) والتحكم بها فوراً`);
      }
    },
    [handleOpenShadowTile, readOnly, canTakeOver, hydrateEditorFromTile, onToast]
  );

  const handleToggleCustomerTouchLock = useCallback(async () => {
    if (!selectedDeviceId || !activeLeaseId) return;
    const nextLocked = !lockCustomerInput;
    setLockCustomerInput(nextLocked);
    const res = await fetch("/api/sales/kiosk-live", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "TAKEOVER_LOCK_INPUT",
        deviceId: selectedDeviceId,
        sessionLeaseId: activeLeaseId,
        ...(activeLeaseRef.current.leaseEpoch ? { leaseEpoch: activeLeaseRef.current.leaseEpoch } : {}),
        locked: nextLocked,
      }),
    }).catch(() => null);
    if (res?.ok) {
      onToast(nextLocked ? "🔒 تم قفل لمس العميل مؤقتاً أثناء تعديل السلة" : "🔓 تم السماح للعميل بالتفاعل مجدداً");
    } else {
      setLockCustomerInput(!nextLocked);
    }
  }, [selectedDeviceId, activeLeaseId, lockCustomerInput, onToast]);

  const handleSendRemoteKey = useCallback(
    async (opts: {
      key: string;
      text?: string;
      target?: "active" | "search" | "barcode";
      replace?: boolean;
      submit?: boolean;
    }) => {
      const devId = activeLeaseRef.current.deviceId;
      const leaseId = activeLeaseRef.current.leaseId;
      if (!devId || !leaseId) return;
      const dc = webrtcReceiverRef.current?.dc;
      const seq = Date.now();
      if (dc && dc.readyState === "open") {
        try {
          dc.send(JSON.stringify({ type: "key", event: { seq, ...opts, at: new Date().toISOString() } }));
        } catch {
          // fallback to HTTP below
        }
      }
      await fetch("/api/sales/kiosk-live", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "TAKEOVER_KEY",
          deviceId: devId,
          sessionLeaseId: leaseId,
          ...(activeLeaseRef.current.leaseEpoch ? { leaseEpoch: activeLeaseRef.current.leaseEpoch } : {}),
          ...opts,
        }),
      }).catch(() => null);
    },
    []
  );

  const handleSendQuickBanner = useCallback(
    async (text: string, tone: "info" | "success" | "warning" = "info") => {
      if (!selectedDeviceId || !text.trim()) return;
      const res = await fetch("/api/sales/kiosk-live", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "QUICK_BANNER",
          deviceId: selectedDeviceId,
          text: text.trim(),
          tone,
          ttlSec: 45,
        }),
      }).catch(() => null);
      if (res?.ok) {
        setCustomBannerText("");
        onToast(`📢 تم عرض الرسالة على شاشة الكشك: ${text.trim()}`);
      }
    },
    [selectedDeviceId, onToast]
  );

  const handleClearQuickBanner = useCallback(async () => {
    if (!selectedDeviceId) return;
    await fetch("/api/sales/kiosk-live", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "QUICK_BANNER_CLEAR", deviceId: selectedDeviceId }),
    }).catch(() => null);
  }, [selectedDeviceId]);

  const handleToggleIntercom = useCallback(async () => {
    if (!selectedDeviceId) return;
    if (intercomActive) {
      await teardownIntercom();
      onToast("تم إنهاء النداء الصوتي");
      return;
    }
    if (
      typeof navigator === "undefined" ||
      !navigator.mediaDevices ||
      typeof navigator.mediaDevices.getUserMedia !== "function" ||
      typeof RTCPeerConnection === "undefined"
    ) {
      onToast("النداء الصوتي غير مدعوم على هذا المتصفح — استخدم الرسائل الفورية للكشك.");
      return;
    }
    setIntercomBusy(true);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
      const sessionId = `icm_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
      const pc = new RTCPeerConnection({
        iceServers: [{ urls: "stun:stun.l.google.com:19302" }],
      });
      stream.getAudioTracks().forEach((track) => pc.addTrack(track, stream));
      intercomSenderRef.current = { sessionId, pc, stream, appliedKioskIce: new Set() };

      pc.onicecandidate = (evt) => {
        if (evt.candidate?.candidate && intercomSenderRef.current?.sessionId === sessionId) {
          void fetch("/api/sales/kiosk-live", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              action: "INTERCOM_SIGNAL",
              deviceId: selectedDeviceId,
              sessionId,
              active: true,
              staffIceCandidates: [
                {
                  candidate: evt.candidate.candidate,
                  sdpMid: evt.candidate.sdpMid ?? null,
                  sdpMLineIndex: evt.candidate.sdpMLineIndex ?? null,
                },
              ],
            }),
          }).catch(() => null);
        }
      };

      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      await fetch("/api/sales/kiosk-live", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "INTERCOM_SIGNAL",
          deviceId: selectedDeviceId,
          sessionId,
          active: true,
          staffOfferSdp: offer.sdp,
        }),
      });
      setIntercomActive(true);
      onToast("🎙️ النداء الصوتي المباشر مع شاشة الكشك نشط الآن");
    } catch {
      onToast("تعذر الوصول للميكروفون — يمكنك استخدام أزرار الرسائل الفورية للكشك.");
    } finally {
      setIntercomBusy(false);
    }
  }, [selectedDeviceId, intercomActive, teardownIntercom, onToast]);

  const handleRemoteRecovery = useCallback(
    async (kind: "RELOAD_CATALOG" | "RELOAD_PAGE" | "MAINTENANCE_ON" | "MAINTENANCE_OFF") => {
      if (!selectedDeviceId || busyAction) return;
      setBusyAction(`recovery_${kind}`);
      try {
        const res = await fetch("/api/sales/kiosk-live", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "REMOTE_RECOVERY", deviceId: selectedDeviceId, kind }),
        });
        if (res.ok) {
          const msg =
            kind === "MAINTENANCE_ON"
              ? "🔒 تم تفعيل قفل الصيانة على شاشة الكشك"
              : kind === "MAINTENANCE_OFF"
                ? "✅ تم إلغاء قفل الصيانة واستئناف عمل الشاشة"
                : "🔄 تم إرسال أمر تحديث شاشة الكشك عن بُعد";
          onToast(msg);
          void fetchTilesSnapshot();
        }
      } finally {
        setBusyAction(null);
      }
    },
    [selectedDeviceId, busyAction, fetchTilesSnapshot, onToast]
  );

  const handleRemoteCartReset = useCallback(async () => {
    if (!selectedDeviceId || busyAction) return;
    setBusyAction("reset_cart");
    try {
      const res = await fetch("/api/sales/kiosk-live", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "REMOTE_CART_RESET",
          deviceId: selectedDeviceId,
          returnToAttract: true,
        }),
      });
      const d = (await res.json().catch(() => ({}))) as { tile?: PublicKioskLiveTileView; error?: string };
      if (!res.ok) {
        onToast(d.error || "تعذر إعادة ضبط السلة");
        return;
      }
      if (d.tile) {
        setTiles((prev) => prev.map((x) => (x.deviceId === d.tile!.deviceId ? d.tile! : x)));
        hydrateEditorFromTile(d.tile, true);
      }
      onToast("🧹 تم مسح السلة وإعادة شاشة الكشك لوضع الاستعداد");
    } finally {
      setBusyAction(null);
    }
  }, [selectedDeviceId, busyAction, hydrateEditorFromTile, onToast]);

  const toggleDockedDevice = useCallback((deviceId: string) => {
    setDockedDeviceIds((prev) => {
      if (prev.includes(deviceId)) return prev.filter((id) => id !== deviceId);
      if (prev.length >= 4) return [...prev.slice(1), deviceId];
      return [...prev, deviceId];
    });
    setSplitWallMode(true);
  }, []);

  const handleToggleVisualMirror = useCallback(async () => {
    if (!selectedDeviceId) return;
    const next = !visualMirrorEnabled;
    setVisualMirrorEnabled(next);
    if (!next) teardownWebRtcReceiver();
    const res = await fetch("/api/sales/kiosk-live", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "VISUAL_SIGNAL",
        deviceId: selectedDeviceId,
        visualRequested: next,
        resetWebrtc: !next,
      }),
    }).catch(() => null);
    if (res?.ok) {
      const d = (await res.json().catch(() => null)) as { tile?: PublicKioskLiveTileView } | null;
      if (d?.tile) {
        setTiles((prev) => prev.map((x) => (x.deviceId === d.tile!.deviceId ? d.tile! : x)));
      }
    }
  }, [selectedDeviceId, visualMirrorEnabled, teardownWebRtcReceiver]);

  // Keep shadow viewer presence & active takeover lease alive with jitter-tolerant 12s heartbeats (against 60s TTL)
  useEffect(() => {
    if (!selectedDeviceId) return;
    const id = window.setInterval(() => {
      void fetch("/api/sales/kiosk-live", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "SHADOW_HEARTBEAT",
          deviceId: selectedDeviceId,
          visualRequested: visualEnabledRef.current,
        }),
      }).catch(() => null);

      const curLease = activeLeaseRef.current.leaseId;
      const curEpoch = activeLeaseRef.current.leaseEpoch;
      if (curLease) {
        const sendTakeoverHb = async (attempt: number): Promise<void> => {
          try {
            const r = await fetch("/api/sales/kiosk-live", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                action: "TAKEOVER_HEARTBEAT",
                deviceId: selectedDeviceId,
                sessionLeaseId: curLease,
                ...(curEpoch ? { leaseEpoch: curEpoch } : {}),
              }),
            });
            if (r.status === 409) {
              setActiveLeaseId(null);
              setLeaseExpiresAt(null);
              setLocalStaffCursor({ xRatio: 0.5, yRatio: 0.5, visible: false });
              setLeaseConflictMsg(
                "انتهت مهلة جلسة التحكم أو استحوذ عليها موظف آخر (409 LEASE_HELD)."
              );
              return;
            }
            if (!r.ok && attempt === 0) {
              window.setTimeout(() => void sendTakeoverHb(1), 1500);
              return;
            }
            const d = (await r.json().catch(() => null)) as {
              expiresAt?: string;
              leaseEpoch?: number;
            } | null;
            if (d?.expiresAt) setLeaseExpiresAt(d.expiresAt);
            if (typeof d?.leaseEpoch === "number") {
              activeLeaseRef.current.leaseEpoch = d.leaseEpoch;
            }
          } catch {
            // Single jitter retry on transient network drop without prematurely dropping activeLeaseId
            if (attempt === 0) {
              window.setTimeout(() => void sendTakeoverHb(1), 1500);
            }
          }
        };
        void sendTakeoverHb(0);
      }
    }, 12_000);
    return () => window.clearInterval(id);
  }, [selectedDeviceId]);

  // Acquire optimistic Co-Pilot Takeover lease
  async function handleAcquireTakeover() {
    if (!selectedTile || busyAction) return;
    setBusyAction("takeover_acquire");
    setLeaseConflictMsg(null);
    try {
      const res = await fetch("/api/sales/kiosk-live", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "TAKEOVER_ACQUIRE", deviceId: selectedTile.deviceId }),
      });
      const d = (await res.json().catch(() => ({}))) as {
        code?: string;
        error?: string;
        heldBy?: string | null;
        sessionLeaseId?: string;
        leaseEpoch?: number;
        expiresAt?: string;
        tile?: PublicKioskLiveTileView;
      };
      if (res.status === 409 || d.code === "LEASE_HELD") {
        setLeaseConflictMsg(
          d.error ||
            `الشاشة قيد المساعدة حالياً من قِبل (${d.heldBy || "موظف آخر"}) — تعذر الاستحواذ المتزامن.`
        );
        return;
      }
      if (!res.ok || !d.sessionLeaseId) {
        onToast(d.error || "تعذر تفعيل التحكم في شاشة الكشك");
        return;
      }
      activeLeaseRef.current.leaseEpoch = typeof d.leaseEpoch === "number" ? d.leaseEpoch : null;
      setActiveLeaseId(d.sessionLeaseId);
      setLeaseExpiresAt(d.expiresAt || null);
      localCartEditedRef.current = false;
      if (d.tile) {
        setTiles((prev) => prev.map((x) => (x.deviceId === d.tile!.deviceId ? d.tile! : x)));
        hydrateEditorFromTile(d.tile, true);
        void syncWebRtcFromTile(d.tile);
      }
      onToast(`✅ تم تفعيل التحكم ومساعدة العميل على ${selectedTile.deviceLabel}`);
    } finally {
      setBusyAction(null);
    }
  }

  // Push co-pilot state patch to server & live kiosk screen (tracks pending count so SSE never clobbers in-flight edits)
  async function pushTakeoverPatch(next: {
    cartLines?: KioskLiveCartLine[];
    customerName?: string;
    customerPhone?: string;
    notes?: string;
    stagingHint?: "COUNTER_PICKUP" | "WAREHOUSE_STAGING";
    paymentChoice?: {
      methodId: string | null;
      labelAr: string | null;
      channelType: string | null;
      reference: string | null;
    };
  }) {
    if (!selectedTile || !activeLeaseId) return;
    if (next.cartLines !== undefined) localCartEditedRef.current = true;
    pendingPatchCountRef.current += 1;
    try {
      const res = await fetch("/api/sales/kiosk-live", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "TAKEOVER_PATCH",
          deviceId: selectedTile.deviceId,
          sessionLeaseId: activeLeaseId,
          ...(activeLeaseRef.current.leaseEpoch
            ? { leaseEpoch: activeLeaseRef.current.leaseEpoch }
            : {}),
          ...next,
        }),
      }).catch(() => null);
      if (!res) return;
      const d = (await res.json().catch(() => ({}))) as {
        code?: string;
        error?: string;
        tile?: PublicKioskLiveTileView;
      };
      if (res.status === 409 || d.code === "LEASE_HELD") {
        setActiveLeaseId(null);
        setLeaseConflictMsg(d.error || "انتهت جلسة التحكم أو استحوذ عليها موظف آخر.");
        return;
      }
      if (d.tile) {
        setTiles((prev) => prev.map((x) => (x.deviceId === d.tile!.deviceId ? d.tile! : x)));
        if (pendingPatchCountRef.current <= 1) {
          lastSyncedTileRevRef.current = d.tile.revision;
          setEditLines(d.tile.cartLines);
        }
      }
    } finally {
      pendingPatchCountRef.current = Math.max(0, pendingPatchCountRef.current - 1);
    }
  }

  // Stream staff co-pilot cursor coordinates, scroll offset, and click ripples during active Take Over
  const sendStaffPointer = useCallback(
    async (opts: {
      xRatio: number;
      yRatio: number;
      scrollYRatio?: number;
      visible?: boolean;
      click?: boolean;
    }) => {
      const devId = activeLeaseRef.current.deviceId;
      const leaseId = activeLeaseRef.current.leaseId;
      if (!devId || !leaseId) return;

      const nowMs = Date.now();
      if (!opts.click && opts.visible !== false && nowMs - lastPointerSentMsRef.current < 120) {
        return;
      }
      lastPointerSentMsRef.current = nowMs;

      let clickRipple: { seq: number; xRatio: number; yRatio: number } | null = null;
      if (opts.click) {
        staffClickSeqRef.current += 1;
        clickRipple = {
          seq: staffClickSeqRef.current,
          xRatio: opts.xRatio,
          yRatio: opts.yRatio,
        };
        setLocalRipple(clickRipple);
        const rippleSeq = clickRipple.seq;
        window.setTimeout(() => {
          setLocalRipple((cur) => (cur?.seq === rippleSeq ? null : cur));
        }, 850);
      }

      // Instant sub-50ms echo over WebRTC DataChannel when connected
      const dc = webrtcReceiverRef.current?.dc;
      if (dc && dc.readyState === "open") {
        try {
          dc.send(
            JSON.stringify({
              type: "pointer",
              xRatio: opts.xRatio,
              yRatio: opts.yRatio,
              scrollYRatio: opts.scrollYRatio ?? mirrorScrollRatio,
              visible: opts.visible !== false,
              clickRipple,
            })
          );
        } catch {
          // continue to HTTP fallback below
        }
      }

      staffPointerSeqRef.current += 1;
      const res = await fetch("/api/sales/kiosk-live", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "TAKEOVER_POINTER",
          deviceId: devId,
          sessionLeaseId: leaseId,
          pointer: {
            pointerSeq: staffPointerSeqRef.current,
            xRatio: opts.xRatio,
            yRatio: opts.yRatio,
            scrollYRatio: opts.scrollYRatio ?? mirrorScrollRatio,
            visible: opts.visible !== false,
            clickRipple,
          },
        }),
      }).catch(() => null);
      if (res?.status === 409) {
        setActiveLeaseId(null);
        setLeaseConflictMsg("انتهت جلسة التحكم أو استحوذ عليها موظف آخر (409 LEASE_HELD).");
      }
    },
    [mirrorScrollRatio]
  );

  async function handleReleaseTakeover() {
    if (!selectedTile || !activeLeaseId || busyAction) return;
    setBusyAction("takeover_release");
    try {
      const res = await fetch("/api/sales/kiosk-live", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "TAKEOVER_RELEASE",
          deviceId: selectedTile.deviceId,
          sessionLeaseId: activeLeaseId,
          reason: "إنهاء يدوي من الموظف",
        }),
      });
      const d = (await res.json().catch(() => ({}))) as { tile?: PublicKioskLiveTileView };
      setActiveLeaseId(null);
      setLeaseExpiresAt(null);
      setLocalStaffCursor({ xRatio: 0.5, yRatio: 0.5, visible: false });
      localCartEditedRef.current = false;
      if (d.tile) {
        setTiles((prev) => prev.map((x) => (x.deviceId === d.tile!.deviceId ? d.tile! : x)));
        hydrateEditorFromTile(d.tile, true);
      }
      onToast("تم إنهاء التحكم وإعادة الشاشة للعميل");
    } finally {
      setBusyAction(null);
    }
  }

  async function handleSubmitTakeoverOrder() {
    if (!selectedTile || !activeLeaseId || busyAction) return;
    setBusyAction("takeover_submit");
    try {
      // Flush latest edits before submitting (never overwrite non-empty server cart with stale empty state)
      const effectiveLines =
        localCartEditedRef.current || editLines.length > 0 ? editLines : selectedTile.cartLines;
      await pushTakeoverPatch({
        cartLines: effectiveLines,
        customerName: editCustomerName,
        customerPhone: editCustomerPhone,
        notes: editNotes,
        stagingHint: editStagingHint,
      });

      const res = await fetch("/api/sales/kiosk-live", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "TAKEOVER_SUBMIT",
          deviceId: selectedTile.deviceId,
          sessionLeaseId: activeLeaseId,
        }),
      });
      const d = (await res.json().catch(() => ({}))) as {
        error?: string;
        code?: string;
        ticket?: { queueToken: string; requestNumber: string };
        tile?: PublicKioskLiveTileView;
      };
      if (!res.ok) {
        if (res.status === 409 && d.code === "LEASE_HELD") {
          setActiveLeaseId(null);
          setLeaseConflictMsg(d.error || "تعارض في جلسة التحكم.");
        } else {
          onToast(d.error || "تعذر إرسال طلب العميل");
        }
        return;
      }
      setActiveLeaseId(null);
      setLeaseExpiresAt(null);
      localCartEditedRef.current = false;
      if (d.tile) {
        setTiles((prev) => prev.map((x) => (x.deviceId === d.tile!.deviceId ? d.tile! : x)));
        hydrateEditorFromTile(d.tile, true);
      }
      onToast(`✅ تم إرسال الطلب (${d.ticket?.queueToken || ""}) نيابةً عن العميل وعرض الإيصال على شاشة الكشك`);
      await onRefreshQueue?.();
    } finally {
      setBusyAction(null);
    }
  }

  async function handleCloneToDirectSales() {
    if (!selectedTile || busyAction) return;
    setBusyAction("clone_direct");
    try {
      if (activeLeaseId && (localCartEditedRef.current || editLines.length > 0)) {
        await pushTakeoverPatch({
          cartLines: editLines,
          customerName: editCustomerName,
          customerPhone: editCustomerPhone,
          notes: editNotes,
          stagingHint: editStagingHint,
        });
      }
      const res = await fetch("/api/sales/kiosk-live", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "CLONE_TO_DIRECT_SALES",
          deviceId: selectedTile.deviceId,
          softHoldEnabled: softHoldOnClone,
        }),
      });
      const d = (await res.json().catch(() => ({}))) as {
        error?: string;
        draftId?: string;
        draftNumber?: string;
      };
      if (!res.ok || !d.draftId) {
        onToast(d.error || "تعذر نسخ سلة الكشك إلى فاتورة بيع مباشر");
        return;
      }
      onToast(`✅ تم نسخ السلة إلى مسودة بيع مباشر (${d.draftNumber || ""}) مع حفظ أسعار الكتالوج`);
      await handleCloseShadowPanel();
      onOpenDraftInComposer(d.draftId);
    } finally {
      setBusyAction(null);
    }
  }

  // Typeahead search for adding catalog items while in Take Over mode
  useEffect(() => {
    const q = catalogQuery.trim();
    if (!activeLeaseId || q.length < 1) {
      return;
    }
    let cancelled = false;
    const t = window.setTimeout(() => {
      setCatalogSearching(true);
      fetch(
        `/api/inventory/items?mode=typeahead&sectorType=COMMERCIAL&q=${encodeURIComponent(q)}&limit=12`,
        { cache: "no-store" }
      )
        .then((r) => (r.ok ? r.json() : null))
        .then((d: { items?: CatalogTypeaheadItem[] } | null) => {
          if (!cancelled) setCatalogHits(Array.isArray(d?.items) ? d.items : []);
        })
        .catch(() => null)
        .finally(() => {
          if (!cancelled) setCatalogSearching(false);
        });
    }, 180);
    return () => {
      cancelled = true;
      window.clearTimeout(t);
    };
  }, [catalogQuery, activeLeaseId]);

  const visibleCatalogHits = activeLeaseId && catalogQuery.trim().length > 0 ? catalogHits : [];

  function addCatalogHitToTakeoverCart(item: CatalogTypeaheadItem) {
    const tier = item.unitTiers[0] || {
      unitId: item.baseUnitId,
      unitCode: item.baseUnit.code,
      unitLabel: item.baseUnit.nameAr,
      multiplierToBase: 1,
      unitPrice: item.retailPrice || item.wholesalePrice || 0,
    };
    const nextLine: KioskLiveCartLine = {
      key: nextTakeoverLineKey(),
      itemId: item.id,
      sku: item.sku,
      description: item.nameAr,
      unitId: tier.unitId,
      unitCode: tier.unitCode,
      unitLabel: tier.unitLabel,
      customUnitLabel: "",
      factorToBase: tier.multiplierToBase || 1,
      pricingMode: "QTY",
      requestedAmount: null,
      quantity: 1,
      unitPrice: tier.unitPrice,
      lineTotal: tier.unitPrice,
      isUnlistedCustom: false,
      notes: "",
    };
    const nextLines = [...editLines, nextLine];
    setEditLines(nextLines);
    setCatalogQuery("");
    setCatalogHits([]);
    void pushTakeoverPatch({ cartLines: nextLines });
  }

  const displayedLines = activeLeaseId
    ? editLines
    : selectedTile?.cartLines || [];
  const displayedCount = displayedLines.length;
  const displayedTotal = displayedLines.reduce(
    (s, l) =>
      s + (l.lineTotal > 0 ? l.lineTotal : Math.round(l.quantity * l.unitPrice * 100) / 100),
    0
  );

  if (tiles.length === 0) return null;

  const counts = {
    online: tiles.filter((t) => t.status === "online").length,
    stalled: tiles.filter((t) => t.status === "stalled").length,
    in_takeover: tiles.filter((t) => t.status === "in_takeover").length,
    idle: tiles.filter((t) => t.status === "idle").length,
  };

  return (
    <div
      data-testid="kiosk-cctv-wall-strip"
      className="card-surface rounded-2xl p-3.5 border border-slate-200 dark:border-slate-800 space-y-3"
    >
      {/* Compact CCTV Wall Header */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2 font-black text-xs sm:text-sm">
          <Radio
            className={`w-4 h-4 ${
              streamHealth === "live"
                ? "text-emerald-600 animate-pulse"
                : streamHealth === "reconnecting"
                  ? "text-amber-500 animate-spin"
                  : streamHealth === "degraded"
                    ? "text-rose-500"
                    : "text-sky-500"
            }`}
          />
          <span>شاشات الكشك المباشرة ({tiles.length})</span>
          <span
            data-testid="kiosk-stream-health-badge"
            className={`px-2 py-0.5 rounded-full text-[10px] font-extrabold ${STREAM_HEALTH_META[streamHealth].badgeCls}`}
          >
            {STREAM_HEALTH_META[streamHealth].labelAr}
          </span>
          <span className="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200 text-[10px] font-bold">
            نشط: {counts.online}
          </span>
          {counts.stalled > 0 && (
            <span className="px-2 py-0.5 rounded-full bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200 text-[10px] font-extrabold">
              متوقف: {counts.stalled}
            </span>
          )}
          {counts.in_takeover > 0 && (
            <span className="px-2 py-0.5 rounded-full bg-indigo-100 text-indigo-800 dark:bg-indigo-950 dark:text-indigo-200 text-[10px] font-bold">
              مساعدة: {counts.in_takeover}
            </span>
          )}
          <span className="px-2 py-0.5 rounded-full bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300 text-[10px] font-bold">
            خامل: {counts.idle}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            data-testid="kiosk-split-wall-toggle"
            onClick={() => {
              setSplitWallMode((v) => !v);
              if (dockedDeviceIds.length === 0) {
                setDockedDeviceIds(tiles.slice(0, 4).map((t) => t.deviceId));
              }
            }}
            className={`px-2.5 py-1 rounded-xl border text-[11px] font-bold inline-flex items-center gap-1 ${
              splitWallMode
                ? "border-emerald-500 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-200"
                : "border-slate-300 dark:border-slate-700"
            }`}
          >
            <LayoutGrid className="w-3 h-3" />
            <span>وضع تعدد الشاشات ({Math.min(4, dockedDeviceIds.length || tiles.length)})</span>
          </button>
          <button
            type="button"
            onClick={() => void fetchTilesSnapshot()}
            disabled={loading}
            className="px-2.5 py-1 rounded-xl border border-slate-300 dark:border-slate-700 text-[11px] font-bold inline-flex items-center gap-1"
          >
            <RefreshCw className={`w-3 h-3 ${loading ? "animate-spin" : ""}`} />
            <span>تحديث البث</span>
          </button>
        </div>
      </div>

      {/* Multi-Kiosk Split-Screen Wall (up to 4 live streams side-by-side) */}
      {splitWallMode && (
        <div
          data-testid="kiosk-split-screen-wall"
          className="grid grid-cols-1 md:grid-cols-2 gap-2.5 p-2.5 rounded-2xl bg-slate-950 border border-slate-800"
        >
          {(dockedDeviceIds.length > 0
            ? dockedDeviceIds
                .map((id) => tiles.find((t) => t.deviceId === id))
                .filter((t): t is PublicKioskLiveTileView => Boolean(t))
            : tiles.slice(0, 4)
          ).slice(0, 4).map((tile) => (
            <div
              key={tile.deviceId}
              className="rounded-xl border border-slate-800 bg-slate-900 overflow-hidden flex flex-col"
            >
              <div className="px-2.5 py-1.5 bg-slate-900/95 border-b border-slate-800 flex items-center justify-between gap-2 text-[10px] text-white">
                <span className="font-black truncate flex items-center gap-1.5">
                  <span className={`w-1.5 h-1.5 rounded-full ${STATUS_META[tile.status].dotCls}`} />
                  {tile.deviceLabel}
                </span>
                <div className="flex items-center gap-1">
                  <span className="font-mono text-emerald-300 font-bold">
                    {formatMoney(tile.cartTotal, tile.currency)}
                  </span>
                  <button
                    type="button"
                    onClick={() => void handleInstantPickup(tile)}
                    className="px-1.5 py-0.5 rounded bg-emerald-600 hover:bg-emerald-500 text-white font-bold"
                  >
                    استلام
                  </button>
                  <button
                    type="button"
                    title="نافذة عائمة"
                    onClick={() => setPipDeviceId(tile.deviceId)}
                    className="p-0.5 rounded hover:bg-slate-800 text-slate-300"
                  >
                    <PictureInPicture2 className="w-3 h-3" />
                  </button>
                </div>
              </div>
              <div className="aspect-[16/10] bg-slate-950 flex items-center justify-center relative">
                {tile.visualFeed.frameDataUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={tile.visualFeed.frameDataUrl}
                    alt={tile.deviceLabel}
                    className="w-full h-full object-contain"
                  />
                ) : (
                  <button
                    type="button"
                    onClick={() => void handleOpenShadowTile(tile)}
                    className="text-[11px] text-slate-400 hover:text-emerald-300 font-bold flex items-center gap-1.5"
                  >
                    <Eye className="w-3.5 h-3.5" />
                    <span>فتح البث المباشر</span>
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Compact CCTV-Style Kiosk Tiles Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
        {tiles.map((tile) => {
          const st = STATUS_META[tile.status];
          const isSelected = selectedDeviceId === tile.deviceId;
          return (
            <button
              key={tile.deviceId}
              type="button"
              data-testid={`kiosk-live-tile-${tile.deviceId}`}
              onClick={() => void handleOpenShadowTile(tile)}
              className={`text-right rounded-2xl p-3 border transition space-y-2 ${
                isSelected
                  ? "border-emerald-500 ring-2 ring-emerald-500/25 bg-emerald-50/40 dark:bg-emerald-950/25"
                  : tile.status === "stalled"
                    ? "border-amber-400 bg-amber-50/40 dark:bg-amber-950/20 hover:border-amber-500"
                    : "border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900/70 hover:border-emerald-400"
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="font-black text-xs truncate flex items-center gap-1.5">
                    <Monitor className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                    <span className="truncate">{tile.deviceLabel}</span>
                  </div>
                  <div className="text-[10px] text-slate-500 truncate mt-0.5">
                    {tile.warehouse} · {STEP_LABEL_AR[tile.activeStep]}
                  </div>
                </div>
                <span
                  className={`shrink-0 inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[9px] font-extrabold ${
                    tile.maintenanceMode
                      ? "bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200"
                      : st.badgeCls
                  }`}
                >
                  <span className={`w-1.5 h-1.5 rounded-full ${tile.maintenanceMode ? "bg-amber-500" : st.dotCls}`} />
                  <span>{tile.maintenanceMode ? "صيانة" : st.labelAr}</span>
                </span>
              </div>

              {tile.health && (
                <div className="flex flex-wrap items-center gap-1 text-[9px] font-mono text-slate-500 dark:text-slate-400">
                  {tile.health.connectionType !== "unknown" && (
                    <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800">
                      <Wifi className="w-2.5 h-2.5 text-emerald-600" />
                      {tile.health.connectionType}
                    </span>
                  )}
                  {tile.health.batteryPct !== null && (
                    <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800">
                      {tile.health.batteryCharging ? (
                        <BatteryCharging className="w-2.5 h-2.5 text-emerald-600" />
                      ) : (
                        <Battery className="w-2.5 h-2.5 text-amber-600" />
                      )}
                      {tile.health.batteryPct}%
                    </span>
                  )}
                  {tile.health.viewportWidth && tile.health.viewportHeight && (
                    <span className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800">
                      {tile.health.viewportWidth}×{tile.health.viewportHeight}
                    </span>
                  )}
                </div>
              )}

              {tile.aiEscalation?.active && (
                <div
                  data-testid={`kiosk-tile-ai-escalation-${tile.deviceId}`}
                  className="px-2 py-1.5 rounded-xl bg-amber-100 dark:bg-amber-950/70 border border-amber-500 text-amber-950 dark:text-amber-100 text-[10px] font-extrabold space-y-1.5"
                >
                  <div className="flex items-center gap-1.5">
                    <BellRing className="w-3.5 h-3.5 text-amber-600 shrink-0 animate-bounce" />
                    <span className="truncate">طلب مساعدة فوري: {tile.aiEscalation.summary}</span>
                  </div>
                  <div
                    role="button"
                    tabIndex={0}
                    data-testid={`kiosk-tile-instant-pickup-${tile.deviceId}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      void handleInstantPickup(tile);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.stopPropagation();
                        void handleInstantPickup(tile);
                      }
                    }}
                    className="w-full py-1 px-2 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-center font-black cursor-pointer"
                  >
                    استلام الشاشة فوراً
                  </div>
                </div>
              )}

              <div className="flex items-center justify-between gap-2 text-[11px] pt-1 border-t border-slate-100 dark:border-slate-800">
                <span className="inline-flex items-center gap-1 font-bold text-slate-600 dark:text-slate-300">
                  <ShoppingCart className="w-3 h-3 text-emerald-600" />
                  <span>{tile.cartCount} صنف</span>
                </span>
                <span className="font-mono font-black text-emerald-700 dark:text-emerald-300">
                  {formatMoney(tile.cartTotal, tile.currency)}
                </span>
              </div>

              <div className="flex items-center justify-between gap-2 text-[10px] text-slate-500">
                <span className="inline-flex items-center gap-1 font-mono">
                  <Clock className="w-3 h-3" />
                  <span>{formatSecondsAgo(tile.secondsSinceLastTouch)}</span>
                </span>
                <span className="truncate font-bold">
                  {tile.takeover?.active
                    ? `مساعدة: ${tile.takeover.staffDisplay}`
                    : tile.customerName || "زائر نقدي"}
                </span>
              </div>
            </button>
          );
        })}
      </div>

      {/* Camera-Like Live Shadow & Co-Pilot Takeover Panel */}
      {selectedTile && (
        <div
          data-testid="kiosk-live-shadow-panel"
          className="rounded-2xl border-2 border-emerald-400/80 dark:border-emerald-700 bg-slate-50/90 dark:bg-slate-900/90 p-4 space-y-3 shadow-lg"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-200 dark:border-slate-800">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-rose-600 text-white text-[10px] font-black">
                <span className="w-1.5 h-1.5 rounded-full bg-white animate-pulse" />
                <span>LIVE SHADOW</span>
              </span>
              <span className="font-black text-sm">{selectedTile.deviceLabel}</span>
              <span className="font-mono text-[10px] px-2 py-0.5 rounded bg-slate-200 dark:bg-slate-800">
                {selectedTile.deviceId}
              </span>
              <span className={`px-2 py-0.5 rounded-full text-[10px] font-extrabold ${STATUS_META[selectedTile.status].badgeCls}`}>
                {STATUS_META[selectedTile.status].labelAr} · {STEP_LABEL_AR[selectedTile.activeStep]}
              </span>
              <span
                data-testid="kiosk-shadow-live-cart-summary"
                className="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200 text-[10px] font-mono font-black"
              >
                {displayedCount} صنف · {formatMoney(displayedTotal, selectedTile.currency)}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                data-testid="kiosk-shadow-visual-toggle-btn"
                disabled={!selectedTile.allowVisualMirror}
                title={
                  !selectedTile.allowVisualMirror
                    ? "البث المرئي معطّل بسياسة هذه الشاشة من إدارة الشاشات"
                    : undefined
                }
                onClick={() => void handleToggleVisualMirror()}
                className={`px-2.5 py-1.5 rounded-xl border text-xs font-extrabold inline-flex items-center gap-1 disabled:opacity-45 ${
                  visualMirrorEnabled && selectedTile.allowVisualMirror
                    ? "border-sky-400 bg-sky-50 dark:bg-sky-950/40 text-sky-800 dark:text-sky-200"
                    : "border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-300"
                }`}
              >
                {visualMirrorEnabled && selectedTile.allowVisualMirror ? (
                  <Video className="w-3.5 h-3.5" />
                ) : (
                  <VideoOff className="w-3.5 h-3.5" />
                )}
                <span>
                  {!selectedTile.allowVisualMirror
                    ? "البث المرئي معطّل"
                    : visualMirrorEnabled
                      ? "البث المرئي: مفعل"
                      : "البث المرئي: متوقف"}
                </span>
              </button>
              {!readOnly && canTakeOver && !activeLeaseId && (
                <button
                  type="button"
                  data-testid="kiosk-shadow-takeover-btn"
                  disabled={Boolean(busyAction) || !selectedTile.allowStaffTakeover}
                  title={
                    !selectedTile.allowStaffTakeover
                      ? "التحكم عن بُعد معطّل بسياسة هذه الشاشة من إدارة الشاشات"
                      : undefined
                  }
                  onClick={() => void handleAcquireTakeover()}
                  className="px-3 py-1.5 rounded-xl accent-bg font-black text-xs inline-flex items-center gap-1.5 shadow-xs disabled:opacity-50"
                >
                  <Hand className="w-3.5 h-3.5" />
                  <span>
                    {!selectedTile.allowStaffTakeover
                      ? "التحكم معطّل بالسياسة"
                      : busyAction === "takeover_acquire"
                        ? "جاري التفعيل..."
                        : "التحكم ومساعدة العميل (Take Over)"}
                  </span>
                </button>
              )}
              {activeLeaseId && (
                <button
                  type="button"
                  data-testid="kiosk-shadow-release-btn"
                  disabled={Boolean(busyAction)}
                  onClick={() => void handleReleaseTakeover()}
                  className="px-3 py-1.5 rounded-xl border border-amber-400 bg-amber-50 dark:bg-amber-950/40 text-amber-900 dark:text-amber-200 font-extrabold text-xs inline-flex items-center gap-1"
                >
                  <Unlock className="w-3.5 h-3.5" />
                  <span>إنهاء التحكم</span>
                </button>
              )}
              {!readOnly && canTakeOver && (
                <button
                  type="button"
                  data-testid="kiosk-shadow-clone-btn"
                  disabled={Boolean(busyAction) || displayedLines.length === 0}
                  onClick={() => void handleCloneToDirectSales()}
                  className="px-3 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-extrabold text-xs inline-flex items-center gap-1.5 disabled:opacity-45"
                >
                  <CopyPlus className="w-3.5 h-3.5" />
                  <span>
                    {busyAction === "clone_direct"
                      ? "جاري النسخ..."
                      : "نسخ إلى فاتورة بيع مباشر"}
                  </span>
                </button>
              )}
              <button
                type="button"
                title="تثبيت في جدار الشاشات المتعددة"
                onClick={() => toggleDockedDevice(selectedTile.deviceId)}
                className="p-1.5 rounded-xl border border-slate-300 dark:border-slate-700 hover:bg-slate-200 dark:hover:bg-slate-800"
              >
                <LayoutGrid className="w-4 h-4" />
              </button>
              <button
                type="button"
                title="فتح في نافذة عائمة (PiP)"
                data-testid="kiosk-shadow-pip-btn"
                onClick={() => setPipDeviceId(selectedTile.deviceId)}
                className="p-1.5 rounded-xl border border-slate-300 dark:border-slate-700 hover:bg-slate-200 dark:hover:bg-slate-800"
              >
                <PictureInPicture2 className="w-4 h-4" />
              </button>
              <button
                type="button"
                aria-label="إغلاق عرض المراقبة"
                onClick={() => void handleCloseShadowPanel()}
                className="p-1.5 rounded-xl border border-slate-300 dark:border-slate-700 hover:bg-slate-200 dark:hover:bg-slate-800"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          {leaseConflictMsg && (
            <div
              data-testid="kiosk-shadow-lease-conflict"
              className="p-2.5 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-300 dark:border-rose-800 text-rose-800 dark:text-rose-200 text-xs font-bold flex items-center gap-2"
            >
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>{leaseConflictMsg}</span>
            </div>
          )}

          {selectedTile.aiEscalation?.active && (
            <div
              data-testid="kiosk-shadow-ai-handoff-card"
              className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-400 text-amber-950 dark:text-amber-100 text-xs space-y-1"
            >
              <div className="font-black flex items-center gap-1.5">
                <Sparkles className="w-4 h-4 text-amber-600 shrink-0" />
                <span>ملخص تصعيد مساعد الكشك الذكي (العميل يطلب مساعدة موظف):</span>
              </div>
              <div className="font-bold">{selectedTile.aiEscalation.summary}</div>
              {selectedTile.aiEscalation.suggestedItems.length > 0 && (
                <div className="text-[11px] text-amber-800 dark:text-amber-200">
                  أصناف مقترحة: {selectedTile.aiEscalation.suggestedItems.join(" · ")}
                </div>
              )}
            </div>
          )}

          {/* Camera-Like Opt-In Visual Mirror + Shared Cursor Stage */}
          <div
            data-testid="kiosk-visual-mirror-stage"
            className="rounded-2xl border border-slate-300 dark:border-slate-700 bg-slate-950 text-white overflow-hidden"
          >
            <div className="px-3 py-1.5 bg-slate-900/95 border-b border-slate-800 flex flex-wrap items-center justify-between gap-2 text-[10px]">
              <div className="flex flex-wrap items-center gap-2 font-extrabold">
                <span className="inline-flex items-center gap-1 text-emerald-400">
                  <span
                    className={`w-1.5 h-1.5 rounded-full ${
                      visualMirrorEnabled && selectedTile.visualFeed.optIn
                        ? "bg-emerald-400 animate-pulse"
                        : "bg-slate-500"
                    }`}
                  />
                  <span>
                    {!visualMirrorEnabled
                      ? "البث المرئي متوقف مؤقتاً"
                      : webrtcConnected
                        ? "WEBRTC LIVE"
                        : selectedTile.visualFeed.frameDataUrl
                          ? `LIVE STREAM · #${selectedTile.visualFeed.frameSeq}`
                          : "جاري الاتصال بالبث المباشر..."}
                  </span>
                </span>
                {telemetryFps > 0 && (
                  <span className="font-mono px-1.5 py-0.5 rounded bg-emerald-900/70 text-emerald-200">
                    {telemetryFps} FPS
                  </span>
                )}
                {telemetryLatencyMs !== null && (
                  <span className="font-mono px-1.5 py-0.5 rounded bg-slate-800 text-sky-300">
                    {telemetryLatencyMs} ms
                  </span>
                )}
                {selectedTile.visualFeed.frameWidth > 0 && (
                  <span className="font-mono text-slate-400">
                    {selectedTile.visualFeed.frameWidth}×{selectedTile.visualFeed.frameHeight}
                  </span>
                )}
                {selectedTile.visualFeed.bytesApprox > 0 && (
                  <span className="font-mono text-slate-400">
                    ~{Math.max(1, Math.round(selectedTile.visualFeed.bytesApprox / 1024))} KB
                  </span>
                )}
                {(selectedTile.visualFeed.piiMasked || !activeLeaseId) && (
                  <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-sky-900/80 text-sky-200 font-bold">
                    <Lock className="w-2.5 h-2.5" />
                    <span>PII Masked</span>
                  </span>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-1.5 text-slate-300">
                <button
                  type="button"
                  data-testid="kiosk-recovery-reload-btn"
                  disabled={Boolean(busyAction) || readOnly}
                  onClick={() => void handleRemoteRecovery("RELOAD_CATALOG")}
                  className="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 font-bold inline-flex items-center gap-1"
                  title="تحديث شاشة الكشك والكتالوج عن بُعد"
                >
                  <RefreshCw className="w-2.5 h-2.5" />
                  <span>تحديث الشاشة عن بُعد</span>
                </button>
                <button
                  type="button"
                  data-testid="kiosk-recovery-maintenance-btn"
                  disabled={Boolean(busyAction) || readOnly}
                  onClick={() =>
                    void handleRemoteRecovery(
                      selectedTile.maintenanceMode ? "MAINTENANCE_OFF" : "MAINTENANCE_ON"
                    )
                  }
                  className={`px-2 py-0.5 rounded font-bold inline-flex items-center gap-1 ${
                    selectedTile.maintenanceMode
                      ? "bg-amber-500 text-slate-950"
                      : "bg-slate-800 hover:bg-slate-700 text-amber-300"
                  }`}
                >
                  <Wrench className="w-2.5 h-2.5" />
                  <span>{selectedTile.maintenanceMode ? "إلغاء الصيانة" : "قفل صيانة"}</span>
                </button>
                <button
                  type="button"
                  data-testid="kiosk-recovery-reset-cart-btn"
                  disabled={Boolean(busyAction) || readOnly}
                  onClick={() => void handleRemoteCartReset()}
                  className="px-2 py-0.5 rounded bg-slate-800 hover:bg-rose-900/70 text-rose-300 font-bold inline-flex items-center gap-1"
                >
                  <RotateCcw className="w-2.5 h-2.5" />
                  <span>إعادة ضبط السلة</span>
                </button>
              </div>
            </div>

            {/* 2-Way Counter Intercom & Quick-Prompt Banners Dock */}
            {!readOnly && canTakeOver && (
              <div className="px-3 py-1.5 bg-slate-900/90 border-b border-slate-800 flex flex-wrap items-center gap-1.5 text-[10px]">
                <button
                  type="button"
                  data-testid="kiosk-intercom-toggle-btn"
                  disabled={intercomBusy}
                  onClick={() => void handleToggleIntercom()}
                  className={`px-2.5 py-1 rounded-lg font-extrabold inline-flex items-center gap-1 ${
                    intercomActive
                      ? "bg-rose-600 text-white animate-pulse"
                      : "bg-indigo-600 hover:bg-indigo-500 text-white"
                  }`}
                >
                  {intercomActive ? <MicOff className="w-3 h-3" /> : <Mic className="w-3 h-3" />}
                  <span>{intercomActive ? "إيقاف النداء الصوتي" : "تحدث مع العميل"}</span>
                </button>
                <span className="text-slate-500 mx-0.5">|</span>
                {[
                  { text: "يرجى التوجه إلى كاشير رقم 2", tone: "info" as const },
                  { text: "تم تجهيز طلبك بالكامل", tone: "success" as const },
                  { text: "يرجى تأكيد الكمية المطلوبة", tone: "warning" as const },
                ].map((preset) => (
                  <button
                    key={preset.text}
                    type="button"
                    onClick={() => void handleSendQuickBanner(preset.text, preset.tone)}
                    className="px-2 py-1 rounded-lg border border-slate-700 bg-slate-800 hover:border-emerald-500 text-slate-200 font-bold inline-flex items-center gap-1"
                  >
                    <MessageSquare className="w-2.5 h-2.5 text-emerald-400" />
                    <span>{preset.text}</span>
                  </button>
                ))}
                <input
                  type="text"
                  value={customBannerText}
                  onChange={(e) => setCustomBannerText(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && customBannerText.trim()) {
                      void handleSendQuickBanner(customBannerText, "info");
                    }
                  }}
                  placeholder="رسالة سريعة..."
                  className="min-w-[130px] flex-1 max-w-[200px] rounded-lg border border-slate-700 bg-slate-950 px-2 py-0.5 text-white placeholder:text-slate-500"
                />
                {selectedTile.quickBanner && (
                  <button
                    type="button"
                    onClick={() => void handleClearQuickBanner()}
                    className="px-1.5 py-0.5 rounded bg-rose-900/60 text-rose-200 font-bold"
                  >
                    إخفاء الرسالة
                  </button>
                )}
              </div>
            )}

            {activeLeaseId && (
              <div className="px-3 py-2 bg-slate-900 border-b border-slate-800 flex flex-wrap items-center gap-2 text-[11px]">
                <span className="font-extrabold text-emerald-300">شريط الأوامر والباركود:</span>
                <button
                  type="button"
                  data-testid="kiosk-touch-lock-toggle-btn"
                  onClick={() => void handleToggleCustomerTouchLock()}
                  className={`px-2.5 py-1 rounded-lg font-extrabold inline-flex items-center gap-1 ${
                    lockCustomerInput
                      ? "bg-indigo-600 text-white"
                      : "border border-slate-700 bg-slate-800 text-slate-200 hover:border-indigo-400"
                  }`}
                >
                  {lockCustomerInput ? <Lock className="w-3 h-3" /> : <Unlock className="w-3 h-3" />}
                  <span>{lockCustomerInput ? "لمس العميل مقفل" : "قفل لمس العميل مؤقتاً"}</span>
                </button>
                <input
                  type="text"
                  data-testid="kiosk-remote-command-input"
                  value={remoteKioskSearch}
                  onChange={(e) => setRemoteKioskSearch(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && selectedDeviceId && activeLeaseId) {
                      void handleSendRemoteKey({
                        key: "Enter",
                        text: remoteKioskSearch.trim(),
                        target: "barcode",
                        replace: true,
                        submit: true,
                      });
                      void fetch("/api/sales/kiosk-live", {
                        method: "POST",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({
                          action: "TAKEOVER_PATCH",
                          deviceId: selectedDeviceId,
                          sessionLeaseId: activeLeaseId,
                          searchQuery: remoteKioskSearch.trim(),
                          activeStep: "catalog",
                        }),
                      });
                    }
                  }}
                  placeholder="ابحث أو امسح باركود على شاشة العميل مباشرة..."
                  className="flex-1 min-w-[200px] rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1 text-white placeholder:text-slate-500"
                />
                <button
                  type="button"
                  onClick={() => {
                    if (!selectedDeviceId || !activeLeaseId) return;
                    void handleSendRemoteKey({
                      key: "Text",
                      text: remoteKioskSearch.trim(),
                      target: "search",
                      replace: true,
                    });
                    void fetch("/api/sales/kiosk-live", {
                      method: "POST",
                      headers: { "Content-Type": "application/json" },
                      body: JSON.stringify({
                        action: "TAKEOVER_PATCH",
                        deviceId: selectedDeviceId,
                        sessionLeaseId: activeLeaseId,
                        searchQuery: remoteKioskSearch.trim(),
                        activeStep: "catalog",
                      }),
                    });
                  }}
                  className="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-extrabold"
                >
                  تطبيق البحث على الكشك
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setRemoteKioskSearch("");
                    if (!selectedDeviceId || !activeLeaseId) return;
                    void handleSendRemoteKey({
                      key: "Escape",
                      text: "",
                      target: "search",
                      replace: true,
                    });
                    void fetch("/api/sales/kiosk-live", {
                      method: "POST",
                      headers: { "Content-Type": "application/json" },
                      body: JSON.stringify({
                        action: "TAKEOVER_PATCH",
                        deviceId: selectedDeviceId,
                        sessionLeaseId: activeLeaseId,
                        searchQuery: "",
                      }),
                    });
                  }}
                  className="px-2 py-1 rounded-lg border border-slate-700 text-slate-300 hover:bg-slate-800 font-bold"
                >
                  مسح الفلتر
                </button>
              </div>
            )}

            <div
              data-testid="kiosk-visual-mirror-surface"
              tabIndex={activeLeaseId ? 0 : -1}
              onKeyDown={(e) => {
                if (!activeLeaseId) return;
                if (e.ctrlKey || e.metaKey || e.altKey) return;
                if (e.key === "Backspace" || e.key === "Enter" || e.key === "Escape") {
                  e.preventDefault();
                  void handleSendRemoteKey({ key: e.key, target: "active" });
                } else if (e.key.length === 1) {
                  e.preventDefault();
                  void handleSendRemoteKey({ key: e.key, text: e.key, target: "active" });
                }
              }}
              onWheel={(e) => {
                if (!activeLeaseId) return;
                const delta = e.deltaY > 0 ? 0.08 : -0.08;
                const nextRatio = Math.max(0, Math.min(1, mirrorScrollRatio + delta));
                if (nextRatio === mirrorScrollRatio) return;
                lastStaffScrollDragMsRef.current = Date.now();
                setMirrorScrollRatio(nextRatio);
                void sendStaffPointer({
                  xRatio: localStaffCursor.xRatio,
                  yRatio: localStaffCursor.yRatio,
                  scrollYRatio: nextRatio,
                  visible: true,
                });
              }}
              onPointerMove={(e) => {
                if (!activeLeaseId) return;
                const rect = e.currentTarget.getBoundingClientRect();
                if (rect.width <= 0 || rect.height <= 0) return;
                const xRatio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
                const yRatio = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
                setLocalStaffCursor({ xRatio, yRatio, visible: true });
                void sendStaffPointer({ xRatio, yRatio, visible: true });
              }}
              onPointerLeave={() => {
                if (!activeLeaseId) return;
                setLocalStaffCursor((prev) => ({ ...prev, visible: false }));
                void sendStaffPointer({
                  xRatio: localStaffCursor.xRatio,
                  yRatio: localStaffCursor.yRatio,
                  visible: false,
                });
              }}
              onClick={(e) => {
                if (!activeLeaseId) return;
                e.currentTarget.focus();
                const rect = e.currentTarget.getBoundingClientRect();
                if (rect.width <= 0 || rect.height <= 0) return;
                const xRatio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
                const yRatio = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
                setLocalStaffCursor({ xRatio, yRatio, visible: true });
                void sendStaffPointer({ xRatio, yRatio, visible: true, click: true });
              }}
              className={`relative w-full aspect-[16/10] max-h-[420px] bg-slate-900 select-none overflow-hidden flex items-center justify-center focus:outline-none focus:ring-2 focus:ring-emerald-500/60 ${
                activeLeaseId ? "cursor-crosshair" : "cursor-default"
              }`}
            >
              {/* WebRTC Video Track (shown when connected) */}
              <video
                ref={webrtcVideoRef}
                autoPlay
                playsInline
                muted
                className={`w-full h-full object-contain ${webrtcConnected ? "block" : "hidden"}`}
              />

              {/* Zero-Taint High-Fidelity Live Viewport Stream */}
              {!webrtcConnected && visualMirrorEnabled && selectedTile.visualFeed.frameDataUrl ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  data-testid="kiosk-visual-mirror-img"
                  src={selectedTile.visualFeed.frameDataUrl}
                  alt={`شاشة الكشك ${selectedTile.deviceLabel}`}
                  className="w-full h-full object-contain pointer-events-none"
                />
              ) : !webrtcConnected ? (
                <div className="w-full h-full flex flex-col items-center justify-center gap-2 text-slate-300 bg-slate-950">
                  <RefreshCw className="w-6 h-6 text-emerald-400 animate-spin" />
                  <div className="text-xs font-extrabold">
                    {!visualMirrorEnabled
                      ? "تم إيقاف البث المرئي مؤقتاً — اضغط «البث المرئي» للاستئناف"
                      : "جاري استقبال البث الحي من شاشة الكشك..."}
                  </div>
                  <div className="text-[10px] font-mono text-slate-500">
                    {selectedTile.deviceLabel} · rev #{selectedTile.revision}
                  </div>
                </div>
              ) : null}

              {/* Customer Live Pointer Overlay (Sky Blue) */}
              {selectedTile.kioskPointer?.visible && (
                <div
                  data-testid="kiosk-customer-mirror-pointer"
                  className="absolute pointer-events-none transition-all duration-200"
                  style={{
                    left: `${Math.round(selectedTile.kioskPointer.xRatio * 1000) / 10}%`,
                    top: `${Math.round(selectedTile.kioskPointer.yRatio * 1000) / 10}%`,
                    transform: "translate(-50%, -50%)",
                  }}
                >
                  <div className="w-3.5 h-3.5 rounded-full bg-sky-400/90 border-2 border-white shadow-md" />
                </div>
              )}

              {/* Staff Co-Pilot Pointer & Click Ripple Overlay (Emerald) */}
              {activeLeaseId && localStaffCursor.visible && (
                <div
                  className="absolute pointer-events-none transition-all duration-75"
                  style={{
                    left: `${Math.round(localStaffCursor.xRatio * 1000) / 10}%`,
                    top: `${Math.round(localStaffCursor.yRatio * 1000) / 10}%`,
                    transform: "translate(-4px, -4px)",
                  }}
                >
                  <MousePointer2 className="w-5 h-5 text-emerald-400 fill-emerald-500 drop-shadow" />
                </div>
              )}
              {activeLeaseId && localRipple && (
                <div
                  key={localRipple.seq}
                  className="absolute pointer-events-none w-10 h-10 rounded-full border-2 border-emerald-400 bg-emerald-400/25 animate-ping"
                  style={{
                    left: `${Math.round(localRipple.xRatio * 1000) / 10}%`,
                    top: `${Math.round(localRipple.yRatio * 1000) / 10}%`,
                    transform: "translate(-50%, -50%)",
                  }}
                />
              )}
            </div>

            {activeLeaseId && (
              <div className="px-3 py-1.5 bg-slate-900 border-t border-slate-800 flex items-center justify-between gap-3 text-[10px]">
                <label className="flex items-center gap-2 text-slate-300 font-bold flex-1">
                  <span className="shrink-0">تمرير شاشة الكشك:</span>
                  <input id="fld-livekioskshadowwall-1" name="fld_livekioskshadowwall_2"
                    type="range"
                    min={0}
                    max={100}
                    value={Math.round(mirrorScrollRatio * 100)}
                    onChange={(e) => {
                      const nextRatio = Math.max(0, Math.min(1, Number(e.target.value) / 100));
                      lastStaffScrollDragMsRef.current = Date.now();
                      setMirrorScrollRatio(nextRatio);
                      void sendStaffPointer({
                        xRatio: localStaffCursor.xRatio,
                        yRatio: localStaffCursor.yRatio,
                        scrollYRatio: nextRatio,
                        visible: true,
                      });
                    }}
                    className="w-full accent-emerald-500"
                  />
                  <span className="font-mono w-8 text-left">{Math.round(mirrorScrollRatio * 100)}%</span>
                </label>
              </div>
            )}
          </div>

          {/* Mirrored Context Telemetry Row */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px]">
            <div className="p-2 rounded-xl bg-white dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700">
              <div className="text-[10px] text-slate-500">البحث / التصنيف</div>
              <div className="font-bold truncate">
                {selectedTile.searchQuery || "—"} ({selectedTile.selectedCategory})
              </div>
            </div>
            <div className="p-2 rounded-xl bg-white dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700">
              <div className="text-[10px] text-slate-500">
                العميل {selectedTile.customerMasked ? "(مقنّع)" : ""}
              </div>
              <div className="font-bold truncate">
                {selectedTile.customerName || "زائر نقدي"}{" "}
                {selectedTile.customerPhone ? `· ${selectedTile.customerPhone}` : ""}
              </div>
            </div>
            <div className="p-2 rounded-xl bg-white dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700">
              <div className="text-[10px] text-slate-500">وسيلة الدفع المفضلة</div>
              <div className="font-bold truncate">
                {selectedTile.paymentChoice.labelAr || "غير محددة بعد"}
              </div>
            </div>
            <div className="p-2 rounded-xl bg-white dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700">
              <div className="text-[10px] text-slate-500">آخر تفاعل / المشاهدون</div>
              <div className="font-mono font-bold flex items-center justify-between">
                <span>{formatSecondsAgo(selectedTile.secondsSinceLastTouch)}</span>
                <span className="inline-flex items-center gap-0.5 text-sky-600 dark:text-sky-400">
                  <Eye className="w-3 h-3" />
                  {selectedTile.shadowViewersCount}
                </span>
              </div>
            </div>
          </div>

          {/* Active Takeover Co-Edit Bar */}
          {activeLeaseId && (
            <div
              data-testid="kiosk-shadow-takeover-controls"
              className="p-3 rounded-xl bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-300 dark:border-emerald-800 space-y-2.5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="font-black text-emerald-900 dark:text-emerald-200 inline-flex items-center gap-1.5">
                  <ShieldCheck className="w-4 h-4 text-emerald-600" />
                  <span>التحكم النشط — أي تعديل هنا ينعكس فوراً على شاشة الكشك أمام العميل</span>
                </span>
                {leaseExpiresAt && (
                  <span className="font-mono text-[10px] text-emerald-700 dark:text-emerald-300">
                    جلسة التحكم سارية تلقائياً
                  </span>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-4 gap-2 text-xs">
                <input id="fld-livekioskshadowwall-3" name="fld_livekioskshadowwall_4" aria-label="اسم العميل (اختياري)"
                  type="text"
                  value={editCustomerName}
                  onChange={(e) => {
                    setEditCustomerName(e.target.value);
                    void pushTakeoverPatch({ customerName: e.target.value });
                  }}
                  placeholder="اسم العميل (اختياري)"
                  className="rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 font-bold"
                />
                <input id="fld-livekioskshadowwall-5" name="fld_livekioskshadowwall_6" aria-label="جوال العميل (اختياري)"
                  type="tel"
                  dir="ltr"
                  value={editCustomerPhone}
                  onChange={(e) => {
                    setEditCustomerPhone(e.target.value);
                    void pushTakeoverPatch({ customerPhone: e.target.value });
                  }}
                  placeholder="جوال العميل (اختياري)"
                  className="rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 font-mono text-right font-bold"
                />
                <select
                  aria-label="طريقة الدفع المفضلة"
                  value={editPaymentMethodId}
                  onChange={(e) => {
                    const nextId = e.target.value;
                    setEditPaymentMethodId(nextId);
                    const pm = paymentMethods.find((m) => m.id === nextId);
                    void pushTakeoverPatch({
                      paymentChoice: {
                        methodId: nextId || null,
                        labelAr: pm?.labelAr ?? null,
                        channelType: pm?.channelType ?? null,
                        reference: null,
                      },
                    });
                  }}
                  className="rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 font-bold"
                >
                  <option value="">طريقة الدفع (افتراضي)</option>
                  {paymentMethods.map((pm) => (
                    <option key={pm.id} value={pm.id}>
                      {pm.labelAr}
                    </option>
                  ))}
                </select>
                <select id="fld-livekioskshadowwall-7" name="fld_livekioskshadowwall_8"
                  aria-label="توجيه التجهيز"
                  value={editStagingHint}
                  onChange={(e) => {
                    const next =
                      e.target.value === "WAREHOUSE_STAGING"
                        ? "WAREHOUSE_STAGING"
                        : "COUNTER_PICKUP";
                    setEditStagingHint(next);
                    void pushTakeoverPatch({ stagingHint: next });
                  }}
                  className="rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 font-bold"
                >
                  <option value="COUNTER_PICKUP">استلام مباشر من الكاشير</option>
                  <option value="WAREHOUSE_STAGING">تجهيز عبر المستودع</option>
                </select>
              </div>

              {/* Quick Catalog Search to Add Items into Customer's Kiosk Cart */}
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute right-2.5 top-1/2 -translate-y-1/2" />
                <input id="fld-livekioskshadowwall-9" name="fld_livekioskshadowwall_10" aria-label="أضف صنفاً من الكتالوج مباشرة لسلة العميل على الكشك..."
                  type="text"
                  data-testid="kiosk-takeover-catalog-search"
                  value={catalogQuery}
                  onChange={(e) => setCatalogQuery(e.target.value)}
                  placeholder="أضف صنفاً من الكتالوج مباشرة لسلة العميل على الكشك..."
                  className="w-full rounded-xl border border-emerald-400 dark:border-emerald-700 bg-white dark:bg-slate-900 pr-8 pl-3 py-1.5 text-xs font-bold"
                />
                {catalogSearching && (
                  <RefreshCw className="w-3.5 h-3.5 animate-spin text-emerald-600 absolute left-2.5 top-1/2 -translate-y-1/2" />
                )}
              </div>
              {visibleCatalogHits.length > 0 && (
                <div className="max-h-36 overflow-y-auto rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 divide-y divide-slate-100 dark:divide-slate-800 text-xs">
                  {visibleCatalogHits.map((hit) => (
                    <button
                      key={hit.id}
                      type="button"
                      onClick={() => addCatalogHitToTakeoverCart(hit)}
                      className="w-full px-3 py-1.5 text-right hover:bg-emerald-50 dark:hover:bg-emerald-950/30 flex items-center justify-between gap-2"
                    >
                      <span className="font-bold truncate">
                        <Plus className="w-3 h-3 inline ml-1 text-emerald-600" />
                        {hit.nameAr}{" "}
                        <span className="font-mono text-[10px] text-slate-500">({hit.sku})</span>
                      </span>
                      <span className="font-mono font-black text-emerald-700 dark:text-emerald-300 shrink-0">
                        {fmtNum(hit.unitTiers[0]?.unitPrice || hit.retailPrice || 0)}{" "}
                        {selectedTile.currency}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Mirrored Cart Lines Table (Supports QTY & AMOUNT co-edit while keeping catalog unitPrice immutable) */}
          <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-x-auto">
            {displayedLines.length === 0 ? (
              <div className="p-4 text-center text-xs text-slate-500">
                سلة العميل على شاشة الكشك فارغة حالياً.
              </div>
            ) : (
              <table className="w-full text-right text-xs border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 text-[10px] text-slate-500">
                    <th className="p-2">الصنف</th>
                    <th className="p-2">الوحدة</th>
                    <th className="p-2">النمط / الكمية أو المبلغ</th>
                    <th className="p-2">سعر الكتالوج</th>
                    <th className="p-2">الإجمالي</th>
                    {activeLeaseId && <th className="p-2" />}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {displayedLines.map((line) => (
                    <tr key={line.key}>
                      <td className="p-2 font-bold">
                        {line.description}
                        {line.sku && (
                          <span className="mr-1.5 font-mono text-[10px] text-slate-400">
                            {line.sku}
                          </span>
                        )}
                      </td>
                      <td className="p-2 text-slate-600 dark:text-slate-300">
                        {activeLeaseId ? (
                          <select
                            aria-label="تغيير الوحدة"
                            value={line.unitCode}
                            onChange={(e) => {
                              const nextCode = e.target.value;
                              const labelMap: Record<string, string> = {
                                CARTON: "كرتون",
                                PACK: "شدة",
                                PIECE: "حبة",
                                KG: "كيلوجرام",
                              };
                              const nextLines = editLines.map((l) =>
                                l.key === line.key
                                  ? {
                                      ...l,
                                      unitCode: nextCode,
                                      unitLabel: labelMap[nextCode] || nextCode,
                                    }
                                  : l
                              );
                              setEditLines(nextLines);
                              void pushTakeoverPatch({ cartLines: nextLines });
                            }}
                            className="rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-1.5 py-0.5 text-[11px] font-bold"
                          >
                            <option value={line.unitCode}>{line.unitLabel}</option>
                            {line.unitCode !== "CARTON" && <option value="CARTON">كرتون</option>}
                            {line.unitCode !== "PACK" && <option value="PACK">شدة</option>}
                            {line.unitCode !== "PIECE" && <option value="PIECE">حبة</option>}
                            {line.unitCode !== "KG" && <option value="KG">كيلوجرام</option>}
                          </select>
                        ) : (
                          line.unitLabel
                        )}
                      </td>
                      <td className="p-2">
                        {activeLeaseId ? (
                          <div className="flex flex-wrap items-center gap-1.5">
                            <div className="inline-flex rounded-md border border-slate-300 dark:border-slate-700 overflow-hidden text-[9px] font-extrabold">
                              <button
                                type="button"
                                onClick={() => {
                                  const nextLines = editLines.map((l) =>
                                    l.key === line.key
                                      ? { ...l, pricingMode: "QTY" as const, requestedAmount: null }
                                      : l
                                  );
                                  setEditLines(nextLines);
                                  void pushTakeoverPatch({ cartLines: nextLines });
                                }}
                                className={`px-1.5 py-0.5 ${line.pricingMode !== "AMOUNT" ? "accent-bg" : ""}`}
                              >
                                كمية
                              </button>
                              <button
                                type="button"
                                disabled={!(line.unitPrice > 0)}
                                onClick={() => {
                                  const initAmt =
                                    line.requestedAmount && line.requestedAmount > 0
                                      ? line.requestedAmount
                                      : Math.round(line.quantity * line.unitPrice * 100) / 100;
                                  const calc = resolveLineAmountPricing({
                                    pricingMode: "AMOUNT",
                                    unitPrice: line.unitPrice,
                                    requestedAmount: initAmt,
                                    factorToBase: line.factorToBase,
                                  });
                                  const nextLines = editLines.map((l) =>
                                    l.key === line.key
                                      ? {
                                          ...l,
                                          pricingMode: "AMOUNT" as const,
                                          requestedAmount: initAmt,
                                          quantity: calc.ok ? calc.derivedQty : l.quantity,
                                          lineTotal: calc.ok ? calc.effectiveLineTotal : l.lineTotal,
                                        }
                                      : l
                                  );
                                  setEditLines(nextLines);
                                  void pushTakeoverPatch({ cartLines: nextLines });
                                }}
                                className={`px-1.5 py-0.5 disabled:opacity-40 ${line.pricingMode === "AMOUNT" ? "accent-bg" : ""}`}
                              >
                                بالمبلغ
                              </button>
                            </div>
                            {line.pricingMode === "AMOUNT" ? (
                              <input id={String("fld-livekioskshadowwall-11")} name="fld_livekioskshadowwall_12" aria-label="قيمة رقمية / Number"
                                type="number"
                                min="0.01"
                                step="any"
                                value={line.requestedAmount ?? ""}
                                onChange={(e) => {
                                  const rawAmt = Math.max(0, Number(e.target.value) || 0);
                                  const calc = resolveLineAmountPricing({
                                    pricingMode: "AMOUNT",
                                    unitPrice: line.unitPrice,
                                    requestedAmount: rawAmt,
                                    factorToBase: line.factorToBase,
                                  });
                                  const nextLines = editLines.map((l) =>
                                    l.key === line.key
                                      ? {
                                          ...l,
                                          requestedAmount: rawAmt,
                                          quantity: calc.ok ? calc.derivedQty : l.quantity,
                                          lineTotal: calc.ok ? calc.effectiveLineTotal : l.lineTotal,
                                        }
                                      : l
                                  );
                                  setEditLines(nextLines);
                                  void pushTakeoverPatch({ cartLines: nextLines });
                                }}
                                className="w-20 rounded-lg border border-emerald-400 bg-transparent px-1.5 py-0.5 font-mono text-center font-bold"
                              />
                            ) : (
                              <input id={String("fld-livekioskshadowwall-13")} name="fld_livekioskshadowwall_14" aria-label="قيمة رقمية / Number"
                                type="number"
                                min="0.01"
                                step="any"
                                value={line.quantity}
                                onChange={(e) => {
                                  const q = Math.max(0.01, Number(e.target.value) || 0.01);
                                  const nextLines = editLines.map((l) =>
                                    l.key === line.key
                                      ? {
                                          ...l,
                                          quantity: q,
                                          lineTotal: Math.round(q * l.unitPrice * 100) / 100,
                                        }
                                      : l
                                  );
                                  setEditLines(nextLines);
                                  void pushTakeoverPatch({ cartLines: nextLines });
                                }}
                                className="w-16 rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-1.5 py-0.5 font-mono text-center font-bold"
                              />
                            )}
                            {line.pricingMode === "AMOUNT" && (
                              <span className="font-mono text-[10px] text-emerald-700 dark:text-emerald-300">
                                ≈ {fmtNum(line.quantity)}
                              </span>
                            )}
                          </div>
                        ) : (
                          <span className="font-mono font-bold">
                            {fmtNum(line.quantity)}
                            {line.pricingMode === "AMOUNT" && line.requestedAmount ? (
                              <span className="mr-1.5 px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200 text-[10px]">
                                بالمبلغ {fmtNum(line.requestedAmount)}
                              </span>
                            ) : null}
                          </span>
                        )}
                      </td>
                      <td className="p-2 font-mono text-slate-600 dark:text-slate-300">
                        {fmtNum(line.unitPrice)}
                      </td>
                      <td className="p-2 font-mono font-black text-emerald-700 dark:text-emerald-300">
                        {fmtNum(Math.round(line.quantity * line.unitPrice * 100) / 100)}
                      </td>
                      {activeLeaseId && (
                        <td className="p-2">
                          <button
                            type="button"
                            aria-label="حذف السطر"
                            onClick={() => {
                              const nextLines = editLines.filter((l) => l.key !== line.key);
                              setEditLines(nextLines);
                              void pushTakeoverPatch({ cartLines: nextLines });
                            }}
                            className="p-1 text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/30 rounded"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <div className="text-xs font-black">
              الإجمالي المباشر:{" "}
              <span className="font-mono text-sm text-emerald-700 dark:text-emerald-300">
                {formatMoney(displayedTotal, selectedTile.currency)}
              </span>
            </div>
            {activeLeaseId && (
              <button
                type="button"
                data-testid="kiosk-shadow-submit-order-btn"
                disabled={Boolean(busyAction) || displayedLines.length === 0}
                onClick={() => void handleSubmitTakeoverOrder()}
                className="px-4 py-2 rounded-xl accent-bg font-black text-xs inline-flex items-center gap-1.5 shadow-sm disabled:opacity-45"
              >
                <Send className="w-3.5 h-3.5" />
                <span>
                  {busyAction === "takeover_submit"
                    ? "جاري إرسال الطلب..."
                    : "إرسال الطلب نيابةً عن العميل"}
                </span>
              </button>
            )}
          </div>
        </div>
      )}

      {/* Floating Resizable Picture-in-Picture (PiP) Window */}
      {pipTile && (
        <div
          data-testid="kiosk-pip-floating-window"
          className="fixed bottom-4 left-4 z-[80] w-[340px] min-w-[260px] max-w-[90vw] resize overflow-hidden rounded-2xl border-2 border-emerald-500 bg-slate-950 text-white shadow-2xl"
        >
          <div className="px-2.5 py-1.5 bg-slate-900 border-b border-slate-800 flex items-center justify-between gap-2 text-[11px]">
            <span className="font-black truncate flex items-center gap-1.5">
              <span className={`w-2 h-2 rounded-full ${STATUS_META[pipTile.status].dotCls}`} />
              {pipTile.deviceLabel}
            </span>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => void handleInstantPickup(pipTile)}
                className="px-2 py-0.5 rounded bg-emerald-600 hover:bg-emerald-500 text-white text-[10px] font-bold"
              >
                تحكم
              </button>
              <button
                type="button"
                aria-label="إغلاق النافذة العائمة"
                onClick={() => setPipDeviceId(null)}
                className="p-0.5 rounded hover:bg-slate-800"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
          <div className="aspect-[16/10] bg-slate-950 flex items-center justify-center">
            {pipTile.visualFeed.frameDataUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={pipTile.visualFeed.frameDataUrl}
                alt={pipTile.deviceLabel}
                className="w-full h-full object-contain"
              />
            ) : (
              <span className="text-[11px] text-slate-400">جاري استقبال البث الحي...</span>
            )}
          </div>
          <div className="px-2.5 py-1 bg-slate-900/95 border-t border-slate-800 flex items-center justify-between text-[10px]">
            <span>{pipTile.cartCount} صنف</span>
            <span className="font-mono font-bold text-emerald-300">
              {formatMoney(pipTile.cartTotal, pipTile.currency)}
            </span>
          </div>
        </div>
      )}
    </div>
  );
}
