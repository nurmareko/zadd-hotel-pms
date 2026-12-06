import type { MetadataRoute } from "next";
import { getAppManifest } from "@/lib/app-branding";

export default function manifest(): MetadataRoute.Manifest {
  return getAppManifest(process.env.LOGIN_BRAND, process.env.VERCEL_PROJECT_ID);
}
