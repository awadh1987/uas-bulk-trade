import {
  dDiv,
  dMul,
  dSub,
  round2Decimal,
  round4Decimal,
  toDecimalNumber,
} from "@/lib/decimalMath";

export type LinePricingMode = "QTY" | "AMOUNT";

export function normalizeLinePricingMode(raw: unknown): LinePricingMode {
  return String(raw || "").trim().toUpperCase() === "AMOUNT" ? "AMOUNT" : "QTY";
}

export interface AmountPricingInput {
  pricingMode?: LinePricingMode | string | null;
  /** Catalog unit price — strictly preserved, never mutated in AMOUNT mode. */
  unitPrice: number;
  /** Entered quantity (used when pricingMode === "QTY"). */
  quantity?: number | null;
  /** Requested monetary amount (used when pricingMode === "AMOUNT"). */
  requestedAmount?: number | null;
  /** Conversion multiplier to base stock unit (default 1). */
  factorToBase?: number | null;
  /** Whether fractional/partial quantities of this item/unit are allowed (default true). */
  allowPartial?: boolean | null;
  /** Configured quantity step increment (DB default 1). */
  stepQty?: number | null;
  /** Configured minimum order quantity (DB default 1). */
  minOrderQty?: number | null;
  /** Available base stock in StockBucket (optional pre-check). */
  availableBaseQty?: number | null;
}

export interface AmountPricingSuccess {
  ok: true;
  pricingMode: LinePricingMode;
  /** Catalog unit price preserved verbatim (never mutated). */
  unitPrice: number;
  /** Requested monetary budget (null in QTY mode). */
  requestedAmount: number | null;
  /** Derived or entered quantity rounded to 4 decimals. */
  derivedQty: number;
  /** Required base stock quantity = derivedQty * factorToBase. */
  derivedBaseQty: number;
  /** Exact invoice line total = round2(derivedQty * unitPrice) — zero silent revenue plugs. */
  effectiveLineTotal: number;
  /**
   * Explicit unallocated remainder = max(0, requestedAmount - effectiveLineTotal).
   * Must be returned as cash change or recorded explicitly as customer advance — NEVER plugged into revenue.
   */
  changeOrAdvanceRemainder: number;
  /** Whether derivedBaseQty exceeds availableBaseQty (when provided). */
  exceedsAvailableStock: boolean;
}

export interface AmountPricingFailure {
  ok: false;
  code:
    | "AMOUNT_MODE_REQUIRES_UNIT_PRICE"
    | "INVALID_REQUESTED_AMOUNT"
    | "INVALID_QUANTITY"
    | "ITEM_NOT_DIVISIBLE"
    | "STEP_QTY_VIOLATION"
    | "BELOW_MIN_ORDER_QTY"
    | "INSUFFICIENT_AVAILABLE_STOCK";
  error: string;
  suggestedQty?: number;
  suggestedAmount?: number;
  suggestedRemainder?: number;
}

export type AmountPricingResult = AmountPricingSuccess | AmountPricingFailure;

const SCALE = 10_000;

function isMultipleOfStep(qty: number, step: number): boolean {
  if (!(step > 0)) return true;
  const scaledQty = Math.round(qty * SCALE);
  const scaledStep = Math.round(step * SCALE);
  if (scaledStep <= 0) return true;
  const rem = scaledQty % scaledStep;
  return rem === 0 || Math.abs(rem - scaledStep) <= 1 || rem <= 1;
}

function floorToStep(qty: number, step: number): number {
  if (!(step > 0)) return round4Decimal(qty);
  const scaledQty = Math.round(qty * SCALE);
  const scaledStep = Math.round(step * SCALE);
  if (scaledStep <= 0) return round4Decimal(qty);
  const steps = Math.floor(scaledQty / scaledStep);
  return round4Decimal((steps * scaledStep) / SCALE);
}

