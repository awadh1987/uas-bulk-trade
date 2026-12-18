"use client";

import { ItemMediaControl } from "@/components/ItemMediaControl";
import type { ItemMediaEntry } from "@/lib/itemMediaTypes";

interface ItemThumbnailPreviewProps {
  imageUrl?: string | null;
  mediaGallery?: ItemMediaEntry[] | null;
  shortVideoUrl?: string | null;
  videoPosterUrl?: string | null;
  videoDurationSec?: number | null;
  alt: string;
  sizeClass?: string;
  sku?: string | null;
  unitLabel?: string | null;
  stockLabel?: string | null;
  priceLabel?: string | null;
}

export function ItemThumbnailPreview({
  imageUrl,
  mediaGallery,
  shortVideoUrl,
  videoPosterUrl,
  videoDurationSec,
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
      mediaGallery={mediaGallery}
      shortVideoUrl={shortVideoUrl}
      videoPosterUrl={videoPosterUrl}
      videoDurationSec={videoDurationSec}
      publicOnly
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
