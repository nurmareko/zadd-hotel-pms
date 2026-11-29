"use client";

import type { ReservationStatus } from "@prisma/client";
import { Download, RotateCcw, Search } from "lucide-react";
import Link from "next/link";
import { useState } from "react";

import { Button, buttonVariants } from "@/components/ui/button";

import {
  buildExportQuery,
  type ReservationListFilters,
  type ReservationListPreset,
  type ReservationSortField,

} from "./query";

const presetOptions: Array<{ value?: ReservationListPreset; label: string }> = [
  { label: "All" },
  { value: "in_house", label: "In-House" },
  { value: "today_arrivals", label: "Today's Arrivals" },
  { value: "today_departures", label: "Today's Departures" },
];

type ReservationFiltersProps = {
  filters: ReservationListFilters;
  resultCount: number;
    roomTypes: Array<{ id: number; code: string; name: string }>;
};


const statusOptions: Array<{ value: ReservationStatus; label: string }> = [
  { value: "CONFIRMED", label: "Confirmed" },
  { value: "CHECKED_IN", label: "Checked In" },
  { value: "CHECKED_OUT", label: "Checked Out" },
  { value: "CANCELLED", label: "Cancelled" },
  { value: "NO_SHOW", label: "No-show" },
];

const fieldClass =
  "h-11 desktop:h-10 w-full rounded-md border border-slate-300 bg-white px-3 text-sm text-slate-900 placeholder-slate-400 outline-none focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500 disabled:cursor-not-allowed disabled:bg-slate-50 disabled:text-slate-400 transition-colors";

const sortFields: Array<{ field: ReservationSortField; label: string }> = [
  { field: "reference", label: "Reference" },
  { field: "type", label: "Reservation Type" },
  { field: "guest", label: "Guest Name" },
  { field: "room", label: "Room" },
  { field: "roomType", label: "Room Type" },
  { field: "dates", label: "Check-in Date" },
  { field: "total", label: "Total" },
  { field: "balance", label: "Balance Due" },
  { field: "status", label: "Status" },
  { field: "created", label: "Created Date" },
];
const sortOptions = sortFields.flatMap(({ field, label }) =>
  (["asc", "desc"] as const).map((direction) => ({
    field,
    direction,
    value: `${field}:${direction}`,
    label: `${label} — ${direction === "asc" ? "Ascending" : "Descending"}`,
  })),
);

function SortSelector({ sortBy, sortDir }: {
  sortBy: ReservationSortField;
  sortDir: NonNullable<ReservationListFilters["sortDir"]>;
}) {
  const [value, setValue] = useState(`${sortBy}:${sortDir}`);
  const selected = sortOptions.find((option) => option.value === value)!;
  return (
    <>
      <input type="hidden" name="sortBy" value={selected.field} />
      <input type="hidden" name="sortDir" value={selected.direction} />
      <select
        id="filter-sort"
        aria-label="Sort reservations"
        value={value}
        onChange={(event) => setValue(event.currentTarget.value)}
        className={fieldClass}
      >
        {sortOptions.map((option) => (
          <option key={option.value} value={option.value}>{option.label}</option>
        ))}
      </select>
    </>
  );
}

