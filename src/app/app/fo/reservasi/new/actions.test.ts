import { Prisma, ReservationStatus, RoomStatus } from "@prisma/client";
import { permanentRedirect } from "next/navigation";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  collectAdvanceDeposit: vi.fn(),
  articleFindMany: vi.fn(),
  cookieSet: vi.fn(),
  cookies: vi.fn(),
  logActivity: vi.fn(),
  redirect: vi.fn(),
  revalidatePath: vi.fn(),
  resolveNightlySchedule: vi.fn(),
  roomTypeFindMany: vi.fn(),
  reservationFindMany: vi.fn(),
  roomBlockFindMany: vi.fn(),
  folioCount: vi.fn(),
  transaction: vi.fn(),
}));

vi.mock("@/auth", () => ({ auth: mocks.auth }));
vi.mock("@/lib/check-in/actions", () => ({ collectAdvanceReservationDeposit: mocks.collectAdvanceDeposit }));
vi.mock("@/lib/activity-log", () => ({ logActivity: mocks.logActivity }));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    article: { findMany: mocks.articleFindMany },
    roomType: { findMany: mocks.roomTypeFindMany },
    reservation: { findMany: mocks.reservationFindMany },
    roomBlock: { findMany: mocks.roomBlockFindMany },
    folio: { count: mocks.folioCount },
    $transaction: mocks.transaction,
  },
  TRANSACTION_OPTIONS: {},
}));
vi.mock("@/lib/pricing-resolver", () => {
  class PricingResolutionError extends Error {}

  return {
    PricingResolutionError,
    resolveNightlySchedule: mocks.resolveNightlySchedule,
  };
});
vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock("next/headers", () => ({ cookies: mocks.cookies }));
vi.mock("next/navigation", async (importOriginal) => {
  const actual = await importOriginal<typeof import("next/navigation")>();

  return { ...actual, redirect: mocks.redirect };
});

import { PricingResolutionError } from "@/lib/pricing-resolver";
import { ReservationStayFeeError } from "@/lib/reservation-stay-fees";
import { STAY_FEE_DEFINITIONS } from "@/lib/reservation-stay-fee-definitions";
import {
  cancelReservation,
  createReservation,
  getReservationQuote,
  updateReservation,
} from "./actions";

import { UnifiedReservationSchema } from "./schema";
import { getRoomOptions } from "./reservation-form";

describe("reservation room options", () => {
  const base = {
    activeRoomBlocks: [],
    activeReservations: [],
    allRooms: [{ id: 1, number: "101", floor: 1, roomTypeId: 1, bedType: "TWIN" as const, status: "VC" }],
    arrivalDate: "2026-09-17",
    departureDate: "2026-09-19",
    roomTypeId: 1,
    selectedRoomIds: [],
    currentRoomId: 0,
  };

  it.each([0, 1])("disables physical OOO without a block, including current selection %i", (currentRoomId) => {
    const [option] = getRoomOptions({ ...base, currentRoomId, allRooms: [{ ...base.allRooms[0], status: "OOO" }] });
    expect(option).toMatchObject({ bedType: "TWIN", status: "OOO", isAvailable: false });
    expect(option.block).toBeUndefined();
  });

  it.each(["KING", "QUEEN", "TWIN", "SINGLE"] as const)("preserves %s and keeps an unblocked room available", (bedType) => {
    expect(getRoomOptions({ ...base, allRooms: [{ ...base.allRooms[0], bedType }] })[0]).toMatchObject({ bedType, isAvailable: true });
  });

  it("preserves block, overlap, duplicate-selection and room-type filtering", () => {
    expect(getRoomOptions({ ...base, activeRoomBlocks: [{ id: 1, roomId: 1, startDate: "2026-09-18", endDate: "2026-09-20", status: "ACTIVE", reason: "MAINTENANCE" }] })[0].isAvailable).toBe(false);
    expect(getRoomOptions({ ...base, activeReservations: [{ id: 1, roomId: 1, arrivalDate: "2026-09-18", departureDate: "2026-09-20" }] })[0].isAvailable).toBe(false);
    expect(getRoomOptions({ ...base, selectedRoomIds: [1] })[0].isAvailable).toBe(false);
    expect(getRoomOptions({ ...base, selectedRoomIds: [1], currentRoomId: 1 })[0].isAvailable).toBe(true);
    expect(getRoomOptions({ ...base, roomTypeId: 2 })).toEqual([]);
  });

  it("allows back-to-back stays and non-overlapping blocks", () => {
    expect(getRoomOptions({ ...base, activeReservations: [{ id: 1, roomId: 1, arrivalDate: "2026-09-16", departureDate: base.arrivalDate }], activeRoomBlocks: [{ id: 1, roomId: 1, startDate: base.departureDate, endDate: "2026-09-20", status: "ACTIVE", reason: "MAINTENANCE" }] })[0].isAvailable).toBe(true);
  });
});

const validCreateInput = {
  fullName: "Tamu Uji",
  idType: "KTP",
  idNumber: "",
  phone: "+628123456789",
  email: "",
  address: "",
  nationality: "Indonesia",
  arrivalDate: "2026-10-01",
  departureDate: "2026-10-02",
  reservationType: "INDIVIDUAL",
  arrangementType: "RO",
  notes: "",
  stayFeeKinds: [],
  rooms: [{ roomTypeId: 1, roomId: 10, adults: 1, children: 0 }],
};

const validEditInput = {
  fullName: "Tamu Uji",
  idType: "KTP",
  idNumber: "",
  phone: "",
  email: "",
  address: "",
  nationality: "Indonesia",
  roomTypeId: 1,
  roomId: 10,
  arrivalDate: "2026-10-01",
  departureDate: "2026-10-02",
  adults: 1,
  children: 0,
  reservationType: "INDIVIDUAL",
  arrangementType: "RO",
  notes: "",
};

function transactionClient(options: {
  roomType?: { id: number; baseRate: number; capacity: number } | null;
  room?: {
    id: number;
    number: string;
    roomTypeId: number;
    status: RoomStatus;
  } | null;
  overlap?: { id: number } | null;
  blocked?: boolean;
  reservation?: {
    id: number;
    status: ReservationStatus;
    folio: { id: number } | null;
  } | null;
  updatedCount?: number;
} = {}) {
  return {
    article: { findMany: vi.fn().mockResolvedValue([]) },
    $queryRaw: vi.fn(async () => []),
    $executeRaw: vi.fn().mockResolvedValue(1),
    roomBlock: { findMany: vi.fn(async () => options.blocked ? [{ id: 1, roomId: 10, startDate: new Date("2026-10-01"), endDate: new Date("2026-10-02"), status: "ACTIVE", reason: "MAINTENANCE" }] : []) },
    roomType: {
      findUnique: vi.fn(async () => options.roomType ?? null),
    },
    room: {
      findUnique: vi.fn(async () => options.room ?? null),
    },
    reservation: {
      findFirst: vi.fn(async () => options.overlap ?? null),
      findUnique: vi.fn(async () => options.reservation ?? null),
      updateMany: vi.fn(async () => ({ count: options.updatedCount ?? 1 })),
    },
    reservationStayFee: { updateMany: vi.fn(async () => ({ count: 0 })) },
  };
}

function genuineRedirectError() {
  try {
    permanentRedirect("/app/fo/reservasi");
  } catch (error) {
    return error;
  }

  throw new Error("Next.js permanentRedirect did not throw");
}

