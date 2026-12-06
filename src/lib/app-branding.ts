import type { Metadata, MetadataRoute } from "next";
import { resolveLoginBrand } from "./login-brand";

export function getAppBranding(override?: string, projectId?: string) {
  const brand = resolveLoginBrand(override, projectId);
  const iconRoot = `/icons/${brand}`;
  const favicon = `${iconRoot}/favicon.ico`;
  const icons = {
    icon: [
      { url: favicon, type: "image/x-icon" },
      { url: `${iconRoot}/icon-192.png`, type: "image/png", sizes: "192x192" },
    ],
    shortcut: favicon,
    apple: { url: `${iconRoot}/apple-touch-icon.png`, sizes: "180x180", type: "image/png" },
  } satisfies Metadata["icons"];

  return { iconRoot, favicon, icons };
}

export function getAppManifest(override?: string, projectId?: string): MetadataRoute.Manifest {
  const { iconRoot } = getAppBranding(override, projectId);
  return {
    name: "ZADD Hotel Management",
    short_name: "ZADD Hotel Management",
    description: "ZADD Hotel Management",
    start_url: "/login",
    scope: "/",
    display: "standalone",
    orientation: "portrait",
    background_color: "#ffffff",
    theme_color: "#0f172a",
    icons: [
      { src: `${iconRoot}/icon-192.png`, sizes: "192x192", type: "image/png", purpose: "any" },
      { src: `${iconRoot}/icon-512.png`, sizes: "512x512", type: "image/png", purpose: "any" },
      { src: `${iconRoot}/icon-512-maskable.png`, sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