export function ReservationFilters({
  filters,
  resultCount,
  roomTypes,
}: ReservationFiltersProps) {
  const legacyArrival = filters.sort === "arrival" || (!filters.sort && (filters.preset === "today_arrivals" || filters.preset === "today_departures"));
  const sortBy = filters.sortBy ?? (legacyArrival ? "dates" : "created");
  const sortDir = filters.sortDir ?? (["created", "total", "balance"].includes(sortBy) ? "desc" : "asc");
  const hasActiveFilters =
    (filters.reservationType && filters.reservationType !== "ALL") || (filters.roomTypeId && filters.roomTypeId !== "ALL") || filters.q || filters.status || (filters.depositStatus && filters.depositStatus !== "ALL") || filters.checkIn || filters.checkOut || filters.preset || sortBy !== "created" || sortDir !== "desc";
  const exportQuery = buildExportQuery(filters);
  const exportHref = `/app/fo/reservasi/export${exportQuery ? `?${exportQuery}` : ""}`;

  return (
    <form
      action="/app/fo/reservasi/list"
      method="get"
      key={`${exportQuery}&sortBy=${sortBy}&sortDir=${sortDir}`}
      className="desktop:sticky top-0 z-20 flex flex-col gap-4 border-b border-slate-200 bg-white p-4 md:p-5"
    >
      <nav aria-label="Reservation quick filters" className="flex w-full flex-wrap gap-2">
        {presetOptions.map((option) => {
          const query = new URLSearchParams(buildExportQuery({ page: 1, q: filters.q, reservationType: filters.reservationType, roomTypeId: filters.roomTypeId, preset: option.value }));
          query.set("sortBy", sortBy);
          query.set("sortDir", sortDir);
          const active = filters.preset === option.value;
          return (
            <Link
              key={option.value ?? "all"}
              href={`/app/fo/reservasi/list?${query.toString()}`}
              aria-current={active ? "page" : undefined}
              className={`inline-flex min-h-11 desktop:min-h-9 items-center rounded-md border px-3 py-2 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 focus-visible:ring-offset-2 ${active ? "border-emerald-300 bg-emerald-50 font-medium text-emerald-800" : "border-slate-300 bg-white text-slate-600 hover:bg-slate-50"}`}
            >
              {option.label}
            </Link>
          );
        })}
      </nav>
      <input type="hidden" name="page" value="1" />
      {filters.preset ? <input type="hidden" name="preset" value={filters.preset} /> : null}
      <div className="grid w-full grid-cols-1 items-end gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <div className="min-w-0 sm:col-span-2">
          <label htmlFor="filter-search" className="mb-1.5 block text-xs font-medium text-slate-600">
            Search reservations
          </label>
          <div className="relative">
            <Search
              aria-hidden="true"
              className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400"
            />
            <input
              id="filter-search"
              type="search"
              name="q"

              defaultValue={filters.q}
              placeholder="Reservation number, guest name, or room"
              className="h-11 desktop:h-10 w-full rounded-md border border-slate-300 bg-white pl-9 pr-3 text-sm text-slate-900 placeholder:text-slate-400 outline-none focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500 transition-colors"
            />
          </div>
        </div>

        <div className="min-w-0">
          <label htmlFor="filter-status" className="mb-1.5 block text-xs font-medium text-slate-600">
            Status
          </label>
          <select
            id="filter-status"
            name="status"
            aria-label="Reservation status"
            defaultValue={filters.preset === "in_house" ? "CHECKED_IN" : filters.status ?? ""}
            disabled={filters.preset === "in_house"}
            className={fieldClass}
          >
            <option value="">Active</option>
            <option value="ALL">All Statuses</option>
            {statusOptions.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </div>

        <div className="min-w-0">
          <label htmlFor="filter-deposit-status" className="mb-1.5 block text-xs font-medium text-slate-600">
            Deposit Status
          </label>
          <select
            id="filter-deposit-status"
            name="depositStatus"
            defaultValue={filters.depositStatus ?? "ALL"}
            className={fieldClass}
          >
            <option value="ALL">All Deposit Statuses</option>
            <option value="COLLECTED">Guaranteed (Collected)</option>
            <option value="PENDING">Tentative (Pending)</option>
          </select>
        </div>

        <div className="min-w-0">
          <label htmlFor="filter-reservation-type" className="mb-1.5 block text-xs font-medium text-slate-600">
            Reservation Type
          </label>
          <select
            id="filter-reservation-type"
            name="reservationType"
            defaultValue={filters.reservationType ?? "ALL"}
            onChange={(event) => event.currentTarget.form?.requestSubmit()}
            className={fieldClass}
          >
            <option value="ALL">All Reservation Types</option>
            <option value="INDIVIDUAL">Individual</option>
            <option value="COMPANY">Corporate</option>
            <option value="GOVERNMENT">Government</option>
            <option value="OTA">OTA</option>
            <option value="WALK_IN">Walk-in</option>
          </select>
        </div>

        <div className="min-w-0">
          <label htmlFor="filter-room-type" className="mb-1.5 block text-xs font-medium text-slate-600">
            Room Type
          </label>
          <select
            id="filter-room-type"
            name="roomTypeId"
            defaultValue={filters.roomTypeId ?? "ALL"}
            onChange={(event) => event.currentTarget.form?.requestSubmit()}
            className={fieldClass}
          >
            <option value="ALL">All Room Types</option>
            {roomTypes.map((roomType) => (
              <option key={roomType.id} value={roomType.id}>{roomType.name}</option>
            ))}
          </select>
        </div>

        <div className="min-w-0">
          <label htmlFor="filter-sort" className="mb-1.5 block text-xs font-medium text-slate-600">
            Sort by
          </label>
          <SortSelector key={`${sortBy}:${sortDir}`} sortBy={sortBy} sortDir={sortDir} />
        </div>

        <div className="min-w-0">
          <label
            htmlFor="filter-check-in"
            className="mb-1.5 block text-xs font-medium text-slate-600"
          >
            Check-in
          </label>
          <input
            id="filter-check-in"
            type="date"
            name="checkIn"
            disabled={Boolean(filters.preset)}
            defaultValue={filters.preset ? "" : filters.checkIn ?? ""}
            className={fieldClass}
          />
        </div>

        <div className="min-w-0">
          <label
            htmlFor="filter-check-out"
            className="mb-1.5 block text-xs font-medium text-slate-600"
          >
            Check-out
          </label>
          <input
            id="filter-check-out"
            type="date"
            name="checkOut"
            disabled={Boolean(filters.preset)}
            defaultValue={filters.preset ? "" : filters.checkOut ?? ""}
            className={fieldClass}
          />
        </div>

        {filters.preset ? (
          <p className="text-xs text-slate-600 sm:col-span-2">
            Select All to use a custom date range.
          </p>
        ) : null}
      </div>
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 w-full border-t border-slate-100 pt-3">
        <div className="flex items-center gap-2">
          <Button type="submit">Search</Button>
          {hasActiveFilters ? (
            <Link
              href="/app/fo/reservasi/list"
              aria-label="Reset all filters"
              className={buttonVariants({ variant: "ghost" })}
            >
              <RotateCcw aria-hidden="true" className="mr-1 h-3.5 w-3.5" />
              Reset
            </Link>
          ) : null}
        </div>
        <div className="flex items-center justify-between sm:justify-end gap-3 w-full sm:w-auto">
          <span className="whitespace-nowrap text-sm font-medium tabular-nums text-slate-600">
            {resultCount} reservations
          </span>
          <Link
            href={exportHref}
            download
            prefetch={false}
            className={buttonVariants({ variant: "outline" })}
          >
            <Download aria-hidden="true" className="mr-1 h-4 w-4" />
            Export CSV
          </Link>
        </div>
      </div>
    </form>
  );
}
