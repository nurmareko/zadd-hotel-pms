import { describe, expect, it } from "vitest";

import { RESERVATION_SORT_FIELDS, buildSortHref, buildReservationOrderBy, buildExportQuery, buildPageHref, buildReservationListWhere, parseReservationListParams } from "./query";

const now = new Date("2026-09-23T06:00:00.000Z");
const today = new Date("2026-09-23T00:00:00.000Z");

 describe("reservation column sorting", () => {
  it("exports the exact canonical fields", () => {
    expect(RESERVATION_SORT_FIELDS).toEqual(["reference", "type", "guest", "room", "roomType", "dates", "total", "balance", "status", "created"]);
  });

  it.each(RESERVATION_SORT_FIELDS)("normalizes %s and direction", (sortBy) => {
    expect(parseReservationListParams({ sortBy: sortBy.toUpperCase(), sortDir: "DESC" })).toMatchObject({ sortBy, sortDir: "desc" });
    expect(parseReservationListParams({ sortBy, sortDir: "ASC" })).toMatchObject({ sortBy, sortDir: "asc" });
  });

  it.each(RESERVATION_SORT_FIELDS)("defaults invalid direction and new column %s consistently", (sortBy) => {
    const sortDir = ["total", "balance", "created"].includes(sortBy) ? "desc" : "asc";
    expect(parseReservationListParams({ sortBy, sortDir: "invalid" })).toMatchObject({ sortBy, sortDir });
    expect(parseReservationListParams({ sortBy })).toMatchObject({ sortBy, sortDir });
    const filters = parseReservationListParams({ sortBy: sortBy === "guest" ? "room" : "guest" });
    const query = new URL(buildSortHref(filters, sortBy), "http://localhost").searchParams;
    expect(query.get("sortBy")).toBe(sortBy);
    expect(query.get("sortDir")).toBe(sortDir);
    expect(query.get("page")).toBe("1");
  });

  it.each(["", "invalid", "createdAt", "__proto__"])("ignores legacy sort when explicit field %s is invalid", (sortBy) => {
    expect(parseReservationListParams({ sortBy, sort: "arrival" })).toMatchObject({ sortBy: "created", sortDir: "desc" });
    expect(parseReservationListParams({ sortBy, sort: "newest", preset: "today_departures" })).toMatchObject({ sortBy: "dates", sortDir: "asc" });
  });

  it("handles legacy overrides, explicit precedence, and repeated values", () => {
    expect(parseReservationListParams({ sort: "arrival" })).toMatchObject({ sortBy: "dates", sortDir: "asc" });
    expect(parseReservationListParams({ sort: "newest", preset: "today_arrivals" })).toMatchObject({ sortBy: "created", sortDir: "desc" });
    expect(parseReservationListParams({ sortBy: ["ROOMTYPE", "total"], sortDir: ["ASC", "desc"], sort: "newest" })).toMatchObject({ sortBy: "roomType", sortDir: "asc" });
    expect(parseReservationListParams({ preset: "in_house" })).toMatchObject({ sortBy: "created", sortDir: "desc" });
  });

  it.each(["asc", "desc"] as const)("toggles %s, resets pagination, and preserves all filters", (sortDir) => {
    const filters = parseReservationListParams({ page: "8", q: "Sari & Co", status: "ALL", depositStatus: "PENDING", reservationType: "OTA", roomTypeId: "12", checkIn: "2026-09-20", checkOut: "2026-09-25", preset: "today_arrivals", sortBy: "roomType", sortDir });
    const before = { ...filters };
    const query = new URL(buildSortHref(filters, "roomType"), "http://localhost").searchParams;
    expect(parseReservationListParams(Object.fromEntries(query))).toEqual({ ...filters, page: 1, sortDir: sortDir === "asc" ? "desc" : "asc" });
    expect(filters).toEqual(before);
    expect(query.has("sort")).toBe(false);
    const exported = new URLSearchParams(buildExportQuery(filters));
    expect(exported.has("page")).toBe(false);
    expect(exported.has("sort")).toBe(false);
    expect(parseReservationListParams(Object.fromEntries(exported))).toEqual({ ...filters, page: 1 });
    expect(parseReservationListParams(Object.fromEntries(new URL(buildPageHref(filters, 4), "http://localhost").searchParams))).toEqual({ ...filters, page: 4 });
  });

  it.each(["asc", "desc"] as const)("maps database fields with %s and an ascending ID tie-breaker", (sortDir) => {
    const expected = {
      reference: { reservationNo: sortDir }, type: { reservationType: sortDir },
      guest: { guest: { fullName: sortDir } }, room: { room: { number: sortDir } },
      roomType: { roomType: { name: sortDir } }, dates: { arrivalDate: sortDir },
      status: { status: sortDir }, created: { createdAt: sortDir },
    };
    for (const sortBy of RESERVATION_SORT_FIELDS) {
      expect(buildReservationOrderBy({ page: 1, sortBy, sortDir })).toEqual(
        sortBy === "total" || sortBy === "balance" ? [{ id: "asc" }] : [expected[sortBy], { id: "asc" }],
      );
    }
  });

  it("resolves optional sort fields for database ordering and links", () => {
    expect(buildReservationOrderBy({ page: 1 })).toEqual([{ createdAt: "desc" }, { id: "asc" }]);
    expect(buildReservationOrderBy({ page: 1, sort: "arrival" })).toEqual([{ arrivalDate: "asc" }, { id: "asc" }]);
    expect(buildReservationOrderBy({ page: 1, preset: "today_departures" })).toEqual([{ arrivalDate: "asc" }, { id: "asc" }]);
    expect(new URLSearchParams(buildExportQuery({ page: 2, sort: "arrival" })).get("sortBy")).toBe("dates");
  });
});

