import { useEffect, useState } from "react";
import { api, type SiteConfig } from "./api";

/** Which ticket site the booking links open, and whether they earn a commission. */
export function useSiteConfig(): SiteConfig {
  const [siteConfig, setSiteConfig] = useState<SiteConfig>({ affiliate_links: false });
  useEffect(() => {
    let live = true;
    api.getConfig().then((config) => { if (live) setSiteConfig(config); });
    return () => { live = false; };
  }, []);
  return siteConfig;
}
