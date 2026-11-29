import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { ReservationFilters } from "./reservation-filters";
import { ReservationTable } from "./reservation-table";
import type { ReservationListFilters, ReservationSortField } from "./query";

const fields: ReservationSortField[] = [
  "reference", "type", "guest", "room", "roomType", "dates", "total", "balance", "status", "created",
];

function renderFilters(filters: ReservationListFilters) {
  return renderToStaticMarkup(createElement(ReservationFilters, {
    filters, resultCount: 0, roomTypes: [],
  }));
}

function renderTable(filters: ReservationListFilters) {
  return renderToStaticMarkup(createElement(ReservationTable, {
    filters,
    groups: [{ dateKey: "2026-11-29", arrivalDate: new Date("2026-11-29"), rows: [] }],
    groupByArrival: false,
  }));
}

describe("reservation sorting UI", () => {
  for (const sortBy of fields) {
    for (const sortDir of ["asc", "desc"] as const) {
      it(`reflects and submits ${sortBy} ${sortDir} canonically`, () => {
        const html = renderFilters({ page: 3, q: "Guest", sortBy, sortDir });
        expect(html).toContain(`value="${sortBy}:${sortDir}" selected=""`);
        expect(html).toContain(`name="sortBy" value="${sortBy}"`);
        expect(html).toContain(`name="sortDir" value="${sortDir}"`);
        expect(html).not.toContain('name="sort"');
        expect(html).toContain('name="page" value="1"');
        const quickLinks = html.match(/href="[^"]+"/g)!.slice(0, 4);
        for (const link of quickLinks) {
          expect(link).toContain(`sortBy=${sortBy}&amp;sortDir=${sortDir}`);
          expect(link).toContain("q=Guest");
        }
      });
    }
  }

  it.each([
    ["arrival", "dates", "asc"],
    ["newest", "created", "desc"],
  ] as const)("canonicalizes legacy %s form submissions", (sort, field, direction) => {
    const html = renderFilters({ page: 1, sort });
    expect(html).toContain(`name="sortBy" value="${field}"`);
    expect(html).toContain(`name="sortDir" value="${direction}"`);
    expect(html).not.toContain('name="sort"');
  });

  it.each(["total", "balance"] as const)("defaults %s to descending consistently", (sortBy) => {
    expect(renderFilters({ page: 1, sortBy })).toContain(`value="${sortBy}:desc" selected=""`);
    expect(renderTable({ page: 1, sortBy })).toContain('aria-sort="descending"');
  });

  it("reflects arrival preset defaults without legacy sort parameters", () => {
    const filters = { page: 1, preset: "today_arrivals" as const };
    expect(renderFilters(filters)).toContain('value="dates:asc" selected=""');
    expect(renderTable(filters)).toContain('aria-sort="ascending"');
  });

  it.each(["asc", "desc"] as const)("renders nine sortable headers with %s active semantics", (sortDir) => {
    const html = renderTable({ page: 4, q: "Guest", sortBy: "total", sortDir });
    expect(html.match(/scope="col"/g)).toHaveLength(9);
    expect(html.match(/aria-sort=/g)).toHaveLength(1);
    expect(html).toContain(`aria-sort="${sortDir === "asc" ? "ascending" : "descending"}"`);
    expect(html).toMatch(/text-right[^>]+aria-sort=/);
    for (const field of fields.filter((field) => field !== "created")) {
      expect(html).toContain(`sortBy=${field}`);
    }
    expect(html).toContain(`sortBy=total&amp;sortDir=${sortDir === "asc" ? "desc" : "asc"}`);
    expect(html).not.toContain("page=4");
    expect(html).not.toContain("most recently created first");
  });
});
