"use client";
/**
 * Multi-Transport Enterprise Barcode Scanner Package
 * ---------------------------------------------------------------------------
 * Unifies:
 *  1. HID USB / 2.4G Wireless / Bluetooth Keyboard Wedge (timing, prefix/suffix, focus-safe guard)
 *  2. Web Serial (USB-CDC / COM / Bluetooth SPP)
 *  3. Web Bluetooth (BLE GATT UART / SPP / Custom UUID)
 *  4. Camera & Image/PDF Decode (native BarcodeDetector + @zxing/browser fallback, front/rear lens, torch, Capacitor/Android bridge)
 *  5. LAN / Cradle / Android DataWedge Intent Relay (WebSocket / SSE / BroadcastChannel / postMessage)
 */
import { createScanDebouncer, stripScanAffixes } from "@/lib/barcode/barcodeEngine";

export type ScannerTransportKind =
  | "HID_WEDGE"
  | "WEB_SERIAL"
  | "WEB_BLUETOOTH"
  | "CAMERA"
  | "IMAGE_PDF"
  | "LAN_INTENT_RELAY"
  | "MANUAL";

export interface BarcodeScanEvent {
  code: string;
  raw: string;
  transport: ScannerTransportKind;
  timestamp: string;
  meta?: {
    avgIntervalMs?: number;
    charCount?: number;
    format?: string;
    sourceLabel?: string;
  };
}

export interface HardwareCapabilityReport {
  hidWedge: boolean;
  camera: boolean;
  nativeBarcodeDetector: boolean;
  zxingFallback: boolean;
  webSerial: boolean;
  webBluetooth: boolean;
  capacitorNative: boolean;
  audioFeedback: boolean;
  hapticFeedback: boolean;
  secureContext: boolean;
}

export function detectHardwareCapabilities(): HardwareCapabilityReport {
  if (typeof window === "undefined") {
    return {
      hidWedge: false,
      camera: false,
      nativeBarcodeDetector: false,
      zxingFallback: true,
      webSerial: false,
      webBluetooth: false,
      capacitorNative: false,
      audioFeedback: false,
      hapticFeedback: false,
      secureContext: false,
    };
  }
  const win = window as Window & {
    BarcodeDetector?: unknown;
    Capacitor?: { isNativePlatform?: () => boolean };
    AudioContext?: typeof AudioContext;
    webkitAudioContext?: typeof AudioContext;
  };
  const nav = navigator as Navigator & {
    serial?: unknown;
    bluetooth?: unknown;
  };
  return {
    hidWedge: true,
    camera: Boolean(nav.mediaDevices && typeof nav.mediaDevices.getUserMedia === "function"),
    nativeBarcodeDetector: typeof win.BarcodeDetector !== "undefined",
    zxingFallback: true,
    webSerial: Boolean(nav.serial),
    webBluetooth: Boolean(nav.bluetooth),
    capacitorNative: Boolean(win.Capacitor?.isNativePlatform?.()),
    audioFeedback: Boolean(win.AudioContext || win.webkitAudioContext),
    hapticFeedback: typeof nav.vibrate === "function",
    secureContext: Boolean(window.isSecureContext),
  };
}

/**
 * Synthesizes crisp zero-asset Web Audio beep + optional haptic vibration feedback.
 */
export function playScanFeedback(
  tone: "success" | "ambiguous" | "error",
  options?: { audio?: boolean; haptic?: boolean }
): void {
  if (typeof window === "undefined") return;
  if (options?.haptic !== false && typeof navigator !== "undefined" && typeof navigator.vibrate === "function") {
    try {
      if (tone === "success") navigator.vibrate(45);
      else if (tone === "ambiguous") navigator.vibrate([45, 50, 45]);
      else navigator.vibrate([90, 40, 90]);
    } catch {
      // ignore vibrate restrictions
    }
  }
  if (options?.audio === false) return;
  try {
    const win = window as Window & { webkitAudioContext?: typeof AudioContext };
    const AudioCtx = window.AudioContext || win.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const playBeep = (freq: number, startOffset: number, duration: number, type: OscillatorType = "sine") => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, ctx.currentTime + startOffset);
      gain.gain.setValueAtTime(0.12, ctx.currentTime + startOffset);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + startOffset + duration);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(ctx.currentTime + startOffset);
      osc.stop(ctx.currentTime + startOffset + duration);
    };
    if (tone === "success") {
      playBeep(1180, 0, 0.09, "sine");
      playBeep(1560, 0.08, 0.1, "sine");
    } else if (tone === "ambiguous") {
      playBeep(880, 0, 0.09, "triangle");
      playBeep(880, 0.12, 0.09, "triangle");
    } else {
      playBeep(310, 0, 0.18, "sawtooth");
    }
    setTimeout(() => {
      void ctx.close().catch(() => {});
    }, 450);
  } catch {
    // ignore Web Audio autoplay restrictions
  }
}