function runTransactionWith(tx: ReturnType<typeof transactionClient>) {
  mocks.transaction.mockImplementationOnce(
    async (callback: (client: typeof tx) => unknown) => callback(tx),
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.auth.mockResolvedValue({ user: { id: "1", role: "FO" } });
  mocks.articleFindMany.mockResolvedValue([]);
  mocks.cookies.mockResolvedValue({ set: mocks.cookieSet });
  mocks.logActivity.mockResolvedValue(undefined);
  mocks.redirect.mockImplementation(() => undefined);
  mocks.revalidatePath.mockImplementation(() => undefined);
  mocks.roomTypeFindMany.mockResolvedValue([{ id: 1, capacity: 2, _count: { rooms: 20 } }]);
  mocks.reservationFindMany.mockResolvedValue([]);
  mocks.roomBlockFindMany.mockResolvedValue([]);
  mocks.folioCount.mockResolvedValue(0);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("advance deposit validation", () => {
  it.each([-1, 0, 0.5])("rejects deposit %i with the exact schema and action message", async (advanceDepositAmount) => {
    const input = { ...validCreateInput, advanceDepositAmount };
    const parsed = UnifiedReservationSchema.safeParse(input);
    expect(parsed.success).toBe(false);
    if (!parsed.success) expect(parsed.error.issues[0]).toMatchObject({
      path: ["advanceDepositAmount"], message: "Advance deposit must be at least 1",
    });
    expect(await createReservation(input)).toMatchObject({
      ok: false, field: "advanceDepositAmount", error: "Advance deposit must be at least 1",
    });
    expect(mocks.transaction).not.toHaveBeenCalled();
  });
  it("defaults to no collection", () => {
    expect(UnifiedReservationSchema.parse(validCreateInput).collectDepositNow).toBe(false);
  });
  it.each([
    { collectDepositNow: true },
    { collectDepositNow: true, depositMethod: "QRIS" },
    { collectDepositNow: true, depositMethod: "TRANSFER", depositReference: "  " },
  ])("rejects invalid deposit input %j", async (deposit) => {
    expect(UnifiedReservationSchema.safeParse({ ...validCreateInput, ...deposit }).success).toBe(false);
    expect(await createReservation({ ...validCreateInput, ...deposit })).toMatchObject({ ok: false });
    expect(mocks.transaction).not.toHaveBeenCalled();
  });
  it.each(["CASH", "CARD", "TRANSFER"])("accepts %s with a reference", (depositMethod) => {
    expect(UnifiedReservationSchema.parse({ ...validCreateInput, collectDepositNow: true, depositMethod, depositReference: "  REF  " })).toMatchObject({ depositReference: "REF" });
  });
});

describe("canonical custom deposit collection", () => {
  function depositTransaction(deposit: number | undefined, options: { count?: number; collected?: boolean; status?: string } = {}) {
    const payment = { amount: new Prisma.Decimal(250_000), method: "CASH", reference: null };
    const tx = {
      reservation: {
        findUnique: vi.fn().mockResolvedValue({
          status: options.status ?? "CONFIRMED", depositStatus: options.collected ? "COLLECTED" : "PENDING",
          deposit: deposit === undefined ? undefined : new Prisma.Decimal(deposit),
          arrivalDate: new Date("2026-10-01"), groupBookingId: null,
          reservationNights: [500_000, 600_000].map((rate) => ({ rateAmount: new Prisma.Decimal(rate) })),
          folio: options.collected ? { id: 20, payments: [payment] } : null,
        }),
        updateMany: vi.fn().mockResolvedValue({ count: options.count ?? 1 }),
      },
      folio: { create: vi.fn().mockResolvedValue({ id: 20 }) },
      payment: { create: vi.fn().mockImplementation(async ({ data }) => ({ amount: data.amount, method: data.method, reference: data.reference })) },
    };
    mocks.transaction.mockImplementationOnce(async (callback) => callback(tx));
    return tx;
  }

  it.each([
    { stored: undefined, amount: undefined, expected: 500_000 },
    { stored: 250_000, amount: undefined, expected: 250_000 },
    { stored: 500_000, amount: 1_100_000, expected: 1_100_000 },
  ])("collects the explicit, persisted, or first-night amount: %j", async ({ stored, amount, expected }) => {
    const actions = await vi.importActual<typeof import("@/lib/check-in/actions")>("@/lib/check-in/actions");
    const tx = depositTransaction(stored);
    const result = await actions.collectAdvanceReservationDeposit({ reservationId: 77, depositMethod: "CASH", amount });
    expect(result).toMatchObject({ ok: true, payment: { amount: String(expected) } });
    expect(tx.payment.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ amount: new Prisma.Decimal(expected), purpose: "DEPOSIT" }) }));
    expect(tx.reservation.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 77, status: "CONFIRMED", depositStatus: "PENDING" }, data: { deposit: new Prisma.Decimal(expected), depositStatus: "COLLECTED" } }));
    expect(mocks.transaction).toHaveBeenCalledWith(expect.any(Function), expect.objectContaining({ isolationLevel: "Serializable" }));
  });

  it.each([0, 1_100_001])("rejects stored zero or over-package deposit %i without writes", async (stored) => {
    const actions = await vi.importActual<typeof import("@/lib/check-in/actions")>("@/lib/check-in/actions");
    const tx = depositTransaction(stored);
    expect(await actions.collectAdvanceReservationDeposit({ reservationId: 77, depositMethod: "CASH" })).toMatchObject({ ok: false });
    expect(tx.folio.create).not.toHaveBeenCalled();
    expect(tx.payment.create).not.toHaveBeenCalled();
    expect(tx.reservation.updateMany).not.toHaveBeenCalled();
  });

  it("rejects explicit amount above the transaction-local package total", async () => {
    const actions = await vi.importActual<typeof import("@/lib/check-in/actions")>("@/lib/check-in/actions");
    const tx = depositTransaction(500_000);
    expect(await actions.collectAdvanceReservationDeposit({ reservationId: 77, depositMethod: "CASH", amount: 1_100_001 })).toMatchObject({ ok: false, code: "INVALID_INPUT", error: expect.stringContaining("package total") });
    expect(tx.payment.create).not.toHaveBeenCalled();
  });

  it("returns the collected payment idempotently without replacing its amount", async () => {
    const actions = await vi.importActual<typeof import("@/lib/check-in/actions")>("@/lib/check-in/actions");
    const tx = depositTransaction(250_000, { collected: true });
    expect(await actions.collectAdvanceReservationDeposit({ reservationId: 77, depositMethod: "CASH", amount: 500_000 })).toMatchObject({ ok: true, alreadyCollected: true, payment: { amount: "250000" } });
    expect(tx.payment.create).not.toHaveBeenCalled();
  });

  it("preserves the conditional transition guard", async () => {
    const actions = await vi.importActual<typeof import("@/lib/check-in/actions")>("@/lib/check-in/actions");
    depositTransaction(250_000, { count: 0 });
    expect(await actions.collectAdvanceReservationDeposit({ reservationId: 77, depositMethod: "CASH" })).toMatchObject({ ok: false, code: "DEPOSIT_CONFLICT" });
  });
});

