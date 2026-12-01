const DEFAULT_PROD_URL = "https://gauntlet.berkaysahin.net";

export const SITE_URL =
  process.env.NEXT_PUBLIC_SITE_URL?.replace(/\/$/, "") || DEFAULT_PROD_URL;

export const REPO_URL =
  process.env.NEXT_PUBLIC_REPO_URL?.replace(/\/$/, "") ||
  "https://github.com/berkaysahin-dev/shark-tank-gauntlet";

export function getClientSiteUrl(): string {
  if (typeof window !== "undefined" && window.location?.origin) {
    return window.location.origin;
  }
  return SITE_URL;
}

export function getClientHostLabel(): string {
  if (typeof window !== "undefined" && window.location?.host) {
    return window.location.host;
  }
  try {
    return new URL(SITE_URL).host;
  } catch {
    return "gauntlet.berkaysahin.net";
  }
}

export function isOfficialHostedSite(): boolean {
  if (typeof window === "undefined") {
    return SITE_URL.includes("berkaysahin.net");
  }
  const host = window.location.hostname;
  return host === "berkaysahin.net" || host.endsWith(".berkaysahin.net");
}