describe("buildReservationListWhere", () => {
  it.each([undefined, "ALL", "NO_SHOW"] as const)("keeps in-house strictly checked-in with status %s", (status) => {
    expect(buildReservationListWhere({ page: 1, preset: "in_house", status, checkIn: "2026-09-01", checkOut: "2026-09-02" }, now)).toEqual({ status: "CHECKED_IN" });
  });

  it("matches today's arrivals without constraining departure dates", () => {
    expect(buildReservationListWhere({ page: 1, preset: "today_arrivals" }, now)).toEqual({
      arrivalDate: today,
      status: { in: ["CONFIRMED", "CHECKED_IN"] },
    });
  });

  it("matches today's departures without constraining arrival dates", () => {
    expect(buildReservationListWhere({ page: 1, preset: "today_departures" }, now)).toEqual({
      departureDate: today,
      status: { in: ["CHECKED_IN", "CHECKED_OUT"] },
    });
  });

  it.each(["today_arrivals", "today_departures"] as const)("respects explicit status for %s", (preset) => {
    expect(buildReservationListWhere({ page: 1, preset, status: "NO_SHOW" }, now).status).toBe("NO_SHOW");
    expect(buildReservationListWhere({ page: 1, preset, status: "ALL" }, now)).not.toHaveProperty("status");
  });

  it("preserves custom ranges and active statuses without a preset", () => {
    expect(buildReservationListWhere({ page: 1, checkIn: "2026-09-20", checkOut: "2026-09-25" }, now)).toEqual({
      arrivalDate: { gte: new Date("2026-09-20T00:00:00.000Z") },
      departureDate: { lte: new Date("2026-09-25T00:00:00.000Z") },
      status: { in: ["CONFIRMED", "CHECKED_IN", "CHECKED_OUT"] },
    });
  });

  it("ignores custom ranges when a preset is active", () => {
    expect(buildReservationListWhere({ page: 1, preset: "today_arrivals", checkIn: "2026-09-01", checkOut: "2026-09-02" }, now)).toEqual(
      buildReservationListWhere({ page: 1, preset: "today_arrivals" }, now),
    );
  });

  it("uses the Jakarta day when UTC is still on the previous day", () => {
    expect(buildReservationListWhere({ page: 1, preset: "today_arrivals" }, new Date("2026-09-22T17:00:00.000Z")).arrivalDate).toEqual(today);
  });

  it("retains case-insensitive guest and reservation search", () => {
    expect(buildReservationListWhere({ page: 1, q: "Sari", preset: "today_departures" }, now).OR).toEqual([
      { reservationNo: { contains: "Sari", mode: "insensitive" } },
      { guest: { fullName: { contains: "Sari", mode: "insensitive" } } },
      { room: { number: { contains: "Sari", mode: "insensitive" } } },
    ]);
  });

  it("ignores invalid dates and keeps valid one-sided ranges", () => {
    expect(buildReservationListWhere({ page: 1, checkIn: "2026-02-30", checkOut: "2026-09-25", status: "ALL" })).toEqual({
      departureDate: { lte: new Date("2026-09-25T00:00:00.000Z") },
    });
    expect(buildReservationListWhere({ page: 1, checkIn: "2026-09-20", status: "ALL" })).toEqual({
      arrivalDate: { gte: new Date("2026-09-20T00:00:00.000Z") },
    });
  });
});

