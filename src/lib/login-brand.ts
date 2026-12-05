import targets from "../../targets.json";

export type LoginBrand = "pms" | "telu" | "partel";

export function resolveLoginBrand(override?: string, projectId?: string): LoginBrand {
  if (override) {
    if (override === "pms" || override === "telu" || override === "partel") {
      return override;
    }
    throw new Error("LOGIN_BRAND must be pms, telu, or partel.");
  }

  if (projectId === targets.telu.projectId) return "telu";
  if (projectId === targets.partel.projectId) return "partel";
  return "pms";
}

export const loginLogos = {
  telu: {
    src: "/images/logo-dho-telkom.png",
    alt: "Diploma of Hotel Operations Telkom University",
    width: 935,
    height: 939,
  },
  partel: {
    src: "/images/smk-telkom-logo.png",
    alt: "SMK Pariwisata Telkom Bandung",
    width: 940,
    height: 570,
  },
} as const;
