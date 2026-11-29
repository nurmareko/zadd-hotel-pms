import { Prisma } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { auth, findMany, findSettings, nightlyGroupBy, reservationGroupBy } = vi.hoisted(() => ({
  auth: vi.fn(),
  findMany: vi.fn(),
  findSettings: vi.fn(),
  nightlyGroupBy: vi.fn(),
  reservationGroupBy: vi.fn(),
}));

vi.mock("@/auth", () => ({ auth }));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    reservation: { findMany, groupBy: reservationGroupBy },
    reservationNight: { groupBy: nightlyGroupBy },
    hotelSettings: { findUniqueOrThrow: findSettings },
  },
}));

import { generateCsv } from "@/lib/csv";
import { hotelTodayISO } from "@/lib/date-only";

import { GET } from "./route";

const URL_BASE = "http://localhost/app/fo/reservasi/export";
const HEADERS = [
  "Reservation Number", "Guest Name", "Phone Number", "Email", "Status", "Room",
  "Room Type", "Guest", "Check-in", "Check-out", "Created", "Total (Rp)", "Balance (Rp)", "Group", "Reservation Type",
];
type CsvRow = (string | number | null)[];
const columns = HEADERS.map((header, index) => ({
  header,
  accessor: (row: CsvRow) => row[index],
}));
const decimal = (value: number | string) => new Prisma.Decimal(value);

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

function reservation(id: number, groupBookingId: string | null = null, payment?: number) {
  return {
    id,
    reservationNo: `RES-${id}`,
    guest: { fullName: `Guest ${id}`, phone: null, email: null },
    status: "CONFIRMED",
    reservationType: "INDIVIDUAL",
    room: null,
    roomType: { name: "Deluxe" },
    adults: 2,
    children: 0,
    arrivalDate: new Date("2026-06-01T00:00:00.000Z"),
    departureDate: new Date("2026-06-03T00:00:00.000Z"),
    createdAt: new Date("2026-05-20T08:00:00.000Z"),
    rateAmount: decimal(100000),
    groupBookingId,
    folio: payment === undefined ? null : folio(payment),
  };
}

function expectedRow(id: number): CsvRow {
  return [
    `RES-${id}`, `Guest ${id}`, null, null, "Confirmed", null, "Deluxe", "2 adults",
    "2026-06-01", "2026-06-03", "2026-05-20T08:00:00.000Z", 200000, null, null, "Individual",
  ];
}

async function readCsv(response: Response) {
  const bytes = new Uint8Array(await response.arrayBuffer());
  expect(Array.from(bytes.slice(0, 3))).toEqual([0xef, 0xbb, 0xbf]);
  // Response.text() strips the BOM; preserve it to compare the actual CSV wire format.
  return new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes);
}

beforeEach(() => {
  vi.resetAllMocks();
  auth.mockResolvedValue({ user: { role: "FO" } });
  findMany.mockResolvedValue([]);
  findSettings.mockResolvedValue({ serviceChargePercent: decimal(10), taxPercent: decimal(11) });
  nightlyGroupBy.mockResolvedValue([]);
  reservationGroupBy.mockResolvedValue([]);
});

