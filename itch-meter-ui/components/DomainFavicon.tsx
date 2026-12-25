"use client";

import { useState } from "react";
import Image from "next/image";
import { getFaviconUrl } from "@/lib/urlUtils";

export default function DomainFavicon({ url }: { url: string | null | undefined }) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const faviconUrl = getFaviconUrl(url);

  if (!faviconUrl || failedUrl === faviconUrl) {
    return null;
  }

  return (
    <Image
      src={faviconUrl}
      alt=""
      width={16}
      height={16}
      unoptimized
      aria-hidden="true"
      onError={() => setFailedUrl(faviconUrl)}
      className="w-4 h-4 rounded-sm shrink-0 inline-block"
    />
  );
}
