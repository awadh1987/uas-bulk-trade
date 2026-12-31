"use client";

import { AccountingSettingsPanel } from "@/components/AccountingSettingsPanel";
import { TaxCodesPanel } from "@/components/TaxCodesPanel";
import { ApprovalRulesMatrixPanel } from "@/components/ApprovalRulesMatrixPanel";
import type { LanguageCode } from "@/types/uas";

export interface SystemAccountingTaxSectionProps {
  lang: LanguageCode;
  readOnly: boolean;
  onToast: (msg: string) => void;
}

export function SystemAccountingTaxSection({
  lang,
  readOnly,
  onToast,
}: Readonly<SystemAccountingTaxSectionProps>) {
  return (
    <div className="space-y-5">
      <div className="card-surface rounded-2xl p-5">
        <AccountingSettingsPanel
          lang={lang}
          readOnly={readOnly}
          onToast={onToast}
        />
      </div>
      <TaxCodesPanel
        lang={lang}
        readOnly={readOnly}
        onToast={onToast}
      />
      <ApprovalRulesMatrixPanel
        readOnly={readOnly}
        onToast={onToast}
      />
    </div>
  );
}