// ---------------------------------------------------------------------------
// 1. HID Keyboard Wedge Scanner (USB / 2.4G Wireless / BT HID)
// ---------------------------------------------------------------------------

export interface HidWedgeOptions {
  maxInterKeyMs?: number;
  minLength?: number;
  prefix?: string;
  suffix?: string;
  terminators?: string[];
  debounceWindowMs?: number;
  allowInsideInputs?: boolean;
  onScan: (event: BarcodeScanEvent) => void;
  onCalibrationSample?: (sample: { avgIntervalMs: number; charCount: number; raw: string }) => void;
}

function isEditableElement(target: EventTarget | null): boolean {
  if (!target || !(target instanceof HTMLElement)) return false;
  if (target.dataset.barcodeScannerInput === "true") return false;
  const tag = target.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  return target.isContentEditable;
}

export class HidWedgeScanner {
  private buffer = "";
  private intervals: number[] = [];
  private lastKeyAt = 0;
  private listening = false;
  private readonly debouncer: ReturnType<typeof createScanDebouncer>;
  private readonly opts: Required<
    Pick<HidWedgeOptions, "maxInterKeyMs" | "minLength" | "terminators" | "allowInsideInputs">
  > &
    HidWedgeOptions;

  constructor(opts: HidWedgeOptions) {
    this.opts = {
      maxInterKeyMs: opts.maxInterKeyMs ?? 50,
      minLength: opts.minLength ?? 4,
      terminators: opts.terminators ?? ["Enter", "Tab"],
      allowInsideInputs: opts.allowInsideInputs ?? false,
      ...opts,
    };
    this.debouncer = createScanDebouncer({
      windowMs: opts.debounceWindowMs ?? 900,
      minLength: this.opts.minLength,
    });
  }

  private resetBuffer() {
    this.buffer = "";
    this.intervals = [];
    this.lastKeyAt = 0;
  }

  private handleKeyDown = (e: KeyboardEvent) => {
    if (e.ctrlKey || e.altKey || e.metaKey) return;
    const insideEditable = isEditableElement(e.target);
    if (insideEditable && !this.opts.allowInsideInputs && !this.opts.prefix) {
      return;
    }

    const now = performance.now();
    if (this.opts.terminators.includes(e.key)) {
      if (this.buffer.length >= this.opts.minLength) {
        const avg =
          this.intervals.length > 0
            ? this.intervals.reduce((a, b) => a + b, 0) / this.intervals.length
            : 0;
        const looksLikeHardwareBurst =
          this.intervals.length === 0 || avg <= this.opts.maxInterKeyMs;
        const raw = this.buffer;
        const charCount = raw.length;
        this.resetBuffer();

        if (looksLikeHardwareBurst) {
          this.opts.onCalibrationSample?.({
            avgIntervalMs: Math.round(avg * 10) / 10,
            charCount,
            raw,
          });
          if (insideEditable) {
            // Focus-safe guard: only intercept inside editable fields when prefix explicitly matched
            if (!this.opts.prefix || !raw.startsWith(this.opts.prefix)) {
              return;
            }
          }
          const { cleaned } = stripScanAffixes(raw, {
            prefix: this.opts.prefix,
            suffix: this.opts.suffix,
          });
          const deb = this.debouncer.accept(cleaned);
          if (deb.accepted) {
            e.preventDefault();
            this.opts.onScan({
              code: deb.code,
              raw,
              transport: "HID_WEDGE",
              timestamp: new Date().toISOString(),
              meta: { avgIntervalMs: Math.round(avg * 10) / 10, charCount },
            });
          }
        }
      } else {
        this.resetBuffer();
      }
      return;
    }

    if (e.key.length !== 1) return;

    if (this.lastKeyAt > 0) {
      const delta = now - this.lastKeyAt;
      if (delta > Math.max(120, this.opts.maxInterKeyMs * 2.5)) {
        this.resetBuffer();
      } else {
        this.intervals.push(delta);
      }
    }
    this.lastKeyAt = now;
    this.buffer += e.key;
  };

