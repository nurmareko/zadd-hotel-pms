import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import targets from "../../targets.json";
import { getAppBranding, getAppManifest } from "./app-branding";

const brands = ["pms", "telu", "partel"] as const;

describe("deployment app branding", () => {
  it("defaults development and unknown projects to Frieren/PMS", () => {
    expect(getAppBranding().favicon).toBe("/icons/pms/favicon.ico");
    expect(getAppBranding(undefined, "unknown").favicon).toBe("/icons/pms/favicon.ico");
  });

  it.each(brands)("selects consistent %s browser, Apple, and PWA icons", (brand) => {
    const branding = getAppBranding(undefined, targets[brand].projectId);
    const manifest = getAppManifest(undefined, targets[brand].projectId);
    expect(branding.favicon).toBe(`/icons/${brand}/favicon.ico`);
    expect(branding.icons).toEqual({
      icon: [
        { url: branding.favicon, type: "image/x-icon" },
        { url: `/icons/${brand}/icon-192.png`, type: "image/png", sizes: "192x192" },
      ],
      shortcut: branding.favicon,
      apple: { url: `/icons/${brand}/apple-touch-icon.png`, sizes: "180x180", type: "image/png" },
    });
    expect(manifest.icons).toEqual([
      { src: `/icons/${brand}/icon-192.png`, sizes: "192x192", type: "image/png", purpose: "any" },
      { src: `/icons/${brand}/icon-512.png`, sizes: "512x512", type: "image/png", purpose: "any" },
      { src: `/icons/${brand}/icon-512-maskable.png`, sizes: "512x512", type: "image/png", purpose: "maskable" },
    ]);
    expect(manifest).toMatchObject({ start_url: "/login", scope: "/", display: "standalone", theme_color: "#0f172a" });
  });

  it.each(brands)("honors the explicit %s override", (brand) => {
    expect(getAppBranding(brand, targets.telu.projectId).favicon).toBe(`/icons/${brand}/favicon.ico`);
    expect(getAppManifest(brand, targets.telu.projectId).icons?.[0].src).toBe(`/icons/${brand}/icon-192.png`);
  });

  it("treats an empty override as automatic project selection", () => {
    expect(getAppBranding("", targets.telu.projectId).favicon).toBe("/icons/telu/favicon.ico");
    expect(getAppManifest("", targets.partel.projectId).icons?.[0].src).toBe("/icons/partel/icon-192.png");
  });

  it("preserves the current Partel PWA assets byte-for-byte", () => {
    for (const file of ["icon-192.png", "icon-512.png", "icon-512-maskable.png"]) {
      expect(readFileSync(`public/icons/partel/${file}`)).toEqual(readFileSync(`public/icons/${file}`));
    }
  });

  it("rejects invalid overrides through the canonical resolver", () => {
    expect(() => getAppBranding("invalid")).toThrow("LOGIN_BRAND");
    expect(() => getAppManifest("invalid")).toThrow("LOGIN_BRAND");
  });

  it.each(brands)("ships valid %s ICO and correctly sized PNG assets", (brand) => {
    const root = `public/icons/${brand}`;
    const ico = readFileSync(`${root}/favicon.ico`);
    expect(ico.readUInt16LE(0)).toBe(0);
    expect(ico.readUInt16LE(2)).toBe(1);
    expect(ico.readUInt16LE(4)).toBeGreaterThan(0);
    for (const [file, size] of [["icon-192.png", 192], ["icon-512.png", 512], ["icon-512-maskable.png", 512], ["apple-touch-icon.png", 180]] as const) {
      const png = readFileSync(`${root}/${file}`);
      expect(png.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
      expect(png.readUInt32BE(16)).toBe(size);
      expect(png.readUInt32BE(20)).toBe(size);
    }
  });

  it("removes static files that would override deployment selection", () => {
    expect(existsSync("src/app/favicon.ico")).toBe(false);
    expect(existsSync("public/manifest.webmanifest")).toBe(false);
  });
});