describe("reservation CSV export", () => {
  it.each([
    [null, 401], ["HK", 403], ["FB", 403], ["ACC", 403],
  ])("rejects %s before any database reads", async (role, status) => {
    auth.mockResolvedValue(role ? { user: { role } } : null);
    const response = await GET(new Request(URL_BASE));
    expect(response.status).toBe(status);
    expect(await response.text()).toBe(status === 401 ? "Unauthorized" : "Forbidden");
    for (const query of [findMany, findSettings, nightlyGroupBy, reservationGroupBy]) {
      expect(query).not.toHaveBeenCalled();
    }
  });

  it.each(["FO", "ADMIN", "GM"])("allows %s and returns a BOM-prefixed header-only CSV for no matches", async (role) => {
    auth.mockResolvedValue({ user: { role } });
    const today = hotelTodayISO();
    const response = await GET(new Request(URL_BASE));
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe("text/csv; charset=utf-8");
    expect(response.headers.get("Content-Disposition")).toBe(`attachment; filename="reservasi-${today}.csv"`);
    expect(response.headers.get("Cache-Control")).toBe("no-store, max-age=0");
    expect(await readCsv(response)).toBe(`\uFEFF${HEADERS.join(",")}`);
    expect(findMany).toHaveBeenCalledTimes(1);
    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({
      take: 100,
      orderBy: [{ createdAt: "desc" }, { id: "asc" }],
    }));
    expect(nightlyGroupBy).not.toHaveBeenCalled();
    expect(reservationGroupBy).not.toHaveBeenCalled();
  });

  it.each([
    ["sortBy=reference&sortDir=desc", { reservationNo: "desc" }],
    ["sortBy=type&sortDir=asc", { reservationType: "asc" }],
    ["sortBy=guest&sortDir=desc", { guest: { fullName: "desc" } }],
    ["sortBy=room&sortDir=asc", { room: { number: "asc" } }],
    ["sortBy=roomType&sortDir=desc", { roomType: { name: "desc" } }],
    ["sortBy=dates&sortDir=desc", { arrivalDate: "desc" }],
    ["sortBy=status&sortDir=asc", { status: "asc" }],
    ["sortBy=created&sortDir=asc", { createdAt: "asc" }],
    ["sort=arrival", { arrivalDate: "asc" }],
    ["sort=newest", { createdAt: "desc" }],
    ["preset=today_arrivals", { arrivalDate: "asc" }],
    ["preset=today_departures", { arrivalDate: "asc" }],
    ["sort=arrival&sortBy=created&sortDir=asc", { createdAt: "asc" }],
    ["sortBy=invalid&sortDir=invalid", { createdAt: "desc" }],
    ["sortBy=guest&sortDir=invalid", { guest: { fullName: "asc" } }],
    ["sortBy=ROOMTYPE&sortDir=DESC", { roomType: { name: "desc" } }],
    ["sortBy=guest&sortBy=created&sortDir=desc&sortDir=asc", { guest: { fullName: "desc" } }],
  ])("honors CSV sort parameters in every cursor batch: %s", async (query, primary) => {
    findMany.mockResolvedValueOnce(Array.from({ length: 100 }, (_, index) => reservation(index + 1)));
    await readCsv(await GET(new Request(`${URL_BASE}?${query}&page=9`)));
    expect(findMany).toHaveBeenCalledTimes(2);
    for (const [args] of findMany.mock.calls) {
      expect(args).toMatchObject({ take: 100, orderBy: [primary, { id: "asc" }] });
    }
    expect(findMany.mock.calls[0][0].skip).toBeUndefined();
    expect(findMany.mock.calls[1][0]).toMatchObject({ cursor: { id: 100 }, skip: 1 });
  });

  it.each(["total", "balance"])("returns a header-only CSV for empty computed %s matches", async (sortBy) => {
    expect(await readCsv(await GET(new Request(`${URL_BASE}?sortBy=${sortBy}`))))
      .toBe(`\uFEFF${HEADERS.join(",")}`);
    expect(findMany).toHaveBeenCalledTimes(1);
    expect(findMany.mock.calls[0][0].take).toBeUndefined();
    expect(nightlyGroupBy).not.toHaveBeenCalled();
  });

  it.each([
    ["total", "asc"], ["total", "desc"], ["balance", "asc"], ["balance", "desc"],
    ["total", undefined], ["balance", undefined],
  ])("globally ranks %s %s across computed batches and restores unordered database rows", async (sortBy, sortDir) => {
    const candidates = Array.from({ length: 103 }, (_, index) => ({
      ...reservation(index + 1, null, (index + 1) * 2000),
      // Scalar rate order intentionally opposes the complete nightly-summary order.
      rateAmount: decimal((104 - index) * 1000),
    }));
    const summaries = candidates.map(({ id }) => ({
      reservationId: id, _count: { _all: 2 }, _sum: { rateAmount: decimal(id * 1000) },
      _min: { date: new Date("2026-06-01T00:00:00.000Z") },
      _max: { date: new Date("2026-06-02T00:00:00.000Z") },
    }));
    const expectedIds = Array.from({ length: 103 }, (_, index) => index + 1);
    const direction = sortDir ?? "desc";
    if ((sortBy === "total" && direction === "desc") || (sortBy === "balance" && direction === "asc")) {
      expectedIds.reverse();
    }
    findMany.mockImplementation(async (args) => {
      if (args.take === undefined) return [...candidates].reverse();
      const ids: number[] = args.where.AND[1].id.in;
      // Return every batch in the opposite order to its requested ranking.
      return ids.map((id) => candidates[id - 1]).reverse();
    });
    nightlyGroupBy.mockImplementation(async (args) => {
      const ids: number[] = args.where.reservationId.in;
      return summaries.filter((row) => ids.includes(row.reservationId));
    });
    const query = `sortBy=${sortBy}${sortDir ? `&sortDir=${sortDir}` : ""}&page=9&status=CONFIRMED&roomTypeId=12`;
    const csv = await readCsv(await GET(new Request(`${URL_BASE}?${query}`)));
    const rows = expectedIds.map((id) => {
      const row = expectedRow(id);
      row[11] = id * 1000;
      row[12] = 127351 - id * 2000;
      return row;
    });
    expect(csv).toBe(generateCsv(columns, rows));
    expect(csv.split("\r\n")).toHaveLength(104);
    expect(findMany).toHaveBeenCalledTimes(3);
    const where = { status: "CONFIRMED", roomTypeId: 12 };
    expect(findMany.mock.calls[0][0].where).toEqual(where);
    expect(findMany.mock.calls[0][0].take).toBeUndefined();
    for (const [index, ids] of [expectedIds.slice(0, 100), expectedIds.slice(100)].entries()) {
      const args = findMany.mock.calls[index + 1][0];
      expect(args.where).toEqual({ AND: [where, { id: { in: ids } }] });
      expect(args.take).toBe(100);
      expect(args.cursor).toBeUndefined();
      expect(args.skip).toBeUndefined();
      expect(nightlyGroupBy).toHaveBeenNthCalledWith(index + (sortBy === "total" ? 2 : 1), {
        by: ["reservationId"], where: { reservationId: { in: ids } },
        _count: { _all: true }, _sum: { rateAmount: true }, _min: { date: true }, _max: { date: true },
      });
    }
    expect(nightlyGroupBy).toHaveBeenCalledTimes(sortBy === "total" ? 3 : 2);
    expect(findSettings).toHaveBeenCalledTimes(1);
  });

  it("streams real CSV with canonical nightly totals, rounded balances, escaping and no trailing newline", async () => {
    findMany.mockResolvedValueOnce([
      {
        ...reservation(1, "GRP-A", 20000.4),
        guest: { fullName: '=Siti, "A"', phone: "+628123", email: "siti@example.test" },
        room: { number: "101" },
        children: 1,
      },
      reservation(2, null, 200000),
      reservation(3, null, 127351),
      reservation(4),
    ]);
    nightlyGroupBy.mockResolvedValueOnce([
      {
        reservationId: 1, _count: { _all: 2 }, _sum: { rateAmount: decimal(350000) },
        _min: { date: new Date("2026-06-01T00:00:00.000Z") },
        _max: { date: new Date("2026-06-02T00:00:00.000Z") },
      },
      {
        reservationId: 2, _count: { _all: 1 }, _sum: { rateAmount: decimal(900000) },
        _min: { date: new Date("2026-06-01T00:00:00.000Z") },
        _max: { date: new Date("2026-06-01T00:00:00.000Z") },
      },
    ]);
    reservationGroupBy.mockResolvedValueOnce([{ groupBookingId: "GRP-A", _count: { _all: 8 } }]);
    const response = await GET(new Request(URL_BASE));
    const reader = response.body!.getReader();
    const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
    const first = await reader.read();
    expect(first.done).toBe(false);
    expect(Array.from(first.value!.slice(0, 3))).toEqual([0xef, 0xbb, 0xbf]);
    const chunks = [decoder.decode(first.value)];
    expect(chunks[0]).toBe(`\uFEFF${HEADERS.join(",")}`);
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      const text = decoder.decode(chunk.value);
      expect(text.startsWith("\r\n")).toBe(true);
      expect(text).not.toContain("\uFEFF");
      chunks.push(text);
    }
    // 100000 + 10000 service + 12100 tax + 251 extra + 5000 inclusive = 127351.
    const due = expectedRow(1);
    due.splice(1, 7, '=Siti, "A"', "+628123", "siti@example.test", "Confirmed", "101", "Deluxe", "2 adults, 1 children");
    due[11] = 350000;
    due[12] = 107351;
    due[13] = "GRP-A (8 rooms)";
    const credit = expectedRow(2);
    credit[12] = -72649;
    const settled = expectedRow(3);
    settled[12] = 0;
    const csv = chunks.join("");
    expect(csv).toBe(generateCsv(columns, [due, credit, settled, expectedRow(4)]));
    expect(csv).toContain('"\'=Siti, ""A""",+628123');
    expect(csv.endsWith("\r\n")).toBe(false);
    expect(findMany).toHaveBeenCalledTimes(1);
  });

  it("exports 101 rows once each using bounded cursor batches and batch-local aggregation scopes", async () => {
    const firstBatch = Array.from({ length: 100 }, (_, index) => reservation(index + 1, "GRP-A"));
    findMany.mockResolvedValueOnce(firstBatch).mockResolvedValueOnce([reservation(101, "GRP-B")]);
    reservationGroupBy
      .mockResolvedValueOnce([{ groupBookingId: "GRP-A", _count: { _all: 120 } }])
      .mockResolvedValueOnce([{ groupBookingId: "GRP-B", _count: { _all: 3 } }]);
    const response = await GET(new Request(URL_BASE));
    const csv = await readCsv(response);
    const rows = Array.from({ length: 101 }, (_, index) => {
      const row = expectedRow(index + 1);
      row[13] = index < 100 ? "GRP-A (120 rooms)" : "GRP-B (3 rooms)";
      return row;
    });
    expect(csv).toBe(generateCsv(columns, rows));
    expect(csv.split("\r\n")).toHaveLength(102);
    expect(findMany).toHaveBeenCalledTimes(2);
    for (const [query] of findMany.mock.calls) {
      expect(query).toMatchObject({ take: 100, orderBy: [{ createdAt: "desc" }, { id: "asc" }] });
    }
    expect(findMany.mock.calls[0][0].cursor).toBeUndefined();
    expect(findMany.mock.calls[0][0].skip ?? 0).toBe(0);
    expect(findMany.mock.calls[1][0]).toMatchObject({ cursor: { id: 100 }, skip: 1 });
    expect(findSettings).toHaveBeenCalledTimes(1);
    expect(nightlyGroupBy).toHaveBeenCalledTimes(2);
    for (const [index, ids] of [firstBatch.map((row) => row.id), [101]].entries()) {
      expect(nightlyGroupBy).toHaveBeenNthCalledWith(index + 1, {
        by: ["reservationId"], where: { reservationId: { in: ids } },
        _count: { _all: true }, _sum: { rateAmount: true }, _min: { date: true }, _max: { date: true },
      });
    }
    expect(reservationGroupBy).toHaveBeenCalledTimes(2);
    for (const [index, groupId] of ["GRP-A", "GRP-B"].entries()) {
      expect(reservationGroupBy).toHaveBeenNthCalledWith(index + 1, {
        by: ["groupBookingId"], where: { groupBookingId: { in: [groupId] } }, _count: { _all: true },
      });
    }
  });

  it("terminates after an empty follow-up to exactly 100 rows without aggregating the empty batch", async () => {
    findMany.mockResolvedValueOnce(Array.from({ length: 100 }, (_, index) => reservation(index + 1)));
    const csv = await readCsv(await GET(new Request(URL_BASE)));
    expect(csv).toBe(generateCsv(columns, Array.from({ length: 100 }, (_, index) => expectedRow(index + 1))));
    expect(findMany).toHaveBeenCalledTimes(2);
    expect(findMany.mock.calls[1][0]).toMatchObject({ take: 100, cursor: { id: 100 }, skip: 1 });
    expect(nightlyGroupBy).toHaveBeenCalledTimes(1);
    expect(reservationGroupBy).not.toHaveBeenCalled();
  });

  it.each([
    ["INDIVIDUAL", "Individual"], ["COMPANY", "Corporate"], ["GOVERNMENT", "Government"],
    ["OTA", "OTA"], ["WALK_IN", "Walk-in"],
  ])("exports English reservation type label for %s", async (reservationType, label) => {
    findMany.mockResolvedValueOnce([{ ...reservation(1), reservationType }]);
    const row = expectedRow(1);
    row[14] = label;
    expect(await readCsv(await GET(new Request(URL_BASE)))).toBe(generateCsv(columns, [row]));
    expect(findMany.mock.calls[0][0].select.reservationType).toBe(true);
  });

  it.each([
    "reservationType=ALL&roomTypeId=ALL",
    "reservationType=invalid&roomTypeId=2147483648",
    "reservationType=REGULAR&roomTypeId=1abc",
    "",
  ])("omits unrestricted or invalid type filters: %s", async (query) => {
    await readCsv(await GET(new Request(`${URL_BASE}?${query}`)));
    expect(findMany.mock.calls[0][0].where).toEqual({ status: { in: ["CONFIRMED", "CHECKED_IN", "CHECKED_OUT"] } });
  });

  it("accepts the type alias with the in-house preset and deposit filter", async () => {
    await readCsv(await GET(new Request(`${URL_BASE}?type=walk_in&roomTypeId=2147483647&preset=in_house&status=NO_SHOW&depositStatus=PENDING`)));
    expect(findMany.mock.calls[0][0].where).toEqual({ reservationType: "WALK_IN", roomTypeId: 2147483647, status: "CHECKED_IN", depositStatus: "PENDING" });
  });

  it("preserves search, status, type, deposit and date filters in every batch while ignoring list pagination", async () => {
    findMany.mockResolvedValueOnce(Array.from({ length: 100 }, (_, index) => reservation(index + 1)));
    await readCsv(await GET(new Request(`${URL_BASE}?q=%20Siti%20&q=ignored&status=checked_in&checkIn=2026-06-01&checkOut=2026-06-03&page=9&reservationType=company&reservationType=OTA&type=INDIVIDUAL&roomTypeId=12&roomTypeId=99&depositStatus=COLLECTED`)));
    expect(findMany).toHaveBeenCalledTimes(2);
    for (const [query] of findMany.mock.calls) {
      expect(query.where).toEqual({
        OR: [
          { reservationNo: { contains: "Siti", mode: "insensitive" } },
          { guest: { fullName: { contains: "Siti", mode: "insensitive" } } },
          { room: { number: { contains: "Siti", mode: "insensitive" } } },
        ],
        status: "CHECKED_IN",
        reservationType: "COMPANY",
        roomTypeId: 12,
        depositStatus: "COLLECTED",
        arrivalDate: { gte: new Date("2026-06-01T00:00:00.000Z") },
        departureDate: { lte: new Date("2026-06-03T00:00:00.000Z") },
      });
    }
    expect(findMany.mock.calls[0][0].skip ?? 0).toBe(0);
    expect(findMany.mock.calls[1][0].skip).toBe(1);
  });
});