  start(): void {
    if (this.listening || typeof window === "undefined") return;
    window.addEventListener("keydown", this.handleKeyDown, true);
    this.listening = true;
  }

  stop(): void {
    if (!this.listening || typeof window === "undefined") return;
    window.removeEventListener("keydown", this.handleKeyDown, true);
    this.listening = false;
    this.resetBuffer();
  }
}

// ---------------------------------------------------------------------------
// 2. Web Serial Scanner (USB-CDC / COM / Bluetooth SPP)
// ---------------------------------------------------------------------------

interface SerialPortReaderLike {
  read(): Promise<{ value?: Uint8Array; done: boolean }>;
  cancel(): Promise<void>;
  releaseLock(): void;
}

interface SerialPortLike {
  open(options: { baudRate: number }): Promise<void>;
  close(): Promise<void>;
  readable: ReadableStream<Uint8Array> | null;
}

export class WebSerialScanner {
  private port: SerialPortLike | null = null;
  private reader: SerialPortReaderLike | null = null;
  private active = false;
  private readonly debouncer = createScanDebouncer({ windowMs: 900, minLength: 3 });

  async connect(options: {
    baudRate?: number;
    onScan: (event: BarcodeScanEvent) => void;
    onStatus?: (status: string) => void;
    onError?: (err: string) => void;
  }): Promise<boolean> {
    const nav = typeof navigator !== "undefined" ? (navigator as Navigator & { serial?: { requestPort: () => Promise<SerialPortLike> } }) : null;
    if (!nav?.serial) {
      options.onError?.("Web Serial غير مدعوم في هذا المتصفح (يتطلب Chrome/Edge عبر HTTPS أو localhost).");
      return false;
    }
    try {
      this.port = await nav.serial.requestPort();
      await this.port.open({ baudRate: options.baudRate ?? 9600 });
      this.active = true;
      options.onStatus?.("متصل بمنفذ Serial / USB-CDC");
      void this.readLoop(options.onScan, options.onError);
      return true;
    } catch (err) {
      options.onError?.(err instanceof Error ? err.message : "تعذر فتح منفذ Web Serial");
      return false;
    }
  }

  private async readLoop(
    onScan: (event: BarcodeScanEvent) => void,
    onError?: (err: string) => void
  ) {
    if (!this.port?.readable) return;
    const decoder = new TextDecoder();
    let pending = "";
    this.reader = this.port.readable.getReader();
    try {
      while (this.active) {
        const { value, done } = await this.reader.read();
        if (done) break;
        if (value) {
          pending += decoder.decode(value, { stream: true });
          const parts = pending.split(/[\r\n]+/);
          pending = parts.pop() || "";
          for (const line of parts) {
            const { cleaned } = stripScanAffixes(line);
            const deb = this.debouncer.accept(cleaned);
            if (deb.accepted) {
              onScan({
                code: deb.code,
                raw: line,
                transport: "WEB_SERIAL",
                timestamp: new Date().toISOString(),
                meta: { sourceLabel: "USB-CDC/COM" },
              });
            }
          }
        }
      }
    } catch (err) {
      if (this.active) {
        onError?.(err instanceof Error ? err.message : "انقطع الاتصال بمنفذ Web Serial");
      }
    } finally {
      try {
        this.reader?.releaseLock();
      } catch {
        // ignore
      }
      this.reader = null;
    }
  }

  async disconnect(): Promise<void> {
    this.active = false;
    try {
      await this.reader?.cancel();
    } catch {
      // ignore
    }
    try {
      await this.port?.close();
    } catch {
      // ignore
    }
    this.port = null;
  }
}

// ---------------------------------------------------------------------------
// 3. Web Bluetooth Scanner (BLE GATT UART / SPP)
// ---------------------------------------------------------------------------

interface BleCharacteristicLike extends EventTarget {
  value?: DataView;
  startNotifications(): Promise<BleCharacteristicLike>;
  stopNotifications(): Promise<BleCharacteristicLike>;
}

