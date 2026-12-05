import { describe, expect, it } from "vitest";
import targets from "../../targets.json";
import { loginLogos, resolveLoginBrand } from "./login-brand";

describe("login branding", () => {
  it("defaults local development and PMS to the original presentation", () => {
    expect(resolveLoginBrand()).toBe("pms");
    expect(resolveLoginBrand(undefined, targets.pms.projectId)).toBe("pms");
    expect(resolveLoginBrand(undefined, "unknown-project")).toBe("pms");
  });

  it.each(["pms", "telu", "partel"] as const)("recognizes the %s project", (brand) => {
    expect(resolveLoginBrand(undefined, targets[brand].projectId)).toBe(brand);
  });

  it.each(["pms", "telu", "partel"] as const)("supports an explicit %s override", (brand) => {
    expect(resolveLoginBrand(brand, targets.partel.projectId)).toBe(brand);
  });

  it("rejects an invalid explicit brand rather than silently misbranding", () => {
    expect(() => resolveLoginBrand("telkom")).toThrow("LOGIN_BRAND");
  });

  it("uses the existing institutional assets", () => {
    expect(loginLogos.telu.src).toBe("/images/logo-dho-telkom.png");
    expect(loginLogos.partel.src).toBe("/images/smk-telkom-logo.png");
  });
});