describe("reservation type and room type filters", () => {
  it.each(["INDIVIDUAL", "COMPANY", "GOVERNMENT", "OTA", "WALK_IN"] as const)("parses and filters %s", (reservationType) => {
    const filters = parseReservationListParams({ reservationType: reservationType.toLowerCase(), roomTypeId: "12", status: "ALL" });
    expect(filters.reservationType).toBe(reservationType);
    expect(filters.roomTypeId).toBe(12);
    expect(buildReservationListWhere(filters)).toEqual({ reservationType, roomTypeId: 12 });
  });

  it.each([undefined, "", "invalid", "CORPORATE", "REGULAR"])("ignores invalid reservation type %s", (reservationType) => {
    const filters = parseReservationListParams({ reservationType });
    expect(filters.reservationType).toBeUndefined();
    expect(buildReservationListWhere(filters)).not.toHaveProperty("reservationType");
    expect(buildExportQuery(filters)).not.toContain("reservationType");
  });

  it.each([undefined, "", "0", "-1", "1.5", "1abc", "1e2", "0x10", "+1", " 1 ", "NaN", "Infinity", "2147483648", "9007199254740991", "9007199254740992", "9".repeat(400)])("ignores invalid room type ID %s", (roomTypeId) => {
    const filters = parseReservationListParams({ roomTypeId });
    expect(filters.roomTypeId).toBeUndefined();
    expect(buildReservationListWhere(filters)).not.toHaveProperty("roomTypeId");
    expect(buildExportQuery(filters)).not.toContain("roomTypeId");
  });

  it.each(["1", "2147483647"])("accepts room type boundary %s", (roomTypeId) => {
    expect(parseReservationListParams({ roomTypeId }).roomTypeId).toBe(Number(roomTypeId));
  });

  it("uses first repeated parameters and canonical type precedence", () => {
    expect(parseReservationListParams({ reservationType: ["company", "OTA"], roomTypeId: ["2", "3"], type: "INDIVIDUAL" })).toMatchObject({ reservationType: "COMPANY", roomTypeId: 2 });
    expect(parseReservationListParams({ type: ["walk_in", "OTA"] }).reservationType).toBe("WALK_IN");
    expect(parseReservationListParams({ reservationType: "invalid", type: "OTA" }).reservationType).toBeUndefined();
    expect(parseReservationListParams({ reservationType: "", type: "OTA" }).reservationType).toBeUndefined();
  });

  it("preserves ALL without adding where conditions", () => {
    const filters = parseReservationListParams({ reservationType: "all", roomTypeId: "ALL", status: "ALL" });
    expect(filters).toMatchObject({ reservationType: "ALL", roomTypeId: "ALL" });
    expect(buildReservationListWhere(filters)).toEqual({});
    expect(new URLSearchParams(buildExportQuery(filters)).get("reservationType")).toBe("ALL");
    expect(new URLSearchParams(buildExportQuery(filters)).get("roomTypeId")).toBe("ALL");
  });

  it.each([undefined, "in_house", "today_arrivals", "today_departures"] as const)("combines and round-trips filters with preset %s", (preset) => {
    const filters = parseReservationListParams({ type: "COMPANY", roomTypeId: "12", q: "Sari & Co", status: "NO_SHOW", depositStatus: "COLLECTED", checkIn: "2026-09-20", checkOut: "2026-09-25", preset, sort: "arrival", page: "7" });
    const where = buildReservationListWhere(filters, now);
    expect(where).toEqual({ ...buildReservationListWhere({ ...filters, reservationType: undefined, roomTypeId: undefined }, now), reservationType: "COMPANY", roomTypeId: 12 });
    const query = new URLSearchParams(buildExportQuery(filters));
    expect(query.get("reservationType")).toBe("COMPANY");
    expect(query.get("roomTypeId")).toBe("12");
    expect(query.has("type")).toBe(false);
    expect(query.has("page")).toBe(false);
    expect(query.has("sort")).toBe(false);
    expect(buildReservationListWhere(parseReservationListParams(Object.fromEntries(query)), now)).toEqual(where);
    const pageQuery = new URL(buildPageHref(filters, 3), "http://localhost").searchParams;
    expect(pageQuery.get("page")).toBe("3");
    expect(pageQuery.get("sortBy")).toBe("dates");
    expect(pageQuery.get("sortDir")).toBe("asc");
    expect(buildReservationListWhere(parseReservationListParams(Object.fromEntries(pageQuery)), now)).toEqual(where);
  });
});

