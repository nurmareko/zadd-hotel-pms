import { Prisma, type HotelSettings } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { findMany, groupBy } = vi.hoisted(() => ({ findMany: vi.fn(), groupBy: vi.fn() }));
vi.mock("@/lib/prisma", () => ({
  prisma: { reservation: { findMany }, reservationNight: { groupBy } },
}));

import { computedReservationIds, orderByReservationIds } from "./computed-sort";
import { RESERVATION_SORT_FIELDS } from "./query";

const decimal = (value: number | string) => new Prisma.Decimal(value);
const settings = { serviceChargePercent: decimal(10), taxPercent: decimal(11) } as HotelSettings;
const where = { status: "CONFIRMED" as const, roomTypeId: 12 };
const date = (day: string) => new Date(`2026-06-${day}T00:00:00.000Z`);
function reservation(id: number, rate = 100000) {
  return { id, arrivalDate: date("01"), departureDate: date("03"), rateAmount: decimal(rate), folio: null };
}
function summary(id: number, total: number) {
  return {
    reservationId: id, _count: { _all: 2 }, _sum: { rateAmount: decimal(total) },
    _min: { date: date("01") }, _max: { date: date("02") },
  };
}
function folio(payment: number) {
  return {
    lineItems: [
      { amount: decimal("100000.4"), article: { type: "ROOM" }, fbOrderId: null },
      { amount: decimal("250.6"), article: { type: "SERVICE" }, fbOrderId: null },
      { amount: decimal("5000.4"), article: { type: "FOOD" }, fbOrderId: 7 },
    ],
    payments: [{ amount: decimal(payment) }],
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  findMany.mockResolvedValue([]);
  groupBy.mockResolvedValue([]);
});

describe("computedReservationIds", () => {
  it.each([undefined, ...RESERVATION_SORT_FIELDS.filter((field) => field !== "total" && field !== "balance")])(
    "leaves database sorting to the caller for %s without reading candidates",
    async (sortBy) => {
      expect(await computedReservationIds(where, { page: 1, sortBy }, settings)).toBeUndefined();
      expect(findMany).not.toHaveBeenCalled();
      expect(groupBy).not.toHaveBeenCalled();
    },
  );

  it.each(["total", "balance"] as const)("returns no IDs for empty %s matches without aggregation", async (sortBy) => {
    expect(await computedReservationIds(where, { page: 1, sortBy }, settings)).toEqual([]);
    expect(groupBy).not.toHaveBeenCalled();
  });

  it.each([
    ["asc", [3, 1, 2, 4]],
    ["desc", [4, 1, 2, 3]],
  ] as const)("ranks complete nightly summaries %s with ascending ID ties, not scalar rates or input order", async (sortDir, expected) => {
    findMany.mockResolvedValue([reservation(4, 1), reservation(2, 900000), reservation(3), reservation(1)]);
    groupBy.mockResolvedValue([summary(2, 300000), summary(4, 400000), summary(1, 300000), summary(3, 0)]);
    expect(await computedReservationIds(where, { page: 9, sortBy: "total", sortDir }, settings)).toEqual(expected);
    expect(findMany).toHaveBeenCalledWith({
      where,
      select: {
              id: true, arrivalDate: true, departureDate: true, rateAmount: true,
              folio: { include: { lineItems: { include: { article: true } }, payments: true } },
            },
    });
    expect(groupBy).toHaveBeenCalledWith({
      by: ["reservationId"], where: { reservationId: { in: [4, 2, 3, 1] } },
      _count: { _all: true }, _sum: { rateAmount: true }, _min: { date: true }, _max: { date: true },
    });
  });

  it.each([
    ["missing", undefined],
    ["incomplete count", { ...summary(1, 900000), _count: { _all: 1 } }],
    ["extra nights", { ...summary(1, 900000), _count: { _all: 3 } }],
    ["wrong first date", { ...summary(1, 900000), _min: { date: date("02") } }],
    ["wrong last date", { ...summary(1, 900000), _max: { date: date("03") } }],
    ["null sum", { ...summary(1, 900000), _sum: { rateAmount: null } }],
    ["null first date", { ...summary(1, 900000), _min: { date: null } }],
    ["null last date", { ...summary(1, 900000), _max: { date: null } }],
  ])("uses rate times stay nights for a %s summary", async (_label, invalidSummary) => {
    findMany.mockResolvedValue([reservation(3, 150000), reservation(1), reservation(2, 50000)]);
    groupBy.mockResolvedValue(invalidSummary ? [invalidSummary] : []);
    expect(await computedReservationIds(where, { page: 1, sortBy: "total", sortDir: "asc" }, settings)).toEqual([2, 1, 3]);
  });

  it.each([
    ["asc", [5, 3, 2, 4, 1, 6]],
    ["desc", [2, 4, 3, 5, 1, 6]],
  ] as const)("ranks canonical rounded balances %s, including credit, settled, ties and nulls last", async (sortDir, expected) => {
    // Canonical charges: 100000 + 10000 service + 12100 tax + 251 extra + 5000 inclusive = 127351.
    // Fractional payments round to the same IDR value; raw balances would reverse IDs 2 and 4.
    findMany.mockResolvedValue([
      reservation(6),
      { ...reservation(4), folio: folio(20000.4) },
      { ...reservation(5), folio: folio(200000) },
      { ...reservation(3), folio: folio(127351.4) },
      reservation(1),
      { ...reservation(2), folio: folio(20000.1) },
    ]);
    expect(await computedReservationIds(where, { page: 1, sortBy: "balance", sortDir }, settings)).toEqual(expected);
    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({
      where, select: expect.objectContaining({ folio: { include: { lineItems: { include: { article: true } }, payments: true } } }),
    }));
    expect(groupBy).not.toHaveBeenCalled();
  });

  it("uses service, tax, extras and inclusive F&B rules rather than raw charge minus payment", async () => {
    findMany.mockResolvedValue([
      { ...reservation(1), folio: folio(127350) }, // Canonical balance 1, raw balance negative.
      { ...reservation(2), folio: { lineItems: [], payments: [] } }, // Zero, not missing.
    ]);
    expect(await computedReservationIds(where, { page: 1, sortBy: "balance", sortDir: "asc" }, settings)).toEqual([2, 1]);
  });
});

describe("orderByReservationIds", () => {
  it("restores a fetched subset to ranked ID order while preserving row data", () => {
    const a = { id: 8, label: "eight" };
    const b = { id: 3, label: "three" };
    const c = { id: 12, label: "twelve" };
    const rows = [b, c, a];
    expect(orderByReservationIds(rows, [99, 12, 8, 3, 100])).toEqual([c, a, b]);
    expect(rows).toEqual([c, a, b]);
    expect(rows[0]).toBe(c);
  });

  it("handles empty and single-row batches", () => {
    expect(orderByReservationIds([], [])).toEqual([]);
    expect(orderByReservationIds([{ id: 7 }], [7])).toEqual([{ id: 7 }]);
  });
});
