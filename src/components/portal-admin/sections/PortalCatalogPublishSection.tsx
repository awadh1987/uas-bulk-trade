"use client";

import { PortalCatalogBoardAdminSection } from "@/components/portal-admin/PortalCatalogBoardAdminSection";
import type { TenantFormConfig } from "@/lib/clientPortal/portalConfig";

export interface PortalCatalogPublishSectionProps {
  formConfig: TenantFormConfig | null;
  hideTestRecords: boolean;
  onToast: (msg: string) => void;
}

export function PortalCatalogPublishSection({
  formConfig,
  hideTestRecords,
  onToast,
}: Readonly<PortalCatalogPublishSectionProps>) {
  return (
    <PortalCatalogBoardAdminSection
      formConfig={formConfig}
      hideTestRecords={hideTestRecords}
      onToast={onToast}
    />
  );
}