interface BleServiceLike {
  getCharacteristic(uuid: string): Promise<BleCharacteristicLike>;
}

interface BleServerLike {
  connect(): Promise<BleServerLike>;
  disconnect(): void;
  getPrimaryService(uuid: string): Promise<BleServiceLike>;
}

interface BleDeviceLike {
  name?: string;
  gatt?: BleServerLike;
}

const DEFAULT_BLE_PROFILES = [
  {
    name: "Nordic UART",
    serviceUuid: "6e400001-b5a3-f393-e0a9-e50e24dcca9e",
    txCharUuid: "6e400003-b5a3-f393-e0a9-e50e24dcca9e",
  },
  {
    name: "HM-10 / SPP",
    serviceUuid: "0000ffe0-0000-1000-8000-00805f9b34fb",
    txCharUuid: "0000ffe1-0000-1000-8000-00805f9b34fb",
  },
];

export class WebBluetoothScanner {
  private device: BleDeviceLike | null = null;
  private characteristic: BleCharacteristicLike | null = null;
  private pending = "";
  private readonly debouncer = createScanDebouncer({ windowMs: 900, minLength: 3 });

  async connect(options: {
    customServiceUuid?: string;
    customCharUuid?: string;
    onScan: (event: BarcodeScanEvent) => void;
    onStatus?: (status: string) => void;
    onError?: (err: string) => void;
  }): Promise<boolean> {
    const nav =
      typeof navigator !== "undefined"
        ? (navigator as Navigator & {
            bluetooth?: {
              requestDevice: (opts: Record<string, unknown>) => Promise<BleDeviceLike>;
            };
          })
        : null;
    if (!nav?.bluetooth) {
      options.onError?.("Web Bluetooth غير مدعوم في هذا المتصفح (يتطلب Chrome/Edge مع HTTPS).");
      return false;
    }

    const profiles = options.customServiceUuid && options.customCharUuid
      ? [{ name: "Custom BLE", serviceUuid: options.customServiceUuid.trim(), txCharUuid: options.customCharUuid.trim() }, ...DEFAULT_BLE_PROFILES]
      : DEFAULT_BLE_PROFILES;

    try {
      this.device = await nav.bluetooth.requestDevice({
        acceptAllDevices: true,
        optionalServices: profiles.map((p) => p.serviceUuid),
      });
      const server = await this.device.gatt?.connect();
      if (!server) {
        options.onError?.("فشل الاتصال بخادم GATT للجهاز.");
        return false;
      }

      const decoder = new TextDecoder();
      let bound = false;
      for (const prof of profiles) {
        try {
          const service = await server.getPrimaryService(prof.serviceUuid);
          const char = await service.getCharacteristic(prof.txCharUuid);
          this.characteristic = char;
          char.addEventListener("characteristicvaluechanged", (evt: Event) => {
            const target = evt.target as BleCharacteristicLike;
            if (!target.value) return;
            this.pending += decoder.decode(target.value);
            if (/[\r\n]/.test(this.pending) || this.pending.length >= 13) {
              const lines = this.pending.split(/[\r\n]+/);
              this.pending = /[\r\n]$/.test(this.pending) ? "" : lines.pop() || "";
              for (const rawLine of lines) {
                const { cleaned } = stripScanAffixes(rawLine);
                const deb = this.debouncer.accept(cleaned);
                if (deb.accepted) {
                  options.onScan({
                    code: deb.code,
                    raw: rawLine,
                    transport: "WEB_BLUETOOTH",
                    timestamp: new Date().toISOString(),
                    meta: { sourceLabel: this.device?.name || prof.name },
                  });
                }
              }
            }
          });
          await char.startNotifications();
          options.onStatus?.(`متصل بـ BLE: ${this.device.name || prof.name}`);
          bound = true;
          break;
        } catch {
          // try next BLE GATT profile
        }
      }
      if (!bound) {
        options.onError?.("تم الاتصال بالجهاز لكن لم يُعثر على خدمة UART/SPP مطابقة (جرّب وضع HID Bluetooth أو حدّد UUID مخصص).");
        return false;
      }
      return true;
    } catch (err) {
      options.onError?.(err instanceof Error ? err.message : "تعذر الاتصال بماسح Bluetooth");
      return false;
    }
  }