/**
 * Pure, high-precision Decimal pricing resolver for both QTY and AMOUNT modes.
 *
 * Guarantees:
 * 1. Never mutates catalog `unitPrice`.
 * 2. Computes `derivedQty = dDiv(requestedAmount, unitPrice, 4)` in AMOUNT mode.
 * 3. Enforces per-item divisibility (`allowPartial`) and `stepQty` / `minOrderQty` guards.
 * 4. Computes `derivedBaseQty = dMul(derivedQty, factorToBase, 4)` for `StockBucket.availableBaseQty` checks.
 * 5. Keeps `effectiveLineTotal = round2(derivedQty * unitPrice)` strictly balanced (`Σ DR = Σ CR`)
 *    with any sub-unit rounding difference exposed explicitly in `changeOrAdvanceRemainder`
 *    (zero silent revenue plugs).
 */
export function resolveLineAmountPricing(input: AmountPricingInput): AmountPricingResult {
  const pricingMode = normalizeLinePricingMode(input.pricingMode);
  const unitPrice = Math.max(0, round2Decimal(toDecimalNumber(input.unitPrice, 0)));
  const factorToBase = Math.max(0.0001, round4Decimal(toDecimalNumber(input.factorToBase, 1)));
  const allowPartial = input.allowPartial !== false;
  const rawStepQty = toDecimalNumber(input.stepQty, 1);
  const stepQty = rawStepQty > 0 ? round4Decimal(rawStepQty) : 1;
  const rawMinQty = toDecimalNumber(input.minOrderQty, 1);
  const minOrderQty = rawMinQty > 0 ? round4Decimal(rawMinQty) : 1;

  if (pricingMode === "QTY") {
    const qty = round4Decimal(toDecimalNumber(input.quantity, 0));
    if (!Number.isFinite(qty) || qty <= 0) {
      return {
        ok: false,
        code: "INVALID_QUANTITY",
        error: "INVALID_QUANTITY: الكمية يجب أن تكون أكبر من الصفر.",
      };
    }
    const isFractional = Math.abs(qty - Math.round(qty)) > 1e-4;
    if (!allowPartial && isFractional) {
      return {
        ok: false,
        code: "ITEM_NOT_DIVISIBLE",
        error: "ITEM_NOT_DIVISIBLE: هذا الصنف/الوحدة غير قابل للتجزئة — يرجى إدخال كمية صحيحة.",
      };
    }
    const effectiveQtyStep = !allowPartial ? Math.max(1, Math.round(stepQty)) : stepQty !== 1 ? stepQty : null;
    if (effectiveQtyStep !== null && !isMultipleOfStep(qty, effectiveQtyStep)) {
      return {
        ok: false,
        code: "STEP_QTY_VIOLATION",
        error: `STEP_QTY_VIOLATION: الكمية (${qty}) لا تطابق خطوة البيع المسموحة (${effectiveQtyStep}).`,
      };
    }
    const enforceQtyMin = !allowPartial ? minOrderQty : minOrderQty !== 1 ? minOrderQty : 0;
    if (enforceQtyMin > 0 && dSub(qty, enforceQtyMin, 4) < -1e-4) {
      return {
        ok: false,
        code: "BELOW_MIN_ORDER_QTY",
        error: `BELOW_MIN_ORDER_QTY: الكمية (${qty}) أقل من الحد الأدنى المسموح (${enforceQtyMin}).`,
      };
    }
    const derivedBaseQty = round4Decimal(dMul(qty, factorToBase, 4));
    const effectiveLineTotal = round2Decimal(dMul(qty, unitPrice, 4));
    const exceedsAvailableStock =
      input.availableBaseQty !== null &&
      input.availableBaseQty !== undefined &&
      derivedBaseQty > toDecimalNumber(input.availableBaseQty, 0) + 0.0001;

    return {
      ok: true,
      pricingMode: "QTY",
      unitPrice,
      requestedAmount: null,
      derivedQty: qty,
      derivedBaseQty,
      effectiveLineTotal,
      changeOrAdvanceRemainder: 0,
      exceedsAvailableStock,
    };
  }

  // pricingMode === "AMOUNT"
  if (!(unitPrice > 0)) {
    return {
      ok: false,
      code: "AMOUNT_MODE_REQUIRES_UNIT_PRICE",
      error:
        "AMOUNT_MODE_REQUIRES_UNIT_PRICE: الشراء بالمبلغ يتطلب وجود سعر وحدة من الكتالوج أكبر من الصفر.",
    };
  }

  const requestedAmount = round2Decimal(toDecimalNumber(input.requestedAmount, 0));
  if (!Number.isFinite(requestedAmount) || requestedAmount <= 0) {
    return {
      ok: false,
      code: "INVALID_REQUESTED_AMOUNT",
      error: "INVALID_REQUESTED_AMOUNT: المبلغ المطلوب يجب أن يكون أكبر من الصفر.",
    };
  }

  // Compute derivedQty = requestedAmount / unitPrice using exact Decimal division.
  // Floor-truncate if 4-decimal rounding would exceed requestedAmount so we never overcharge the customer.
  let derivedQty = round4Decimal(dDiv(requestedAmount, unitPrice, 4));
  if (derivedQty <= 0) {
    return {
      ok: false,
      code: "INVALID_REQUESTED_AMOUNT",
      error: "INVALID_REQUESTED_AMOUNT: المبلغ المطلوب صغير جداً مقارنة بسعر الوحدة.",
    };
  }
  if (round2Decimal(dMul(derivedQty, unitPrice, 4)) > requestedAmount + 0.0001) {
    const down = round4Decimal(dSub(derivedQty, 0.0001, 4));
    if (down > 0) derivedQty = down;
  }

  // Per-item divisibility guard (indivisible items cannot be split into fractional units)
  const isFractional = Math.abs(derivedQty - Math.round(derivedQty)) > 1e-4;
  if (!allowPartial && isFractional) {
    const suggestedQty = Math.floor(derivedQty);
    const suggestedAmount = round2Decimal(dMul(suggestedQty, unitPrice, 4));
    const suggestedRemainder = Math.max(0, round2Decimal(dSub(requestedAmount, suggestedAmount, 2)));
    return {
      ok: false,
      code: "ITEM_NOT_DIVISIBLE",
      error:
        suggestedQty >= 1
          ? `ITEM_NOT_DIVISIBLE: هذا الصنف/الوحدة غير قابل للتجزئة (الناتج ${derivedQty}). يمكنك شراء ${suggestedQty} بسعر ${suggestedAmount} وإرجاع باقي ${suggestedRemainder}.`
          : `ITEM_NOT_DIVISIBLE: هذا الصنف/الوحدة غير قابل للتجزئة — الحد الأدنى وحدة واحدة بسعر ${unitPrice}.`,
      suggestedQty: suggestedQty >= 1 ? suggestedQty : 1,
      suggestedAmount: suggestedQty >= 1 ? suggestedAmount : unitPrice,
      suggestedRemainder: suggestedQty >= 1 ? suggestedRemainder : 0,
    };
  }

  // Per-item step guard:
  // - When allowPartial === false: enforce integer stepQty (default 1 or configured > 1).
  // - When allowPartial === true: if stepQty !== 1 (explicit fractional step like 0.25/0.5 or multi-unit step > 1), enforce it strictly.
  const effectiveStep = !allowPartial ? Math.max(1, Math.round(stepQty)) : stepQty !== 1 ? stepQty : null;
  if (effectiveStep !== null && !isMultipleOfStep(derivedQty, effectiveStep)) {
    const suggestedQty = floorToStep(derivedQty, effectiveStep);
    const suggestedAmount = round2Decimal(dMul(suggestedQty, unitPrice, 4));
    const suggestedRemainder = Math.max(0, round2Decimal(dSub(requestedAmount, suggestedAmount, 2)));
    return {
      ok: false,
      code: "STEP_QTY_VIOLATION",
      error:
        suggestedQty > 0
          ? `STEP_QTY_VIOLATION: الكمية المشتقة (${derivedQty}) لا تطابق خطوة التجزئة المسموحة (${effectiveStep}). أقرب كمية صالحة: ${suggestedQty} بقيمة ${suggestedAmount} (باقي ${suggestedRemainder}).`
          : `STEP_QTY_VIOLATION: المبلغ أقل من أصغر خطوة تجزئة مسموحة (${effectiveStep} × ${unitPrice} = ${round2Decimal(dMul(effectiveStep, unitPrice, 4))}).`,
      suggestedQty: suggestedQty > 0 ? suggestedQty : effectiveStep,
      suggestedAmount:
        suggestedQty > 0 ? suggestedAmount : round2Decimal(dMul(effectiveStep, unitPrice, 4)),
      suggestedRemainder: suggestedQty > 0 ? suggestedRemainder : 0,
    };
  }

  // Minimum order quantity guard:
  // - When allowPartial === false: enforce minOrderQty >= 1.
  // - When allowPartial === true: enforce minOrderQty when explicitly configured (< 1 or > 1; schema default 1 allows fractional partial sales).
  const enforceMin = !allowPartial ? minOrderQty : minOrderQty !== 1 ? minOrderQty : 0;
  if (enforceMin > 0 && dSub(derivedQty, enforceMin, 4) < -1e-4) {
    return {
      ok: false,
      code: "BELOW_MIN_ORDER_QTY",
      error: `BELOW_MIN_ORDER_QTY: الكمية المشتقة (${derivedQty}) أقل من الحد الأدنى المسموح (${enforceMin}).`,
      suggestedQty: enforceMin,
      suggestedAmount: round2Decimal(dMul(enforceMin, unitPrice, 4)),
      suggestedRemainder: 0,
    };
  }

  const derivedBaseQty = round4Decimal(dMul(derivedQty, factorToBase, 4));
  const effectiveLineTotal = round2Decimal(dMul(derivedQty, unitPrice, 4));
  const changeOrAdvanceRemainder = Math.max(
    0,
    round2Decimal(dSub(requestedAmount, effectiveLineTotal, 2))
  );
  const exceedsAvailableStock =
    input.availableBaseQty !== null &&
    input.availableBaseQty !== undefined &&
    derivedBaseQty > toDecimalNumber(input.availableBaseQty, 0) + 0.0001;

  return {
    ok: true,
    pricingMode: "AMOUNT",
    unitPrice,
    requestedAmount,
    derivedQty,
    derivedBaseQty,
    effectiveLineTotal,
    changeOrAdvanceRemainder,
    exceedsAvailableStock,
  };
}

