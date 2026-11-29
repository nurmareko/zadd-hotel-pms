import type { HotelSettings, Prisma } from "@prisma/client";

import { flatReservationNightSummaryTotal } from "@/lib/flat-reservation-night-total";
import { roundedFolioBalance } from "@/lib/folio-balance-display";
import { computeFolioTotals } from "@/lib/folio-totals";
import { prisma } from "@/lib/prisma";

import type { ReservationListFilters } from "./query";

// Rank all matches before pagination so page boundaries and CSV order agree.
export async function computedReservationIds(
  where: Prisma.ReservationWhereInput,
  filters: ReservationListFilters,
  settings: HotelSettings,
): Promise<number[] | undefined> {
  if (filters.sortBy !== "total" && filters.sortBy !== "balance") return undefined;

  const candidates = await prisma.reservation.findMany({
    where,
    select: {
      id: true,
      arrivalDate: true,
      departureDate: true,
      rateAmount: true,
      folio: {
        include: { lineItems: { include: { article: true } }, payments: true },
      },
    },
  });
  const summaries = filters.sortBy === "total" && candidates.length
    ? await prisma.reservationNight.groupBy({
        by: ["reservationId"],
        where: { reservationId: { in: candidates.map(({ id }) => id) } },
        _count: { _all: true },
        _sum: { rateAmount: true },
        _min: { date: true },
        _max: { date: true },
      })
    : [];
  const byId = new Map(summaries.map((summary) => [summary.reservationId, summary]));
  const ranked = candidates.map((reservation) => {
    const summary = byId.get(reservation.id);
    const value = filters.sortBy === "total"
      ? Number(flatReservationNightSummaryTotal({
          ...reservation,
          summary: summary ? {
            count: summary._count._all,
            total: summary._sum.rateAmount,
            firstDate: summary._min.date,
            lastDate: summary._max.date,
          } : undefined,
        }).toString())
      : reservation.folio
        ? roundedFolioBalance(computeFolioTotals(
            reservation.folio.lineItems, reservation.folio.payments, settings,
          ).balance)
        : null;
    return { id: reservation.id, value };
  });
  ranked.sort((a, b) => {
    // Missing folios display a dash, not zero; keep them last in both directions.
    if (a.value === null) return b.value === null ? a.id - b.id : 1;
    if (b.value === null) return -1;
    return (a.value - b.value) * (filters.sortDir === "asc" ? 1 : -1) || a.id - b.id;
  });
  return ranked.map(({ id }) => id);
}

export function orderByReservationIds<T extends { id: number }>(rows: T[], ids: number[]): T[] {
  const positions = new Map(ids.map((id, index) => [id, index]));
  return rows.sort((a, b) => positions.get(a.id)! - positions.get(b.id)!);
}