describe("reservation list deposit filters", () => {
  it.each(["COLLECTED", "PENDING"] as const)("accepts and filters %s independently of reservation status", (depositStatus) => {
    const filters = parseReservationListParams({ depositStatus });
    expect(filters.depositStatus).toBe(depositStatus);
    expect(buildReservationListWhere(filters)).toEqual({
      depositStatus,
      status: { in: ["CONFIRMED", "CHECKED_IN", "CHECKED_OUT"] },
    });
    expect(buildReservationListWhere({ ...filters, status: "ALL" })).toEqual({ depositStatus });
    expect(buildReservationListWhere({ ...filters, status: "NO_SHOW" })).toEqual({ depositStatus, status: "NO_SHOW" });
  });

  it.each([undefined, "", "invalid", "REFUNDED"])("ignores missing or invalid deposit status %s", (depositStatus) => {
    const filters = parseReservationListParams({ depositStatus });
    expect(filters.depositStatus).toBeUndefined();
    expect(buildReservationListWhere(filters)).not.toHaveProperty("depositStatus");
    expect(buildExportQuery(filters)).not.toContain("depositStatus");
  });

  it("accepts ALL without adding a deposit condition", () => {
    const filters = parseReservationListParams({ depositStatus: "ALL", status: "CONFIRMED" });
    expect(filters.depositStatus).toBe("ALL");
    expect(buildReservationListWhere(filters)).toEqual({ status: "CONFIRMED" });
  });

  it("normalizes and uses the first repeated deposit parameter", () => {
    expect(parseReservationListParams({ depositStatus: ["collected", "PENDING"] }).depositStatus).toBe("COLLECTED");
  });

  it.each(["COLLECTED", "PENDING"] as const)("combines %s with search, dates, status, sorting, and pagination", (depositStatus) => {
    const filters = parseReservationListParams({ depositStatus, q: "Sari", status: "CHECKED_OUT", checkIn: "2026-09-20", checkOut: "2026-09-25", sort: "arrival", page: "2" });
    expect(buildReservationListWhere(filters, now)).toEqual({
      ...buildReservationListWhere({ ...filters, depositStatus: undefined }, now),
      depositStatus,
    });
    const query = new URLSearchParams(buildExportQuery(filters));
    expect(query.get("depositStatus")).toBe(depositStatus);
    expect(buildReservationListWhere(parseReservationListParams(Object.fromEntries(query)), now)).toEqual(buildReservationListWhere(filters, now));
    const pageQuery = new URL(buildPageHref(filters, 3), "http://localhost").searchParams;
    expect(pageQuery.get("depositStatus")).toBe(depositStatus);
    expect(pageQuery.get("sortBy")).toBe("dates");
    expect(pageQuery.get("sortDir")).toBe("asc");
    expect(pageQuery.get("page")).toBe("3");
  });

  it.each(["in_house", "today_arrivals", "today_departures"] as const)("combines deposit filtering with %s without changing preset conditions", (preset) => {
    const filters = parseReservationListParams({ depositStatus: "PENDING", preset });
    expect(buildReservationListWhere(filters, now)).toEqual({
      ...buildReservationListWhere({ ...filters, depositStatus: undefined }, now),
      depositStatus: "PENDING",
    });
  });
});

