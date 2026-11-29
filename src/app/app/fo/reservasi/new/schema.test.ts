import { describe, expect, it } from "vitest";

import { EditReservationSchema, UnifiedReservationSchema } from "./schema";
import { DepositCollectionSchema } from "@/lib/check-in/schema";

const validInput = {
  fullName: "Tamu Uji",
  phone: "+628123456789",
  idType: "KTP",
  arrivalDate: "2026-10-01",
  departureDate: "2026-10-02",
  reservationType: "INDIVIDUAL",
  arrangementType: "RO",
  stayFeeKinds: [],
  rooms: [{ roomTypeId: 1, roomId: null, adults: 1, children: 0 }],
};

describe("creation contact and deposit validation", () => {
  it.each([undefined, "", "   "])("requires phone %j with precise copy", (phone) => {
    const result = UnifiedReservationSchema.safeParse({ ...validInput, phone });
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error.issues[0]).toMatchObject({ path: ["phone"], message: "Phone number is required" });
  });
  it("trims phone and enforces its maximum length", () => {
    expect(UnifiedReservationSchema.parse({ ...validInput, phone: "  123  " }).phone).toBe("123");
    expect(UnifiedReservationSchema.safeParse({ ...validInput, phone: "1".repeat(21) }).success).toBe(false);
  });
  it.each([undefined, "", "KTP"])("accepts optional creation ID %j", (idType) => {
    expect(UnifiedReservationSchema.parse({ ...validInput, idType }).idType).toBe(idType || null);
  });
  it("preserves optional edit phone", () => {
    expect(EditReservationSchema.parse({ ...validInput, ...validInput.rooms[0], phone: "" }).phone).toBeNull();
  });
  it("does not allow zero to bypass deposit collection validation", () => {
    expect(UnifiedReservationSchema.safeParse({ ...validInput, advanceDepositAmount: 0, collectDepositNow: true }).success).toBe(false);
  });
  it.each([undefined, 1, 125000, 12.5])("accepts numeric creation deposit %j", (advanceDepositAmount) => {
    expect(UnifiedReservationSchema.parse({ ...validInput, advanceDepositAmount }).advanceDepositAmount).toBe(advanceDepositAmount);
  });
  it.each([0, 0.5, -1, "100", null, NaN, Infinity])("rejects invalid creation deposit %j", (advanceDepositAmount) => {
    expect(UnifiedReservationSchema.safeParse({ ...validInput, advanceDepositAmount }).success).toBe(false);
  });
  it.each([undefined, 1, 125000])("accepts optional positive collection amount %j", (amount) => {
    expect(DepositCollectionSchema.parse({ reservationId: 1, depositMethod: "CASH", amount }).amount).toBe(amount);
  });
  it.each([0, -1, "100", null, NaN, Infinity])("rejects invalid collection amount %j", (amount) => {
    expect(DepositCollectionSchema.safeParse({ reservationId: 1, depositMethod: "CASH", amount }).success).toBe(false);
  });
});

describe("custom meal unit price schema", () => {
  it.each([undefined, 0, 12.5, 100_000_000])("accepts optional numeric price %j", (customMealUnitPrice) => {
    expect(UnifiedReservationSchema.parse({ ...validInput, customMealUnitPrice }).customMealUnitPrice).toBe(customMealUnitPrice);
  });

  it.each([-1, 100_000_001, NaN, Infinity, -Infinity, "45000", "", null, true])("rejects invalid price %j at its field", (customMealUnitPrice) => {
    const result = UnifiedReservationSchema.safeParse({ ...validInput, customMealUnitPrice });
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error.issues[0].path).toEqual(["customMealUnitPrice"]);
  });
});

describe("reservation stay fee schema", () => {
  it.each([1, 2])("defaults omitted fees to [] for %i rooms", (roomCount) => {
    const input = { ...validInput, rooms: Array.from({ length: roomCount }, () => validInput.rooms[0]) };
    Reflect.deleteProperty(input, "stayFeeKinds");
    expect(UnifiedReservationSchema.parse(input).stayFeeKinds).toEqual([]);
  });

  it.each([1, 2])("accepts empty fees for %i rooms", (roomCount) => {
    expect(UnifiedReservationSchema.parse({
      ...validInput,
      rooms: Array.from({ length: roomCount }, () => validInput.rooms[0]),
    }).stayFeeKinds).toEqual([]);
  });

  it.each([1, 2])("accepts explicit fees for %i rooms", (roomCount) => {
    const stayFeeKinds = ["EARLY_CHECK_IN", "LATE_CHECK_OUT"];
    expect(UnifiedReservationSchema.parse({
      ...validInput,
      rooms: Array.from({ length: roomCount }, () => validInput.rooms[0]),
      stayFeeKinds,
    }).stayFeeKinds).toEqual(stayFeeKinds);
  });

  it.each([
    null,
    ["INVALID"],
    ["EARLY_CHECK_IN", "EARLY_CHECK_IN"],
    ["EARLY_CHECK_IN", "LATE_CHECK_OUT", "EARLY_CHECK_IN"],
  ])("rejects invalid fees %j", (stayFeeKinds) => {
    const result = UnifiedReservationSchema.safeParse({ ...validInput, stayFeeKinds });
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error.issues[0].path[0]).toBe("stayFeeKinds");
  });
});