describe("per-room custom rates", () => {
  function standardSchedule(rates = [500_000, 600_000]) {
    return rates.map((rate, index) => ({
      date: new Date(`2026-10-0${index + 1}T00:00:00Z`),
      rate: new Prisma.Decimal(rate),
      baseRate: new Prisma.Decimal(400_000),
      sourceRule: { id: `rule-${index}`, name: "Tarif", selectorKind: "DATE_RANGE" },
    }));
  }

  function creationTransaction() {
    const base = transactionClient();
    const tx = {
      ...base,
      article: { findMany: vi.fn().mockResolvedValue([]) },
      roomType: { findUnique: vi.fn().mockResolvedValue({ id: 1, name: "Standar", capacity: 2, baseRate: 400_000, _count: { rooms: 20 } }) },
      guest: { create: vi.fn().mockResolvedValue({ id: 88 }) },
      reservation: {
        ...base.reservation,
        findMany: vi.fn().mockResolvedValue([]),
        count: vi.fn().mockResolvedValue(0),
        create: vi.fn().mockResolvedValueOnce({ id: 77 }).mockResolvedValueOnce({ id: 78 }).mockResolvedValueOnce({ id: 79 }),
      },
      reservationNight: { createMany: vi.fn().mockResolvedValue({ count: 2 }) },
    };
    runTransactionWith(tx);
    return tx;
  }

  it.each([1, 250_000, 1_100_000])("persists and collects positive custom deposit %i per room", async (advanceDepositAmount) => {
    mocks.resolveNightlySchedule.mockResolvedValue(standardSchedule());
    const tx = creationTransaction();
    mocks.collectAdvanceDeposit.mockResolvedValue({ ok: true });
    const room = { ...validCreateInput.rooms[0], roomId: null };
    const result = await createReservation({ ...validCreateInput, idType: "", advanceDepositAmount, rooms: [room, room], collectDepositNow: true, depositMethod: "CASH" });
    expect(result).toMatchObject({ ok: true, data: { depositCollection: { collected: advanceDepositAmount ? 2 : 0, total: advanceDepositAmount ? 2 : 0, failures: [] } } });
    expect(tx.guest.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ idType: null, phone: validCreateInput.phone }) }));
    for (const [args] of tx.reservation.create.mock.calls) {
      expect(args.data.deposit).toEqual(new Prisma.Decimal(advanceDepositAmount));
      expect(args.data).not.toHaveProperty("depositStatus");
    }
    expect(mocks.collectAdvanceDeposit).toHaveBeenCalledTimes(advanceDepositAmount ? 2 : 0);
    for (const [args] of mocks.collectAdvanceDeposit.mock.calls) expect(args.amount).toBe(advanceDepositAmount);
  });

  it("rejects a custom deposit above any room package before all writes, not against the group aggregate", async () => {
    mocks.resolveNightlySchedule.mockResolvedValue(standardSchedule());
    const tx = creationTransaction();
    const room = { ...validCreateInput.rooms[0], roomId: null };
    const result = await createReservation({ ...validCreateInput, arrangementType: "BB", advanceDepositAmount: 1_000_000, rooms: [room, { ...room, customRate: "400000" }] });
    expect(result).toMatchObject({ ok: false, error: expect.stringContaining("package total for each room") });
    expect(tx.guest.create).not.toHaveBeenCalled();
    expect(tx.reservation.create).not.toHaveBeenCalled();
    expect(mocks.collectAdvanceDeposit).not.toHaveBeenCalled();
  });

  it.each([
    { arrangementType: "BB", customMealUnitPrice: 45_000, expected: 45_000 },
    { arrangementType: "BB", customMealUnitPrice: 12.5, expected: 12.5 },
    { arrangementType: "HB", customMealUnitPrice: 0, expected: 0 },
    { arrangementType: "FB", customMealUnitPrice: 100_000_000, expected: 100_000_000 },
    { arrangementType: "BB", customMealUnitPrice: undefined, expected: 75_000 },
    { arrangementType: "HB", customMealUnitPrice: undefined, expected: 150_000 },
    { arrangementType: "FB", customMealUnitPrice: undefined, expected: 200_000 },
    { arrangementType: "RO", customMealUnitPrice: 45_000, expected: 0 },
  ])("quotes and persists meal override $customMealUnitPrice for $arrangementType without inflating the package", async ({ arrangementType, customMealUnitPrice, expected }) => {
    mocks.resolveNightlySchedule.mockResolvedValue(standardSchedule());
    const catalog = [
      { code: "MEAL-BB", defaultPrice: new Prisma.Decimal(75_000) },
      { code: "MEAL-HB", defaultPrice: new Prisma.Decimal(150_000) },
      { code: "MEAL-FB", defaultPrice: new Prisma.Decimal(200_000) },
    ];
    mocks.articleFindMany.mockResolvedValue(catalog);
    const input = { ...validCreateInput, arrangementType, customMealUnitPrice, departureDate: "2026-10-03", advanceDepositAmount: 1_100_000, rooms: [{ ...validCreateInput.rooms[0], roomId: null, adults: 1, children: 1 }] };
    expect(UnifiedReservationSchema.parse(input).customMealUnitPrice).toBe(customMealUnitPrice);
    expect(await getReservationQuote(input)).toMatchObject({
      ok: true, reservationTotal: "1100000", roomTotal: "1100000", deposits: ["500000"],
      inclusionTotal: String(expected * 4),
      inclusionRooms: [{ pax: 2, nights: 2, unitPrice: String(expected), total: String(expected * 4) }],
    });
    const tx = creationTransaction();
    tx.article.findMany.mockResolvedValue(catalog);
    expect(await createReservation(input)).toMatchObject({ ok: true });
    const nights = tx.reservationNight.createMany.mock.calls[0][0].data;
    expect(nights).toHaveLength(2);
    for (const night of nights) {
      expect(Number(night.mealUnitPrice ?? 0)).toBe(expected);
      expect(Number(night.mealAmount ?? 0)).toBe(expected * 2);
    }
    expect(tx.reservation.create.mock.calls[0][0].data.deposit).toEqual(new Prisma.Decimal(1_100_000));
    expect(tx.article.findMany).toHaveBeenCalled();
  });

  it("resolves omitted meal and deposit defaults again inside creation rather than reusing a quote", async () => {
    mocks.resolveNightlySchedule.mockResolvedValue(standardSchedule());
    mocks.articleFindMany.mockResolvedValue([{ code: "MEAL-BB", defaultPrice: new Prisma.Decimal(75_000) }]);
    const input = { ...validCreateInput, arrangementType: "BB", rooms: [{ ...validCreateInput.rooms[0], roomId: null }], collectDepositNow: true, depositMethod: "CASH" };
    expect(await getReservationQuote(input)).toMatchObject({ ok: true, deposits: ["500000"], inclusionRooms: [expect.objectContaining({ unitPrice: "75000" })] });
    mocks.resolveNightlySchedule.mockResolvedValue(standardSchedule([550_000, 600_000]));
    const tx = creationTransaction();
    tx.article.findMany.mockResolvedValue([{ code: "MEAL-BB", defaultPrice: new Prisma.Decimal(80_000) }]);
    mocks.collectAdvanceDeposit.mockResolvedValue({ ok: true });
    expect(await createReservation(input)).toMatchObject({ ok: true });
    expect(tx.reservation.create.mock.calls[0][0].data.deposit).toEqual(new Prisma.Decimal(550_000));
    expect(tx.reservationNight.createMany.mock.calls[0][0].data[0].mealUnitPrice).toEqual(new Prisma.Decimal(80_000));
    expect(mocks.collectAdvanceDeposit).toHaveBeenCalledWith(expect.objectContaining({ amount: 550_000 }));
    expect(mocks.resolveNightlySchedule).toHaveBeenLastCalledWith(expect.anything(), tx);
  });

  it.each([-1, 100_000_001, NaN, Infinity, "45000", null, true])("rejects invalid meal override %j before quote or creation", async (customMealUnitPrice) => {
    const input = { ...validCreateInput, customMealUnitPrice };
    expect(await getReservationQuote(input)).toMatchObject({ ok: false, code: "INVALID_RESERVATION_DATA" });
    expect(await createReservation(input)).toMatchObject({ ok: false, code: "INVALID_RESERVATION_DATA" });
    expect(mocks.transaction).not.toHaveBeenCalled();
    expect(mocks.resolveNightlySchedule).not.toHaveBeenCalled();
  });

  it.each([0, -1])("rejects a non-positive transaction-resolved default deposit %i before writes", async (rate) => {
    mocks.resolveNightlySchedule.mockResolvedValue(standardSchedule([rate, 600_000]));
    const tx = creationTransaction();
    expect(await createReservation({ ...validCreateInput, rooms: [{ ...validCreateInput.rooms[0], roomId: null }] })).toMatchObject({ ok: false, code: "INVALID_RESERVATION_DATA", field: "advanceDepositAmount" });
    expect(tx.guest.create).not.toHaveBeenCalled();
    expect(tx.reservation.create).not.toHaveBeenCalled();
    expect(tx.reservationNight.createMany).not.toHaveBeenCalled();
    expect(mocks.collectAdvanceDeposit).not.toHaveBeenCalled();
  });

  it("rejects a zero default deposit on a later room before writing any sibling", async () => {
    mocks.resolveNightlySchedule.mockResolvedValue(standardSchedule());
    const tx = creationTransaction();
    const room = { ...validCreateInput.rooms[0], roomId: null };
    expect(await createReservation({
      ...validCreateInput,
      rooms: [room, { ...room, customRate: "0" }],
      collectDepositNow: true,
      depositMethod: "CASH",
    })).toMatchObject({ ok: false, code: "INVALID_RESERVATION_DATA", field: "advanceDepositAmount" });
    expect(tx.guest.create).not.toHaveBeenCalled();
    expect(tx.reservation.create).not.toHaveBeenCalled();
    expect(tx.reservationNight.createMany).not.toHaveBeenCalled();
    expect(mocks.collectAdvanceDeposit).not.toHaveBeenCalled();
  });

  it("does not let a custom meal allocation raise the deposit ceiling", async () => {
    mocks.resolveNightlySchedule.mockResolvedValue(standardSchedule());
    const tx = creationTransaction();
    expect(await createReservation({ ...validCreateInput, arrangementType: "BB", customMealUnitPrice: 500_000, advanceDepositAmount: 1_100_001, rooms: [{ ...validCreateInput.rooms[0], roomId: null }] })).toMatchObject({ ok: false, code: "INVALID_RESERVATION_DATA", field: "advanceDepositAmount", error: expect.stringContaining("package total") });
    expect(tx.guest.create).not.toHaveBeenCalled();
    expect(tx.reservation.create).not.toHaveBeenCalled();
  });

  it("quotes all room types using minimum daily capacity before current rows", async () => {
    mocks.resolveNightlySchedule.mockResolvedValue(standardSchedule());
    mocks.roomTypeFindMany.mockResolvedValue([{ id: 1, _count: { rooms: 5 } }, { id: 2, _count: { rooms: 2 } }, { id: 3, _count: { rooms: 0 } }]);
    mocks.reservationFindMany.mockImplementation(async ({ where }) => where.roomTypeId === 1 ? [
      { arrivalDate: new Date("2026-10-01"), departureDate: new Date("2026-10-02") },
      { arrivalDate: new Date("2026-10-02"), departureDate: new Date("2026-10-03") },
    ] : []);
    mocks.roomBlockFindMany.mockImplementation(async ({ where }) => where.room.roomTypeId === 1 ? [
      { id: 1, roomId: 10, startDate: new Date("2026-10-02"), endDate: new Date("2026-10-03"), status: "ACTIVE", reason: "MAINTENANCE" },
      { id: 2, roomId: 10, startDate: new Date("2026-10-02"), endDate: new Date("2026-10-03"), status: "ACTIVE", reason: "MAINTENANCE" },
    ] : []);
    const result = await getReservationQuote({ ...validCreateInput, departureDate: "2026-10-03", rooms: [validCreateInput.rooms[0], validCreateInput.rooms[0]] });
    expect(result).toMatchObject({ ok: true, availableRoomsByRoomTypeId: { 1: 3, 2: 2, 3: 0 } });
    expect(mocks.reservationFindMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ arrivalDate: { lt: new Date("2026-10-03") }, departureDate: { gt: new Date("2026-10-01") }, status: { in: ["CONFIRMED", "CHECKED_IN"] } }) }));
  });

  it.each([false, true])("collects an advance deposit only when opted in (%s)", async (collectDepositNow) => {
    mocks.resolveNightlySchedule.mockResolvedValue(standardSchedule());
    creationTransaction();
    mocks.collectAdvanceDeposit.mockResolvedValue({ ok: true });
    const result = await createReservation({ ...validCreateInput, rooms: [{ ...validCreateInput.rooms[0], roomId: null }], collectDepositNow, depositMethod: "CASH" });
    expect(result).toMatchObject({ ok: true });
    expect(mocks.collectAdvanceDeposit).toHaveBeenCalledTimes(collectDepositNow ? 1 : 0);
    if (collectDepositNow) {
      expect(result).toMatchObject({ data: { depositCollection: { collected: 1, total: 1, failures: [] } } });
      expect(mocks.collectAdvanceDeposit).toHaveBeenCalledWith({ reservationId: 77, depositMethod: "CASH", depositReference: undefined, amount: 500_000 });
    }
  });

  it("preserves saved multi-room reservations when a deposit fails", async () => {
    mocks.resolveNightlySchedule.mockResolvedValue(standardSchedule());
    creationTransaction();
    mocks.collectAdvanceDeposit.mockResolvedValueOnce({ ok: true }).mockResolvedValueOnce({ ok: false, error: "Deposit unavailable" });
    const room = { ...validCreateInput.rooms[0], roomId: null };
    const result = await createReservation({ ...validCreateInput, rooms: [room, room], collectDepositNow: true, depositMethod: "TRANSFER", depositReference: "BANK-123" });
    expect(result).toMatchObject({ ok: true, data: { reservationIds: [77, 78], depositCollection: { collected: 1, total: 2, failures: [{ reservationId: 78, message: "Deposit unavailable" }] } } });
    expect(mocks.transaction).toHaveBeenCalledTimes(1);
  });

  it("reports uncertain collection without failing an already saved reservation", async () => {
    mocks.resolveNightlySchedule.mockResolvedValue(standardSchedule());
    creationTransaction();
    mocks.collectAdvanceDeposit.mockRejectedValueOnce(new Error("Connection lost"));
    const result = await createReservation({ ...validCreateInput, rooms: [{ ...validCreateInput.rooms[0], roomId: null }], collectDepositNow: true, depositMethod: "CARD" });
    expect(result).toMatchObject({ ok: true, data: { depositCollection: { collected: 0, failures: [{ reservationId: 77, message: expect.stringContaining("Review payments") }] } } });
  });

  it.each([undefined, "", "   ", "0", "450000", "500000", "100000000"])("quotes and persists custom rate %j consistently across variable nights", async (customRate) => {
    const schedule = standardSchedule();
    mocks.resolveNightlySchedule.mockResolvedValue(schedule);
    const input = {
      ...validCreateInput,
      departureDate: "2026-10-03",
      rooms: [{ ...validCreateInput.rooms[0], roomId: null, customRate, customRateReason: "  Negosiasi  " }],
    };
    const effective = customRate?.trim() ? [Number(customRate), Number(customRate)] : [500_000, 600_000];
    const quote = await getReservationQuote(input);
    expect(quote).toMatchObject({ ok: true, roomTotal: String(effective[0] + effective[1]), deposits: [String(effective[0])], standardFirstNightRates: [500_000] });
    const tx = creationTransaction();
    if (effective[0] === 0) {
      expect(await createReservation(input)).toMatchObject({ ok: false, code: "INVALID_RESERVATION_DATA", field: "advanceDepositAmount" });
      expect(tx.guest.create).not.toHaveBeenCalled();
      return;
    }
    expect(await createReservation(input)).toMatchObject({ ok: true });
    expect(mocks.resolveNightlySchedule).toHaveBeenLastCalledWith({ roomTypeId: 1, arrivalDate: "2026-10-01", departureDate: "2026-10-03" }, tx);
    expect(tx.reservation.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ rateAmount: new Prisma.Decimal(effective[0]), deposit: new Prisma.Decimal(effective[0]) }) }));
    const nights = tx.reservationNight.createMany.mock.calls[0][0].data;
    expect(nights.map((night: Prisma.ReservationNightCreateManyInput) => Number(night.rateAmount))).toEqual(effective);
    expect(nights.map((night: Prisma.ReservationNightCreateManyInput) => night.revenueClass)).toEqual(["PAID", "PAID"]);
    expect(nights.map((night: Prisma.ReservationNightCreateManyInput) => night.sourcePricingRuleId)).toEqual(effective.map((rate, index) => rate === Number(schedule[index].rate) ? `rule-${index}` : null));
    const audit = mocks.logActivity.mock.calls[0][0];
    expect(audit).toMatchObject({ action: "RESERVATION_CREATED", reservationId: 77 });
    if (customRate?.trim()) {
      expect(audit.metadata).toEqual({
        rateOverride: true,
        standardRate: 500_000, customRate: Number(customRate), variance: Number(customRate) - 500_000, reason: "Negosiasi",
        nights: [500_000, 600_000].map((standardRate, index) => ({ date: `2026-10-0${index + 1}`, standardRate, customRate: Number(customRate), variance: Number(customRate) - standardRate })),
      });
    } else {
      expect(audit).not.toHaveProperty("metadata");
    }
    expect(schedule.map((night) => night.rate.toNumber())).toEqual([500_000, 600_000]);
  });

  it("keeps mixed rooms independent and omits empty reasons from audit metadata", async () => {
    mocks.resolveNightlySchedule.mockResolvedValue(standardSchedule());
    const input = { ...validCreateInput, departureDate: "2026-10-03", rooms: ["100000", undefined, "700000"].map((customRate) => ({ ...validCreateInput.rooms[0], roomId: null, customRate, customRateReason: "   " })) };
    expect(await getReservationQuote(input)).toMatchObject({ ok: true, roomTotal: "2700000", deposits: ["100000", "500000", "700000"], standardFirstNightRates: [500_000, 500_000, 500_000] });
    const tx = creationTransaction();
    expect(await createReservation(input)).toMatchObject({ ok: true });
    expect(tx.reservationNight.createMany.mock.calls.map(([args]) => args.data.map((night: Prisma.ReservationNightCreateManyInput) => Number(night.rateAmount)))).toEqual([[100_000, 100_000], [500_000, 600_000], [700_000, 700_000]]);
    expect(mocks.logActivity.mock.calls.map(([args]) => args.metadata?.customRate)).toEqual([100_000, undefined, 700_000]);
    for (const [audit] of mocks.logActivity.mock.calls) expect(audit.metadata ?? {}).not.toHaveProperty("reason");
    expect(mocks.resolveNightlySchedule).toHaveBeenCalledTimes(2);
  });

  it("does not log an override when every standard night matches", async () => {
    mocks.resolveNightlySchedule.mockResolvedValue(standardSchedule([500_000, 500_000]));
    creationTransaction();
    expect(await createReservation({ ...validCreateInput, departureDate: "2026-10-03", rooms: [{ ...validCreateInput.rooms[0], roomId: null, customRate: "500000" }] })).toMatchObject({ ok: true });
    expect(mocks.logActivity.mock.calls[0][0]).not.toHaveProperty("metadata");
  });

  it.each(["-1", "1.5", "100000001", "invalid", null, true])("rejects invalid custom rate %j before quote or persistence", async (customRate) => {
    const input = { ...validCreateInput, rooms: [{ ...validCreateInput.rooms[0], customRate }] };
    expect(await getReservationQuote(input)).toMatchObject({ ok: false, code: "INVALID_RESERVATION_DATA" });
    expect(await createReservation(input)).toMatchObject({ ok: false, code: "INVALID_RESERVATION_DATA", field: "rooms" });
    expect(mocks.resolveNightlySchedule).not.toHaveBeenCalled();
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it("preserves arrangement allocation without adding it to a zero package rate", async () => {
    mocks.resolveNightlySchedule.mockResolvedValue(standardSchedule());
    mocks.articleFindMany.mockResolvedValue([{ code: "MEAL-BB", defaultPrice: new Prisma.Decimal(75_000) }]);
    const input = { ...validCreateInput, arrangementType: "BB", departureDate: "2026-10-03", rooms: [{ ...validCreateInput.rooms[0], roomId: null, adults: 2, customRate: "0" }] };
    expect(await getReservationQuote(input)).toMatchObject({ ok: true, roomTotal: "0", inclusionTotal: "300000", reservationTotal: "0", deposits: ["0"] });
    const tx = creationTransaction();
    tx.article.findMany.mockResolvedValue([{ code: "MEAL-BB", defaultPrice: new Prisma.Decimal(75_000) }]);
    expect(await createReservation(input)).toMatchObject({ ok: false, code: "INVALID_RESERVATION_DATA", field: "advanceDepositAmount" });
    expect(tx.guest.create).not.toHaveBeenCalled();
    expect(tx.reservationNight.createMany).not.toHaveBeenCalled();
  });

  it.each([
    { arrangementType: "RO", allocation: "0", unitPrice: "0" },
    { arrangementType: "BB", allocation: "300000", unitPrice: "75000" },
    { arrangementType: "HB", allocation: "600000", unitPrice: "150000" },
    { arrangementType: "FB", allocation: "1000000", unitPrice: "250000" },
  ])("quotes $arrangementType as an allocation within the nightly package total", async ({ arrangementType, allocation, unitPrice }) => {
    mocks.resolveNightlySchedule.mockResolvedValue(standardSchedule());
    mocks.articleFindMany.mockResolvedValue([
      { code: "MEAL-BB", defaultPrice: new Prisma.Decimal(75_000) },
      { code: "MEAL-HB", defaultPrice: new Prisma.Decimal(150_000) },
      { code: "MEAL-FB", defaultPrice: new Prisma.Decimal(250_000) },
    ]);

    const quote = await getReservationQuote({
      ...validCreateInput,
      arrangementType,
      departureDate: "2026-10-03",
      rooms: [{ ...validCreateInput.rooms[0], adults: 1, children: 1 }],
    });

    expect(quote).toMatchObject({
      ok: true,
      roomTotal: "1100000",
      inclusionTotal: allocation,
      reservationTotal: "1100000",
      deposits: ["500000"],
      standardFirstNightRates: [500_000],
      inclusionRooms: [{ pax: 2, nights: 2, unitPrice, total: allocation }],
    });
  });

  it("keeps multi-room custom package totals separate from arrangement allocations", async () => {
    mocks.resolveNightlySchedule.mockResolvedValue(standardSchedule());
    mocks.articleFindMany.mockResolvedValue([
      { code: "MEAL-BB", defaultPrice: new Prisma.Decimal(75_000) },
    ]);

    const quote = await getReservationQuote({
      ...validCreateInput,
      arrangementType: "BB",
      departureDate: "2026-10-03",
      rooms: [
        { ...validCreateInput.rooms[0], adults: 1, children: 1, customRate: "450000" },
        { ...validCreateInput.rooms[0], adults: 1, children: 0 },
      ],
    });

    expect(quote).toMatchObject({
      ok: true,
      roomTotal: "2000000",
      inclusionTotal: "450000",
      reservationTotal: "2000000",
      deposits: ["450000", "500000"],
      standardFirstNightRates: [500_000, 500_000],
      inclusionRooms: [
        { pax: 2, nights: 2, unitPrice: "75000", total: "300000" },
        { pax: 1, nights: 2, unitPrice: "75000", total: "150000" },
      ],
    });
  });

  it("rejects oversized reasons with Indonesian action validation", async () => {
    expect(await createReservation({ ...validCreateInput, rooms: [{ ...validCreateInput.rooms[0], customRateReason: "a".repeat(256) }] })).toMatchObject({ ok: false, field: "rooms", error: "Custom rate reason must not exceed 255 characters" });
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it("fails creation rather than bypassing missing standard pricing for zero", async () => {
    mocks.resolveNightlySchedule.mockRejectedValueOnce(new PricingResolutionError("Missing pricing"));
    const tx = creationTransaction();
    expect(await createReservation({ ...validCreateInput, rooms: [{ ...validCreateInput.rooms[0], roomId: null, customRate: "0" }] })).toMatchObject({ ok: false, code: "PRICING_QUOTE_FAILED" });
    expect(tx.reservation.create).not.toHaveBeenCalled();
    expect(mocks.logActivity).not.toHaveBeenCalled();
  });

  it("does not bypass standard pricing resolution for a zero override", async () => {
    mocks.resolveNightlySchedule.mockRejectedValueOnce(new PricingResolutionError("Missing pricing"));
    expect(await getReservationQuote({ ...validCreateInput, rooms: [{ ...validCreateInput.rooms[0], customRate: "0" }] })).toMatchObject({ ok: false, code: "PRICING_QUOTE_FAILED" });
  });
});

describe("reservation stay fee creation", () => {
  it.each([
    { roomCount: 1, fees: "omitted" },
    { roomCount: 1, fees: "empty" },
    { roomCount: 2, fees: "omitted" },
    { roomCount: 2, fees: "empty" },
    { roomCount: 1, fees: "selected" },
    { roomCount: 2, fees: "selected" },
  ])("creates $roomCount rooms with $fees fees", async ({ roomCount, fees }) => {
    const base = transactionClient();
    const kind = "EARLY_CHECK_IN" as const;
    const definition = STAY_FEE_DEFINITIONS[kind];
    const tx = {
      ...base,
      article: {
        ...base.article,
        findUnique: vi.fn().mockResolvedValue({
          id: 9, code: definition.articleCode, type: "MISC",
          defaultPrice: new Prisma.Decimal(definition.unitPrice),
        }),
      },
      roomType: { findUnique: vi.fn().mockResolvedValue({ id: 1, name: "Standar", capacity: 2, baseRate: 500_000, _count: { rooms: 5 } }) },
      guest: { create: vi.fn().mockResolvedValue({ id: 88 }) },
      reservation: {
        ...base.reservation,
        findMany: vi.fn().mockResolvedValue([]),
        count: vi.fn().mockResolvedValue(0),
        create: vi.fn().mockResolvedValueOnce({ id: 77 }).mockResolvedValueOnce({ id: 78 }),
      },
      reservationNight: { createMany: vi.fn().mockResolvedValue({ count: 1 }) },
      reservationStayFee: { ...base.reservationStayFee, create: vi.fn() },
    };
    mocks.resolveNightlySchedule.mockResolvedValueOnce([
      { date: new Date("2026-10-01T00:00:00Z"), rate: new Prisma.Decimal(500_000), sourceRule: null },
    ]);
    runTransactionWith(tx);
    const redirectError = genuineRedirectError();
    mocks.redirect.mockImplementationOnce(() => { throw redirectError; });
    const input = {
      ...validCreateInput,
      rooms: Array.from({ length: roomCount }, () => ({ ...validCreateInput.rooms[0], roomId: null })),
      ...(fees === "selected" ? { stayFeeKinds: [kind] } : {}),
    };
    if (fees === "omitted") Reflect.deleteProperty(input, "stayFeeKinds");

    const result = await createReservation(input);
    expect(result).toEqual({
      ok: true,
      data: {
        reservationIds: Array.from({ length: roomCount }, (_, index) => 77 + index),
        reservationNumbers: tx.reservation.create.mock.calls.map(([args]) => args.data.reservationNo),
        guestName: input.fullName,
        groupBookingId: roomCount > 1 ? expect.any(String) : null,
        redirectUrl: "/app/fo/reservasi/list?from=2026-10-01&to=2026-10-01",
      },
    });
    expect(mocks.redirect).not.toHaveBeenCalled();

    expect(tx.reservation.create).toHaveBeenCalledTimes(roomCount);
    expect(tx.reservationNight.createMany).toHaveBeenCalledTimes(roomCount);
    expect(mocks.transaction).toHaveBeenCalledWith(expect.any(Function), expect.objectContaining({ isolationLevel: "Serializable" }));
    if (fees === "selected") {
      expect(tx.reservationStayFee.create).toHaveBeenCalledTimes(roomCount);
      for (let index = 0; index < roomCount; index += 1) {
        expect(tx.reservationStayFee.create).toHaveBeenNthCalledWith(index + 1, {
          data: { reservationId: 77 + index, kind, unitPrice: new Prisma.Decimal(definition.unitPrice), status: "PENDING", selectedById: 1 },
        });
      }
    } else {
      expect(tx.article.findUnique).not.toHaveBeenCalled();
      expect(tx.reservationStayFee.create).not.toHaveBeenCalled();
    }
  });
});

describe("numeric codes and room occupants", () => {
  afterEach(() => vi.useRealTimers());

  it.each([
    ...[undefined, "", "   ", " Tamu Uji ", " Sari Putri "].map((occupantName) => ({ occupantName, existingCount: 9 })),
    { occupantName: undefined, existingCount: 99_997 },
    { occupantName: undefined, existingCount: 99_999 },
  ])("assigns occupant $occupantName with $existingCount existing codes", async ({ occupantName, existingCount }) => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-08T18:00:00Z"));
    const base = transactionClient();
    const tx = {
      ...base,
      roomType: { findUnique: vi.fn().mockResolvedValue({ id: 1, name: "Standar", capacity: 2, baseRate: 500_000, _count: { rooms: 5 } }) },
      guest: { create: vi.fn().mockResolvedValueOnce({ id: 88 }).mockResolvedValueOnce({ id: 89 }) },
      reservation: {
        ...base.reservation,
        findMany: vi.fn().mockResolvedValue([]),
        count: vi.fn().mockResolvedValue(existingCount),
        create: vi.fn().mockResolvedValueOnce({ id: 77 }).mockResolvedValueOnce({ id: 78 }),
      },
      reservationNight: { createMany: vi.fn().mockResolvedValue({ count: 1 }) },
    };
    mocks.resolveNightlySchedule.mockResolvedValueOnce([
      { date: new Date("2026-10-01T00:00:00Z"), rate: new Prisma.Decimal(500_000), sourceRule: null },
    ]);
    runTransactionWith(tx);
    const result = await createReservation({
      ...validCreateInput,
      phone: "08123456789",
      email: "booker@example.com",
      rooms: [
        { ...validCreateInput.rooms[0], roomId: null },
        { ...validCreateInput.rooms[0], roomId: null, occupantName },
      ],
    });
    if (existingCount === 99_999) {
      expect(result).toMatchObject({ ok: false });
      expect(tx.reservation.create).not.toHaveBeenCalled();
      expect(tx.reservationNight.createMany).not.toHaveBeenCalled();
      return;
    }
    expect(result).toMatchObject({ ok: true, data: { reservationNumbers: existingCount === 9
      ? ["2026100900010", "2026100900011"]
      : ["2026100999998", "2026100999999"] } });
    expect(tx.reservation.count).toHaveBeenCalledWith({ where: { reservationNo: { startsWith: "20261009" } } });
    expect(tx.$executeRaw).toHaveBeenCalledWith(expect.any(Array), "reservation-no-20261009");
    expect(tx.$executeRaw.mock.invocationCallOrder[0]).toBeLessThan(tx.reservation.count.mock.invocationCallOrder[0]);
    const customOccupant = occupantName?.trim() === "Sari Putri";
    expect(tx.guest.create).toHaveBeenCalledTimes(customOccupant ? 2 : 1);
    if (customOccupant) {
      expect(tx.guest.create).toHaveBeenLastCalledWith({
        data: { fullName: "Sari Putri", phone: "08123456789", email: "booker@example.com" },
        select: { id: true },
      });
    }
    const reservations = tx.reservation.create.mock.calls.map(([args]) => args.data);
    expect(reservations.map((room) => room.guestId)).toEqual([88, customOccupant ? 89 : 88]);
    expect(reservations[0].groupBookingId).toEqual(expect.any(String));
    expect(reservations[1].groupBookingId).toBe(reservations[0].groupBookingId);
    reservations.forEach((room) => expect(room.reservationNo).toMatch(/^\d{13}$/));
  });
});

describe("reservation guest linking", () => {
  it.each([{ fullName: "" }, { phone: "" }, { email: "invalid" }])(
    "still validates guest fields when linking: %j",
    async (fields) => {
      await expect(createReservation({ ...validCreateInput, guestId: 42, ...fields })).resolves.toMatchObject({
        ok: false,
        code: "INVALID_RESERVATION_DATA",
      });
      expect(mocks.transaction).not.toHaveBeenCalled();
    },
  );

  it.each([0, -2, 1.5, "invalid", ""])("rejects invalid guestId %s before the transaction", async (guestId) => {
    await expect(createReservation({ ...validCreateInput, guestId })).resolves.toMatchObject({
      ok: false,
      code: "INVALID_RESERVATION_DATA",
    });
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it.each([
    { guestId: "42", existing: { id: 42 }, expectedId: 42 },
    { guestId: 42, existing: null, expectedId: 88 },
    { guestId: undefined, existing: null, expectedId: 88 },
    { guestId: null, existing: null, expectedId: 88 },
  ])("updates/reuses or creates the guest for $guestId (existing: $existing)", async ({ guestId, existing, expectedId }) => {
    const base = transactionClient({
      room: { id: 10, number: "101", roomTypeId: 1, status: RoomStatus.VC },
    });
    const tx = {
      ...base,
      roomType: { findUnique: vi.fn().mockResolvedValue({ id: 1, name: "Standar", capacity: 2, baseRate: 500_000, _count: { rooms: 5 } }) },
      guest: {
        findUnique: vi.fn().mockResolvedValue(existing),
        update: vi.fn().mockResolvedValue({ id: 42 }),
        create: vi.fn().mockResolvedValue({ id: 88 }),
      },
      reservation: {
        ...base.reservation,
        findMany: vi.fn().mockResolvedValue([]),
        count: vi.fn().mockResolvedValue(0),
        create: vi.fn().mockResolvedValue({ id: 77 }),
      },
      reservationNight: { createMany: vi.fn().mockResolvedValue({ count: 1 }) },
    };
    mocks.resolveNightlySchedule.mockResolvedValueOnce([
      { date: new Date("2026-10-01T00:00:00Z"), rate: new Prisma.Decimal(500_000), sourceRule: null },
    ]);
    runTransactionWith(tx);
    const redirectError = genuineRedirectError();
    mocks.redirect.mockImplementationOnce(() => { throw redirectError; });
    const fields = {
      fullName: "Nama Diperbarui", idType: "PASSPORT", idNumber: "A123",
      phone: "08123456789", email: "tamu@example.com", address: "Bandung", nationality: "Indonesia",
    };

    await expect(createReservation({ ...validCreateInput, ...fields, guestId })).resolves.toEqual({
      ok: true,
      data: expect.objectContaining({ guestName: fields.fullName, redirectUrl: "/app/fo/reservasi/list?from=2026-10-01&to=2026-10-01" }),
    });

    if (guestId != null) {
      expect(tx.guest.findUnique).toHaveBeenCalledWith({ where: { id: 42 }, select: { id: true } });
    } else {
      expect(tx.guest.findUnique).not.toHaveBeenCalled();
    }
    if (existing) {
      expect(tx.guest.update).toHaveBeenCalledWith({ where: { id: 42 }, data: fields, select: { id: true } });
      expect(tx.guest.create).not.toHaveBeenCalled();
    } else {
      expect(tx.guest.create).toHaveBeenCalledWith({ data: fields, select: { id: true } });
      expect(tx.guest.update).not.toHaveBeenCalled();
    }
    expect(tx.reservation.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ guestId: expectedId, rateAmount: new Prisma.Decimal(500_000), deposit: new Prisma.Decimal(500_000) }),
    }));
    expect(tx.reservationNight.createMany).toHaveBeenCalledOnce();
    expect(mocks.transaction).toHaveBeenCalledWith(expect.any(Function), expect.objectContaining({ isolationLevel: "Serializable" }));
  });
});