describe("reservation list query parameters", () => {
  it.each([undefined, "in_house", "invalid"])("defaults %s to newest", (preset) => {
    expect(parseReservationListParams({ preset }).sort).toBe("newest");
  });

  it.each(["today_arrivals", "today_departures"])("defaults %s to arrival order", (preset) => {
    expect(parseReservationListParams({ preset }).sort).toBe("arrival");
    expect(parseReservationListParams({ preset, sort: "invalid" }).sort).toBe("arrival");
    expect(parseReservationListParams({ preset, sort: "newest" }).sort).toBe("newest");
  });

  it("parses valid sorts, repeated parameters, and invalid sorts safely", () => {
    expect(parseReservationListParams({ sort: "arrival" }).sort).toBe("arrival");
    expect(parseReservationListParams({ sort: ["newest", "arrival"] }).sort).toBe("newest");
    expect(parseReservationListParams({ sort: "invalid" }).sort).toBe("newest");
    expect(parseReservationListParams({ preset: "in_house" }).preset).toBe("in_house");
  });

  it("preserves explicit sort across pagination", () => {
    const href = buildPageHref(parseReservationListParams({ sort: "arrival" }), 2);
    expect(new URL(href, "http://localhost").searchParams.get("sortBy")).toBe("dates");
  });
  it.each([undefined, "", "0", "-2", "abc", "Infinity", "9".repeat(400)])("defaults invalid page %s to 1", (page) => {
    expect(parseReservationListParams({ page }).page).toBe(1);
  });

  it.each([["1", 1], ["3", 3], ["12", 12], ["2.5", 2], ["3abc", 3]] as const)("parses page %s using base-10 parseInt", (page, expected) => {
    expect(parseReservationListParams({ page }).page).toBe(expected);
  });

  it("uses the first repeated page parameter", () => {
    expect(parseReservationListParams({ page: ["2", "4"] }).page).toBe(2);
  });

  it("preserves every active filter when linking to another page", () => {
    const filters = parseReservationListParams({ q: "Sari & Co", status: "ALL", checkIn: "2026-09-20", checkOut: "2026-09-25", preset: "today_arrivals", page: "2" });
    expect(buildPageHref(filters, 3)).toBe("/app/fo/reservasi/list?q=Sari+%26+Co&status=ALL&checkIn=2026-09-20&checkOut=2026-09-25&preset=today_arrivals&sortBy=dates&sortDir=asc&page=3");
    expect(buildPageHref(parseReservationListParams({}), 1)).toBe("/app/fo/reservasi/list?sortBy=created&sortDir=desc&page=1");
  });

  it("omits page from export and leaves the matching records unchanged", () => {
    const filters = parseReservationListParams({ q: "Sari", status: "ALL", page: "7" });
    expect(buildExportQuery(filters)).toBe("q=Sari&status=ALL&sortBy=created&sortDir=desc");
    expect(buildReservationListWhere(filters)).toEqual(buildReservationListWhere({ ...filters, page: 1 }));
  });
  it("serializes all filters including the preset", () => {
    expect(buildExportQuery({ page: 2, q: "Sari & Co", status: "CHECKED_IN", checkIn: "2026-09-20", checkOut: "2026-09-25", preset: "today_arrivals" })).toBe(
      "q=Sari+%26+Co&status=CHECKED_IN&checkIn=2026-09-20&checkOut=2026-09-25&preset=today_arrivals&sortBy=dates&sortDir=asc",
    );
    expect(buildExportQuery({ page: 1 })).toBe("sortBy=created&sortDir=desc");
  });

  it("normalizes status and search and takes the first repeated parameter", () => {
    expect(parseReservationListParams({ q: [" Sari ", "other"], status: "checked_in", preset: ["today_departures", "today_arrivals"], checkIn: " 2026-09-20 " })).toEqual({
      page: 1, q: "Sari", status: "CHECKED_IN", preset: "today_departures", sort: "arrival", sortBy: "dates", sortDir: "asc", checkIn: "2026-09-20", checkOut: undefined,
    });
  });

  it("falls back safely for unknown presets and statuses", () => {
    const filters = parseReservationListParams({ status: "invalid", preset: "invalid", checkIn: "2026-09-20" });
    expect(filters.status).toBe("");
    expect(filters.preset).toBeUndefined();
    expect(buildReservationListWhere(filters).arrivalDate).toEqual({ gte: new Date("2026-09-20T00:00:00.000Z") });
  });

  it.each(["today_arrivals", "today_departures"] as const)("round-trips export filters for %s", (preset) => {
    const filters = { page: 3, q: "Sari", preset, status: "ALL" as const };
    const parsed = parseReservationListParams(Object.fromEntries(new URLSearchParams(buildExportQuery(filters))));
    expect(buildReservationListWhere(parsed, now)).toEqual(buildReservationListWhere(filters, now));
  });
});