  async disconnect(): Promise<void> {
    try {
      await this.characteristic?.stopNotifications();
    } catch {
      // ignore
    }
    try {
      this.device?.gatt?.disconnect();
    } catch {
      // ignore
    }
    this.characteristic = null;
    this.device = null;
    this.pending = "";
  }
}

// ---------------------------------------------------------------------------
// 4. Camera & Image/PDF Decoder (BarcodeDetector + @zxing/browser fallback)
// ---------------------------------------------------------------------------

interface NativeBarcodeDetectorLike {
  detect(source: CanvasImageSource): Promise<Array<{ rawValue: string; format?: string }>>;
}

type NativeBarcodeDetectorCtor = new (opts?: { formats?: string[] }) => NativeBarcodeDetectorLike;

const SUPPORTED_DETECTOR_FORMATS = [
  "code_128",
  "ean_13",
  "ean_8",
  "upc_a",
  "itf",
  "qr_code",
  "data_matrix",
];

export class CameraBarcodeScanner {
  private stream: MediaStream | null = null;
  private rafId: number | null = null;
  private zxingControls: { stop: () => void } | null = null;
  private active = false;
  private torchOn = false;
  private readonly debouncer = createScanDebouncer({ windowMs: 1200, minLength: 3 });

  async listVideoDevices(): Promise<MediaDeviceInfo[]> {
    if (typeof navigator === "undefined" || !navigator.mediaDevices?.enumerateDevices) return [];
    const devices = await navigator.mediaDevices.enumerateDevices();
    return devices.filter((d) => d.kind === "videoinput");
  }

  async start(options: {
    videoEl: HTMLVideoElement;
    facingMode?: "environment" | "user";
    deviceId?: string;
    onScan: (event: BarcodeScanEvent) => void;
    onStatus?: (status: string) => void;
    onError?: (err: string) => void;
  }): Promise<boolean> {
    this.stop();
    if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
      options.onError?.("الكاميرا غير متوفرة أو المتصفح لا يدعم الوصول للفيديو.");
      return false;
    }

    const win = window as Window & { BarcodeDetector?: NativeBarcodeDetectorCtor };
    const constraints: MediaStreamConstraints = {
      video: options.deviceId
        ? { deviceId: { exact: options.deviceId }, width: { ideal: 1280 }, height: { ideal: 720 } }
        : { facingMode: { ideal: options.facingMode || "environment" }, width: { ideal: 1280 }, height: { ideal: 720 } },
      audio: false,
    };

    try {
      this.stream = await navigator.mediaDevices.getUserMedia(constraints);
      options.videoEl.srcObject = this.stream;
      options.videoEl.setAttribute("playsinline", "true");
      await options.videoEl.play();
      this.active = true;

      if (typeof win.BarcodeDetector === "function") {
        const detector = new win.BarcodeDetector({ formats: SUPPORTED_DETECTOR_FORMATS });
        options.onStatus?.("الكاميرا نشطة (محرك BarcodeDetector الأصلي)");
        const tick = async () => {
          if (!this.active) return;
          try {
            if (options.videoEl.readyState >= 2) {
              const found = await detector.detect(options.videoEl);
              for (const hit of found) {
                const deb = this.debouncer.accept(hit.rawValue);
                if (deb.accepted) {
                  options.onScan({
                    code: deb.code,
                    raw: hit.rawValue,
                    transport: "CAMERA",
                    timestamp: new Date().toISOString(),
                    meta: { format: hit.format || "AUTO", sourceLabel: "BarcodeDetector" },
                  });
                }
              }
            }
          } catch {
            // frame decode skipped
          }
          if (this.active) {
            this.rafId = window.setTimeout(() => void tick(), 180);
          }
        };
        void tick();
        return true;
      }

      // Fallback: @zxing/browser
      const zxing = await import("@zxing/browser");
      const reader = new zxing.BrowserMultiFormatReader();
      options.onStatus?.("الكاميرا نشطة (محرك @zxing/browser)");
      this.zxingControls = await reader.decodeFromStream(this.stream, options.videoEl, (result) => {
        if (!this.active || !result) return;
        const rawText = result.getText();
        const deb = this.debouncer.accept(rawText);
        if (deb.accepted) {
          options.onScan({
            code: deb.code,
            raw: rawText,
            transport: "CAMERA",
            timestamp: new Date().toISOString(),
            meta: { format: String(result.getBarcodeFormat()), sourceLabel: "ZXing" },
          });
        }
      });
      return true;
    } catch (err) {
      this.stop();
      options.onError?.(
        err instanceof Error ? err.message : "تعذر تشغيل الكاميرا — يرجى التحقق من صلاحيات المتصفح."
      );
      return false;
    }
  }

  async toggleTorch(enable?: boolean): Promise<{ ok: boolean; torchOn: boolean }> {
    const track = this.stream?.getVideoTracks?.()[0];
    if (!track || typeof track.applyConstraints !== "function") {
      return { ok: false, torchOn: false };
    }
    const next = enable !== undefined ? enable : !this.torchOn;
    try {
      await track.applyConstraints({
        advanced: [{ torch: next } as MediaTrackConstraintSet],
      });
      this.torchOn = next;
      return { ok: true, torchOn: next };
    } catch {
      return { ok: false, torchOn: this.torchOn };
    }
  }

  stop(): void {
    this.active = false;
    this.torchOn = false;
    if (this.rafId !== null) {
      clearTimeout(this.rafId);
      this.rafId = null;
    }
    try {
      this.zxingControls?.stop();
    } catch {
      // ignore
    }
    this.zxingControls = null;
    if (this.stream) {
      for (const t of this.stream.getTracks()) t.stop();
      this.stream = null;
    }
  }
}