describe("per-room occupant schema", () => {
  it.each([undefined, "", "   ", "  Sari Putri  ", "A".repeat(100)])("accepts and trims occupant %j", (occupantName) => {
    const parsed = UnifiedReservationSchema.parse({
      ...validInput,
      rooms: [{ ...validInput.rooms[0], occupantName }],
    });
    expect(parsed.rooms[0].occupantName).toBe(occupantName?.trim());
  });

  it.each(["A".repeat(101), null, 123])("rejects invalid occupant %j", (occupantName) => {
    const result = UnifiedReservationSchema.safeParse({
      ...validInput,
      rooms: [{ ...validInput.rooms[0], occupantName }],
    });
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error.issues[0].path).toEqual(["rooms", 0, "occupantName"]);
  });
});

describe("per-room custom rate schema", () => {
  it.each([undefined, "", "   "])("omits blank rate %j instead of coercing to zero", (customRate) => {
    const parsed = UnifiedReservationSchema.parse({ ...validInput, rooms: [{ ...validInput.rooms[0], customRate }] });
    expect(parsed.rooms[0].customRate).toBeUndefined();
  });

  it.each(["0", "100000000", " 450000 "])("accepts integer rate %j", (customRate) => {
    const parsed = UnifiedReservationSchema.parse({ ...validInput, rooms: [{ ...validInput.rooms[0], customRate, customRateReason: "  Kesepakatan tamu  " }] });
    expect(parsed.rooms[0].customRate).toBe(Number(customRate));
    expect(parsed.rooms[0].customRateReason).toBe("Kesepakatan tamu");
  });

  it.each(["-1", "1.5", "100000001", "NaN", "Infinity", null, true, [], {}])("rejects invalid rate %j", (customRate) => {
    const parsed = UnifiedReservationSchema.safeParse({ ...validInput, rooms: [{ ...validInput.rooms[0], customRate }] });
    expect(parsed.success).toBe(false);
    if (!parsed.success) expect(parsed.error.issues[0].path).toEqual(["rooms", 0, "customRate"]);
  });

  it.each([undefined, "", "   ", "a".repeat(255)])("accepts optional trimmed reason %j", (customRateReason) => {
    const parsed = UnifiedReservationSchema.parse({ ...validInput, rooms: [{ ...validInput.rooms[0], customRateReason }] });
    expect(parsed.rooms[0].customRateReason).toBe(customRateReason?.trim() || undefined);
  });

  it("rejects reasons longer than 255 characters", () => {
    const parsed = UnifiedReservationSchema.safeParse({ ...validInput, rooms: [{ ...validInput.rooms[0], customRateReason: "a".repeat(256) }] });
    expect(parsed.success).toBe(false);
    if (!parsed.success) expect(parsed.error.issues[0].path).toEqual(["rooms", 0, "customRateReason"]);
  });
});

describe("reservation guest link schema", () => {
  it.each([undefined, null, 42, "42"])("accepts optional guestId %s", (guestId) => {
    const parsed = UnifiedReservationSchema.parse({ ...validInput, guestId });
    expect(parsed.guestId).toBe(guestId == null ? guestId : 42);
  });

  it.each([0, -1, 1.5, "invalid", "", Infinity])("rejects invalid guestId %s", (guestId) => {
    const result = UnifiedReservationSchema.safeParse({ ...validInput, guestId });
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error.issues[0].path).toEqual(["guestId"]);
  });

  it("still requires guest fields when linking an existing guest", () => {
    expect(UnifiedReservationSchema.safeParse({ ...validInput, guestId: 42, fullName: "" }).success).toBe(false);
    expect(UnifiedReservationSchema.safeParse({ ...validInput, guestId: 42, phone: "" }).success).toBe(false);
  });
});