describe("catalog-backed reservation snapshots", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-09-24T10:00:00Z"));
  });
  afterEach(() => vi.useRealTimers());

  function mealTransaction() {
    const base = transactionClient({
      room: { id: 10, number: "101", roomTypeId: 1, status: RoomStatus.VC },
    });
    return {
      ...base,
      article: { findMany: vi.fn().mockResolvedValue([{ code: "MEAL-BB", defaultPrice: new Prisma.Decimal(90000) }]) },
      roomType: { findUnique: vi.fn().mockResolvedValue({ id: 1, name: "Standar", capacity: 2, baseRate: new Prisma.Decimal(500000), _count: { rooms: 5 } }) },
      guest: { create: vi.fn().mockResolvedValue({ id: 1 }), update: vi.fn() },
      reservation: {
        ...base.reservation,
        findMany: vi.fn().mockResolvedValue([]), count: vi.fn().mockResolvedValue(0),
        create: vi.fn().mockResolvedValue({ id: 77 }), update: vi.fn(),
        findUnique: vi.fn().mockResolvedValue({ id: 77, guestId: 1, roomTypeId: 1,
          arrivalDate: new Date("2026-10-01"), departureDate: new Date("2026-10-02"),
          adults: 1, children: 0, arrangementType: "BB", status: "CONFIRMED", folio: null,
          reservationNights: [
            { id: "future", date: new Date("2026-10-01"), mealPlan: "BB", mealPax: 1,
              mealUnitPrice: new Prisma.Decimal(65000), mealAmount: new Prisma.Decimal(65000), folioLineItems: [] },
            { id: "past", date: new Date("2026-09-23"), mealPlan: "BB", mealPax: 1,
              mealUnitPrice: new Prisma.Decimal(50000), mealAmount: new Prisma.Decimal(50000), folioLineItems: [] },
            { id: "posted", date: new Date("2026-10-02"), mealPlan: "BB", mealPax: 1,
              mealUnitPrice: new Prisma.Decimal(50000), mealAmount: new Prisma.Decimal(50000), folioLineItems: [{ id: 9 }] },
          ],
        }),
      },
      reservationNight: { createMany: vi.fn(), deleteMany: vi.fn(), updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
    };
  }

  it("uses transaction-local catalog prices, not caller-supplied prices, for new bookings", async () => {
    const tx = mealTransaction();
    runTransactionWith(tx);
    mocks.resolveNightlySchedule.mockResolvedValueOnce([
      { date: new Date("2026-10-01"), rate: new Prisma.Decimal(500000), sourceRule: null },
    ]);
    await createReservation({ ...validCreateInput, arrangementType: "BB", mealUnitPrice: 1 });
    expect(tx.reservationNight.createMany).toHaveBeenCalledWith({ data: [expect.objectContaining({
      mealPlan: "BB", mealUnitPrice: new Prisma.Decimal(90000), mealAmount: new Prisma.Decimal(90000),
    })] });
  });

  it("pax-only changes keep stored prices and exclude past and posted nights", async () => {
    const tx = mealTransaction();
    runTransactionWith(tx);
    await updateReservation(77, { ...validEditInput, adults: 2 });
    expect(tx.article.findMany).not.toHaveBeenCalled();
    expect(tx.reservationNight.updateMany).toHaveBeenCalledExactlyOnceWith({
      where: expect.objectContaining({ id: "future" }),
      data: { mealPlan: "BB", mealPax: 2, mealUnitPrice: new Prisma.Decimal(65000), mealAmount: new Prisma.Decimal(130000) },
    });
  });

  it("fails the transaction when a pax snapshot write loses its eligibility", async () => {
    const tx = mealTransaction();
    tx.reservationNight.updateMany.mockResolvedValue({ count: 0 });
    runTransactionWith(tx);
    expect(await updateReservation(77, { ...validEditInput, adults: 2 })).toMatchObject({ ok: false });
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it.each([
    { deposit: 0, depositStatus: "PENDING" },
    { deposit: 250_000, depositStatus: "PENDING" },
    { deposit: 1_000_000, depositStatus: "PENDING" },
    { deposit: 250_000, depositStatus: "COLLECTED" },
    { deposit: 1_100_000, depositStatus: "COLLECTED" },
    { deposit: undefined, depositStatus: undefined },
  ])("repricing preserves stored deposits, including collected credit: %j", async ({ deposit, depositStatus }) => {
    const tx = mealTransaction();
    const reservation = await tx.reservation.findUnique();
    tx.reservation.findUnique.mockResolvedValue({ ...reservation,
      deposit: deposit === undefined ? undefined : new Prisma.Decimal(deposit), depositStatus,
      folio: depositStatus === "COLLECTED" ? { lineItems: [] } : null,
    });
    runTransactionWith(tx);
    mocks.resolveNightlySchedule.mockResolvedValueOnce([1, 2].map((day) => ({
      date: new Date(`2026-10-0${day}`), rate: new Prisma.Decimal(500_000), sourceRule: null,
    })));
    expect(await updateReservation(77, { ...validEditInput, departureDate: "2026-10-03" })).toMatchObject({ ok: true });
    expect(tx.reservation.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({
      rateAmount: new Prisma.Decimal(500_000), deposit: new Prisma.Decimal(deposit ?? 500_000),
    }) }));
    expect(tx.reservation.update.mock.calls[0][0].data).not.toHaveProperty("depositStatus");
    expect(tx.reservation.findUnique).toHaveBeenLastCalledWith(expect.objectContaining({
      select: expect.objectContaining({ deposit: true, depositStatus: true }),
    }));
  });

  it.each(["dates", "room type"])("rejects pending deposits above the new package total on %s edits before any writes", async (change) => {
    const tx = mealTransaction();
    const reservation = await tx.reservation.findUnique();
    tx.reservation.findUnique.mockResolvedValue({ ...reservation,
      roomTypeId: change === "room type" ? 2 : 1,
      deposit: new Prisma.Decimal(1_000_001), depositStatus: "PENDING",
    });
    runTransactionWith(tx);
    mocks.resolveNightlySchedule.mockResolvedValueOnce([1, 2].map((day) => ({
      date: new Date(`2026-10-0${day}`), rate: new Prisma.Decimal(500_000), sourceRule: null,
    })));
    expect(await updateReservation(77, {
      ...validEditInput,
      ...(change === "dates" ? { departureDate: "2026-10-03" } : {}),
    })).toMatchObject({
      ok: false, code: "INVALID_RESERVATION_DATA",
      error: "The pending deposit exceeds the revised room and inclusion package total. Change the room type or stay dates to keep the package total at least equal to the deposit.",
    });
    expect(tx.guest.update).not.toHaveBeenCalled();
    expect(tx.reservation.update).not.toHaveBeenCalled();
    expect(tx.reservationNight.deleteMany).not.toHaveBeenCalled();
    expect(tx.reservationNight.createMany).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it("non-pricing edits leave a custom deposit untouched without requoting", async () => {
    const tx = mealTransaction();
    const reservation = await tx.reservation.findUnique();
    tx.reservation.findUnique.mockResolvedValue({ ...reservation,
      deposit: new Prisma.Decimal(250_000), depositStatus: "PENDING",
    });
    runTransactionWith(tx);
    expect(await updateReservation(77, { ...validEditInput, notes: "Guest request" })).toMatchObject({ ok: true });
    expect(tx.reservation.update.mock.calls[0][0].data).not.toHaveProperty("deposit");
    expect(mocks.resolveNightlySchedule).not.toHaveBeenCalled();
  });

  it("extensions preserve retained meal prices and snapshot the active price for added nights", async () => {
    const tx = mealTransaction();
    const reservation = await tx.reservation.findUnique();
    tx.reservation.findUnique.mockResolvedValue({ ...reservation,
      reservationNights: reservation.reservationNights.filter((night: { id: string }) => night.id === "future"),
    });
    runTransactionWith(tx);
    mocks.resolveNightlySchedule.mockResolvedValueOnce([1, 2].map((day) => ({
      date: new Date(`2026-10-0${day}`), rate: new Prisma.Decimal(500000), sourceRule: null,
    })));
    await updateReservation(77, { ...validEditInput, departureDate: "2026-10-03" });
    expect(tx.reservationNight.createMany).toHaveBeenCalledWith({ data: [
      expect.objectContaining({ mealUnitPrice: new Prisma.Decimal(65000), mealAmount: new Prisma.Decimal(65000) }),
      expect.objectContaining({ mealUnitPrice: new Prisma.Decimal(90000), mealAmount: new Prisma.Decimal(90000) }),
    ] });
  });

  it("quotes active prices without accepting a client price", async () => {
    mocks.articleFindMany.mockResolvedValue([{ code: "MEAL-BB", defaultPrice: new Prisma.Decimal(90000) }]);
    mocks.resolveNightlySchedule.mockResolvedValueOnce([
      { date: new Date("2026-10-01"), rate: new Prisma.Decimal(500000), sourceRule: null },
    ]);
    const result = await getReservationQuote({ ...validCreateInput, arrangementType: "BB" });
    expect(result).toMatchObject({
      ok: true, roomTotal: "500000", inclusionTotal: "90000", reservationTotal: "500000",
      inclusionRooms: [{ pax: 1, nights: 1, unitPrice: "90000", total: "90000" }],
    });
  });
});

describe("reservation action failure boundary", () => {
  it.each(["2026-10-01T17:00:00Z", "2026-09-30T17:00:00Z"])("rejects physical OOO for an arrival on or before hotel today at %s", async (now) => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(now));
    try {
      const tx = transactionClient({
        roomType: { id: 1, baseRate: 500_000, capacity: 2 },
        room: { id: 10, number: "101", roomTypeId: 1, status: RoomStatus.OOO },
      });
      runTransactionWith(tx);
      expect(await createReservation(validCreateInput)).toMatchObject({
        ok: false,
        code: "ROOM_UNAVAILABLE",
        error: "Room 101 is currently Out of Order. Select another room or release its block.",
        field: "rooms.0.roomId",
      });
      expect(tx.reservation.findFirst).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("continues to dated availability checks for a future arrival in a physical OOO room", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-09-30T16:59:59Z"));
    try {
      const tx = transactionClient({
        roomType: { id: 1, baseRate: 500_000, capacity: 2 },
        room: { id: 10, number: "101", roomTypeId: 1, status: RoomStatus.OOO },
        overlap: { id: 99 },
      });
      runTransactionWith(tx);
      expect(await createReservation(validCreateInput)).toMatchObject({
        ok: false,
        code: "ROOM_UNAVAILABLE",
        error: "Room 101 is no longer available for those dates. Select another room.",
      });
      expect(tx.reservation.findFirst).toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
  it("distinguishes a missing session from an insufficient role", async () => {
    mocks.auth.mockResolvedValueOnce(null);
    await expect(createReservation(validCreateInput)).resolves.toMatchObject({
      ok: false,
      code: "SESSION_EXPIRED",
      error: "Your session has expired. Please sign in again.",
    });

    mocks.auth.mockResolvedValueOnce({ user: { id: "2", role: "HK" } });
    await expect(createReservation(validCreateInput)).resolves.toMatchObject({
      ok: false,
      code: "FORBIDDEN",
      error: "You do not have permission to perform this action.",
    });
  });

  it("returns Indonesian field validation without losing its target", async () => {
    await expect(
      createReservation({ ...validCreateInput, fullName: "" }),
    ).resolves.toMatchObject({
      ok: false,
      code: "INVALID_RESERVATION_DATA",
      error: "Guest name is required",
      field: "fullName",
    });

    const malformedResult = await createReservation({
      ...validCreateInput,
      fullName: null,
    });
    expect(malformedResult).toMatchObject({
      ok: false,
      code: "INVALID_RESERVATION_DATA",
      error: "Invalid reservation data. Check the form.",
      field: "fullName",
    });
    if (!malformedResult.ok) {
      expect(malformedResult.error).not.toMatch(/invalid input|expected string/i);
    }
  });

  it("maps invalid room type, invalid room, blocked room, and unavailable room", async () => {
    mocks.roomTypeFindMany.mockResolvedValueOnce([]);
    runTransactionWith(transactionClient({ roomType: null }));
    await expect(createReservation(validCreateInput)).resolves.toMatchObject({
      ok: false,
      code: "INVALID_ROOM_TYPE",
      field: "rooms.0.roomTypeId",
    });

    runTransactionWith(
      transactionClient({
        roomType: { id: 1, baseRate: 500_000, capacity: 2 },
        room: null,
      }),
    );
    await expect(createReservation(validCreateInput)).resolves.toMatchObject({
      ok: false,
      code: "INVALID_ROOM",
      field: "rooms.0.roomId",
    });

    runTransactionWith(
      transactionClient({
        roomType: { id: 1, baseRate: 500_000, capacity: 2 },
        room: { id: 10, number: "101", roomTypeId: 1, status: RoomStatus.OOO },
        blocked: true,
      }),
    );
    await expect(createReservation(validCreateInput)).resolves.toMatchObject({
      ok: false,
      code: "ROOM_BLOCKED",
      error: "Room blocked for Maintenance from 2026-10-01 until 2026-10-02 (exclusive). Select another room or date.",
      field: "rooms.0.roomId",
    });

    runTransactionWith(
      transactionClient({
        roomType: { id: 1, baseRate: 500_000, capacity: 2 },
        room: { id: 10, number: "101", roomTypeId: 1, status: RoomStatus.VC },
        overlap: { id: 99 },
      }),
    );
    await expect(createReservation(validCreateInput)).resolves.toMatchObject({
      ok: false,
      code: "ROOM_UNAVAILABLE",
      error:
        "Room 101 is no longer available for those dates. Select another room.",
      field: "rooms.0.roomId",
    });
  });

  it("maps unavailable stay-fee configuration to dedicated safe copy", async () => {
    mocks.transaction.mockRejectedValueOnce(
      new ReservationStayFeeError("internal stay-fee configuration detail"),
    );

    await expect(
      createReservation({
        ...validCreateInput,
        stayFeeKinds: ["EARLY_CHECK_IN"],
      }),
    ).resolves.toEqual({
      ok: false,
      code: "STAY_FEE_UNAVAILABLE",
      error:
        "The selected stay flexibility fee is unavailable. Remove the selection or contact an administrator.",
      field: "stayFeeKinds",
    });
  });

  it("maps a missing reservation and stale cancellation without changing status", async () => {
    runTransactionWith(transactionClient({ reservation: null }));
    await expect(cancelReservation(77)).resolves.toMatchObject({
      ok: false,
      code: "RESERVATION_NOT_FOUND",
    });

    runTransactionWith(
      transactionClient({
        reservation: {
          id: 77,
          status: ReservationStatus.CONFIRMED,
          folio: null,
        },
        updatedCount: 0,
      }),
    );
    await expect(cancelReservation(77)).resolves.toMatchObject({
      ok: false,
      code: "RESERVATION_CONFLICT",
      error:
        "The reservation has changed since this page was opened. Reload the data and try again.",
    });
  });

  it("contains known and unknown quote exceptions", async () => {
    const internalMessage = "selector model PricingRule database id=991";
    mocks.resolveNightlySchedule.mockRejectedValueOnce(
      new PricingResolutionError(internalMessage),
    );
    const knownResult = await getReservationQuote({
      rooms: [{ roomTypeId: 1, adults: 1, children: 0 }],
      arrangementType: "RO",
      arrivalDate: "2026-10-01",
      departureDate: "2026-10-02",
    });

    expect(knownResult).toMatchObject({
      ok: false,
      code: "PRICING_QUOTE_FAILED",
      error: "Unable to calculate the rate summary. Please try again.",
    });
    expect(knownResult).not.toEqual(expect.objectContaining({ error: internalMessage }));

    vi.spyOn(console, "error").mockImplementationOnce(() => undefined);
    mocks.resolveNightlySchedule.mockRejectedValueOnce(new Error(internalMessage));
    const unknownResult = await getReservationQuote({
      rooms: [{ roomTypeId: 1, adults: 1, children: 0 }],
      arrangementType: "RO",
      arrivalDate: "2026-10-01",
      departureDate: "2026-10-02",
    });

    expect(unknownResult).toMatchObject({
      ok: false,
      code: "PRICING_QUOTE_FAILED",
      error: "Unable to calculate the rate summary. Please try again.",
    });
    expect(unknownResult).not.toEqual(expect.objectContaining({ error: internalMessage }));
  });

  it("returns committed create success data when activity logging fails", async () => {
    const redirectError = genuineRedirectError();
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    mocks.transaction.mockResolvedValueOnce({
      ok: true,
      reservationIds: [77],
      reservationNumbers: ["RES-20261001-001"],
      guestName: validCreateInput.fullName,
      groupBookingId: null,
    });
    mocks.logActivity.mockRejectedValueOnce(new Error("activity service unavailable"));
    mocks.redirect.mockImplementationOnce(() => {
      throw redirectError;
    });

    await expect(createReservation(validCreateInput, "kalender")).resolves.toEqual({
      ok: true,
      data: {
        reservationIds: [77],
        reservationNumbers: ["RES-20261001-001"],
        guestName: validCreateInput.fullName,
        groupBookingId: null,
        redirectUrl: "/app/fo/reservasi/kalender",
      },
    });
    expect(mocks.redirect).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).toHaveBeenCalledTimes(2);
    expect(consoleError).toHaveBeenCalledWith(
      "Reservation post-commit side effect failed",
      { action: "create", sideEffect: "activity-log" },
      expect.any(Error),
    );
  });

  it("returns committed edit success data when activity logging fails", async () => {
    const redirectError = genuineRedirectError();
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    mocks.transaction.mockResolvedValueOnce({ ok: true });
    mocks.logActivity.mockRejectedValueOnce(new Error("activity service unavailable"));
    mocks.redirect.mockImplementationOnce(() => {
      throw redirectError;
    });

    await expect(updateReservation(77, validEditInput)).resolves.toEqual({
      ok: true,
      data: { reservationId: 77, redirectUrl: "/app/fo/reservasi/77?mode=view" },
    });
    expect(mocks.redirect).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).toHaveBeenCalledTimes(3);
    expect(consoleError).toHaveBeenCalledWith(
      "Reservation post-commit side effect failed",
      { action: "edit", sideEffect: "activity-log" },
      expect.any(Error),
    );
  });

  it("keeps a committed cancellation successful when activity logging fails", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    mocks.transaction.mockResolvedValueOnce({ ok: true });
    mocks.logActivity.mockRejectedValueOnce(new Error("activity service unavailable"));

    await expect(cancelReservation(77)).resolves.toEqual({ ok: true });
    expect(mocks.revalidatePath).toHaveBeenCalledTimes(3);
    expect(consoleError).toHaveBeenCalledWith(
      "Reservation post-commit side effect failed",
      { action: "cancel", sideEffect: "activity-log" },
      expect.any(Error),
    );
  });

  it("does not revalidate when the authoritative transaction fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    mocks.transaction.mockRejectedValueOnce(new Error("transaction failed"));

    await expect(createReservation(validCreateInput)).resolves.toMatchObject({
      ok: false,
      code: "UNEXPECTED_FAILURE",
      error: "Unable to create the reservation. Please try again.",
    });
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
    expect(mocks.redirect).not.toHaveBeenCalled();
  });

  it("contains unexpected create, edit, and cancellation exceptions", async () => {
    const internalMessage = "Prisma P2028 database transaction stack";
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);

    mocks.transaction.mockRejectedValueOnce(new Error(internalMessage));
    const createResult = await createReservation(validCreateInput);
    expect(createResult).toMatchObject({
      ok: false,
      code: "UNEXPECTED_FAILURE",
      error: "Unable to create the reservation. Please try again.",
    });

    mocks.transaction.mockRejectedValueOnce(new Error(internalMessage));
    const editResult = await updateReservation(77, validEditInput);
    expect(editResult).toMatchObject({
      ok: false,
      code: "UNEXPECTED_FAILURE",
      error: "Unable to save reservation changes. Please try again.",
    });

    mocks.transaction.mockRejectedValueOnce(new Error(internalMessage));
    const cancelResult = await cancelReservation(77);
    expect(cancelResult).toMatchObject({
      ok: false,
      code: "UNEXPECTED_FAILURE",
      error: "Unable to cancel the reservation. Please try again.",
    });

    for (const result of [createResult, editResult, cancelResult]) {
      if (!result.ok) {
        expect(result.error).not.toContain(internalMessage);
      }
    }
    expect(consoleError).toHaveBeenCalledTimes(3);
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });
});
