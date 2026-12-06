"use client";

import { SystemTab, SystemTab as SystemSecurityTab } from "@/components/tabs/SystemTab";
import type { ComponentProps } from "react";

export { SystemSecurityTab, SystemTab };
export default function SystemSecurityTabDefault(props: ComponentProps<typeof SystemTab>) {
  return <SystemTab {...props} />;
}