/**
 * Decodes barcodes from an uploaded image (PNG/JPG/WEBP) or PDF file
 * using native `BarcodeDetector`, `@zxing/browser`, and PDF barcode pattern fallback.
 */
export async function decodeBarcodeFromImageOrPdfFile(
  file: File
): Promise<{ codes: string[]; method: string; error?: string }> {
  const isPdf = file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf");
  if (isPdf) {
    try {
      const buf = await file.arrayBuffer();
      const rawLatin = new TextDecoder("latin1").decode(buf);
      const candidates = new Set<string>();
      const gs1Matches = rawLatin.match(/\(01\)\d{14}(?:\(\d{2,4}\)[A-Za-z0-9_-]+)*/g) || [];
      for (const m of gs1Matches) candidates.add(m);
      const digitMatches = rawLatin.match(/\b\d{8,14}\b/g) || [];
      for (const d of digitMatches) {
        if ([8, 12, 13, 14].includes(d.length)) candidates.add(d);
      }
      if (candidates.size > 0) {
        return { codes: Array.from(candidates).slice(0, 10), method: "PDF_TEXT_EXTRACT" };
      }
      return {
        codes: [],
        method: "PDF_TEXT_EXTRACT",
        error: "لم يُعثر على باركود نصي داخل ملف PDF — يُنصح بتصدير الصفحة كصورة PNG/JPG للمسح البصري.",
      };
    } catch {
      return { codes: [], method: "PDF_ERROR", error: "تعذر قراءة ملف PDF" };
    }
  }

  const objectUrl = URL.createObjectURL(file);
  try {
    const win = window as Window & { BarcodeDetector?: NativeBarcodeDetectorCtor };
    if (typeof win.BarcodeDetector === "function" && typeof createImageBitmap === "function") {
      try {
        const bitmap = await createImageBitmap(file);
        const detector = new win.BarcodeDetector({ formats: SUPPORTED_DETECTOR_FORMATS });
        const found = await detector.detect(bitmap);
        bitmap.close();
        if (found.length > 0) {
          return {
            codes: Array.from(new Set(found.map((f) => stripScanAffixes(f.rawValue).cleaned).filter(Boolean))),
            method: "NATIVE_BARCODE_DETECTOR",
          };
        }
      } catch {
        // fallback to ZXing
      }
    }

    const zxing = await import("@zxing/browser");
    const reader = new zxing.BrowserMultiFormatReader();
    const res = await reader.decodeFromImageUrl(objectUrl);
    const cleaned = stripScanAffixes(res.getText()).cleaned;
    return { codes: cleaned ? [cleaned] : [], method: "ZXING_IMAGE" };
  } catch {
    return {
      codes: [],
      method: "ZXING_IMAGE",
      error: "لم يتم التعرف على باركود واضح في الصورة — يرجى التأكد من وضوح الخطوط والإضاءة.",
    };
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

// ---------------------------------------------------------------------------
// 5. LAN / Cradle / Android DataWedge Intent Relay Listener
// ---------------------------------------------------------------------------

export class LanIntentRelayScanner {
  private ws: WebSocket | null = null;
  private bc: BroadcastChannel | null = null;
  private customHandler: ((e: Event) => void) | null = null;
  private messageHandler: ((e: MessageEvent) => void) | null = null;
  private readonly debouncer = createScanDebouncer({ windowMs: 900, minLength: 3 });

  start(options: {
    wsUrl?: string;
    channelName?: string;
    onScan: (event: BarcodeScanEvent) => void;
    onStatus?: (status: string) => void;
    onError?: (err: string) => void;
  }): void {
    this.stop();
    const emit = (raw: string, sourceLabel: string) => {
      const { cleaned } = stripScanAffixes(raw);
      const deb = this.debouncer.accept(cleaned);
      if (deb.accepted) {
        options.onScan({
          code: deb.code,
          raw,
          transport: "LAN_INTENT_RELAY",
          timestamp: new Date().toISOString(),
          meta: { sourceLabel },
        });
      }
    };

    if (typeof window !== "undefined") {
      // Capacitor / Android DataWedge Intent custom DOM events
      this.customHandler = (e: Event) => {
        const detail = (e as CustomEvent<{ code?: string; barcode?: string; data?: string } | string>).detail;
        const raw = typeof detail === "string" ? detail : detail?.code || detail?.barcode || detail?.data || "";
        if (raw) emit(raw, "Android/Capacitor Intent");
      };
      window.addEventListener("uas:native-barcode-scan", this.customHandler);
      window.addEventListener("uas:intent-barcode-scan", this.customHandler);

      // Same-origin window.postMessage relay (e.g. cradle iframe / desktop wrapper)
      this.messageHandler = (e: MessageEvent) => {
        if (e.origin && e.origin !== window.location.origin) return;
        const d = e.data as { type?: string; code?: string; barcode?: string } | null;
        if (d && (d.type === "UAS_BARCODE_SCAN" || d.type === "DATAWEDGE_SCAN")) {
          const raw = d.code || d.barcode || "";
          if (raw) emit(raw, "PostMessage Relay");
        }
      };
      window.addEventListener("message", this.messageHandler);

      // BroadcastChannel for multi-tab LAN cradle relay
      if (typeof BroadcastChannel !== "undefined") {
        this.bc = new BroadcastChannel(options.channelName || "uas-barcode-relay");
        this.bc.onmessage = (evt) => {
          const d = evt.data as { code?: string; barcode?: string } | string;
          const raw = typeof d === "string" ? d : d?.code || d?.barcode || "";
          if (raw) emit(raw, "BroadcastChannel Relay");
        };
      }
    }

    if (options.wsUrl && /^wss?:\/\//i.test(options.wsUrl.trim())) {
      try {
        this.ws = new WebSocket(options.wsUrl.trim());
        this.ws.onopen = () => options.onStatus?.(`متصل بمرحّل LAN (${options.wsUrl})`);
        this.ws.onmessage = (evt) => {
          const text = String(evt.data ?? "");
          try {
            const parsed = JSON.parse(text) as { code?: string; barcode?: string };
            emit(parsed.code || parsed.barcode || text, "LAN WebSocket");
          } catch {
            emit(text, "LAN WebSocket");
          }
        };
        this.ws.onerror = () => options.onError?.("تعذر الاتصال بمرحّل الباركود الشبكي WebSocket.");
      } catch {
        options.onError?.("رابط WebSocket لمرحّل الباركود غير صالح.");
      }
    } else {
      options.onStatus?.("مستعد لاستقبال إشارات Intent / Cradle / BroadcastChannel");
    }
  }

  stop(): void {
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // ignore
      }
      this.ws = null;
    }
    if (this.bc) {
      try {
        this.bc.close();
      } catch {
        // ignore
      }
      this.bc = null;
    }
    if (typeof window !== "undefined") {
      if (this.customHandler) {
        window.removeEventListener("uas:native-barcode-scan", this.customHandler);
        window.removeEventListener("uas:intent-barcode-scan", this.customHandler);
        this.customHandler = null;
      }
      if (this.messageHandler) {
        window.removeEventListener("message", this.messageHandler);
        this.messageHandler = null;
      }
    }
  }
}
