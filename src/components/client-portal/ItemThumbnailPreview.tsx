"use client";

import { ItemMediaControl } from "@/components/ItemMediaControl";

interface ItemThumbnailPreviewProps {
  imageUrl?: string | null;
  alt: string;
  sizeClass?: string;
  sku?: string | null;
  unitLabel?: string | null;
  stockLabel?: string | null;
  priceLabel?: string | null;
}

export function ItemThumbnailPreview({
  imageUrl,
  alt,
  sizeClass = "w-14 h-14",
  sku,
  unitLabel,
  stockLabel,
  priceLabel,
}: ItemThumbnailPreviewProps) {
  return (
    <ItemMediaControl
      imageUrl={imageUrl}
      itemName={alt}
      sku={sku}
      unitLabel={unitLabel}
      stockLabel={stockLabel}
      priceLabel={priceLabel}
      sizeClass={sizeClass}
      canUpload={false}
      showQuickActions={false}
    />
  );
}