/**
 * Resolves effective divisibility & step rules for a catalog item + chosen unit conversion.
 */
export function resolveItemUnitDivisibility(params: {
  item?: {
    allowPartial?: boolean | null;
    stepQty?: number | { toString(): string } | null;
    minOrderQty?: number | { toString(): string } | null;
  } | null;
  conversion?: {
    allowPartial?: boolean | null;
    stepQty?: number | { toString(): string } | null;
    minOrderQty?: number | { toString(): string } | null;
    factorToBase?: number | { toString(): string } | null;
    multiplierToBase?: number | { toString(): string } | null;
  } | null;
}): { allowPartial: boolean; stepQty: number; minOrderQty: number } {
  if (params.conversion) {
    const itemAllows = params.item?.allowPartial !== false;
    const convAllows = params.conversion.allowPartial !== false;
    const step = toDecimalNumber(params.conversion.stepQty, 1);
    const min = toDecimalNumber(params.conversion.minOrderQty, 1);
    return {
      allowPartial: itemAllows && convAllows,
      stepQty: step > 0 ? round4Decimal(step) : 1,
      minOrderQty: min > 0 ? round4Decimal(min) : 1,
    };
  }
  const itemAllows = params.item?.allowPartial !== false;
  const step = toDecimalNumber(params.item?.stepQty, 1);
  const min = toDecimalNumber(params.item?.minOrderQty, 1);
  return {
    allowPartial: itemAllows,
    stepQty: step > 0 ? round4Decimal(step) : 1,
    minOrderQty: min > 0 ? round4Decimal(min) : 1,
  };
}
