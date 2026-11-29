import { flatReservationNightSummaryTotal } from "@/lib/flat-reservation-night-total";
import { computeFolioTotals } from "@/lib/folio-totals";
import { roundedFolioBalance } from "@/lib/folio-balance-display";
import { formatISODate } from "@/lib/format";
import { prisma } from "@/lib/prisma";

import { buildReservationListWhere, buildReservationOrderBy, parseReservationListParams } from "./query";
import { computedReservationIds, orderByReservationIds } from "./computed-sort";
import { ReservationFilters } from "./reservation-filters";
import { ReservationPagination } from "./reservation-pagination";
import { ReservationTable, type ReservationGroup } from "./reservation-table";

export const dynamic = "force-dynamic";

const PAGE_SIZE = 50;

export default async function ReservationListPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const filters = parseReservationListParams(await searchParams);
  const where = buildReservationListWhere(filters);

  const totalCount = await prisma.reservation.count({ where });
  const totalPages = Math.max(1, Math.ceil(totalCount / PAGE_SIZE));
  const currentPage = Math.min(Math.max(1, filters.page), totalPages);
  const settings = await prisma.hotelSettings.findUniqueOrThrow({ where: { id: 1 } });
  const sortedIds = await computedReservationIds(where, filters, settings);
  const pageIds = sortedIds?.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);
  const [reservations, roomTypes] = await Promise.all([
    prisma.reservation.findMany({
      where: pageIds ? { AND: [where, { id: { in: pageIds } }] } : where,
      skip: pageIds ? 0 : (currentPage - 1) * PAGE_SIZE,
      take: PAGE_SIZE,
      select: {
        id: true,
        reservationNo: true,
                reservationType: true,
                roomType: { select: { id: true, code: true, name: true } },
        arrivalDate: true,
        departureDate: true,
        createdAt: true,
        adults: true,
        children: true,
        status: true,
        depositStatus: true,
        rateAmount: true,
        groupBookingId: true,
        guest: { select: { fullName: true } },
        room: { select: { number: true } },
        folio: {
          include: {
            lineItems: { include: { article: true } },
            payments: true,
          },
        },
      },
      orderBy: buildReservationOrderBy(filters),
    }),

        prisma.roomType.findMany({
          select: { id: true, code: true, name: true },
          orderBy: { name: "asc" },
        }),
  ]);
  if (pageIds) orderByReservationIds(reservations, pageIds);
  const groupByArrival = filters.sortBy === "dates" && filters.sortDir === "asc";
  const reservationIds = reservations.map((reservation) => reservation.id);
  const nightlyTotals = reservationIds.length
    ? await prisma.reservationNight.groupBy({
        by: ["reservationId"],
        where: { reservationId: { in: reservationIds } },
        _count: { _all: true },
        _sum: { rateAmount: true },
        _min: { date: true },
        _max: { date: true },
      })
    : [];
  const nightlyTotalByReservationId = new Map(
    nightlyTotals.map((total) => [total.reservationId, total]),
  );
  const groupBookingIds = Array.from(
    new Set(
      reservations.flatMap((reservation) =>
        reservation.groupBookingId ? [reservation.groupBookingId] : [],
      ),
    ),
  );
  const groupCounts = groupBookingIds.length
    ? await prisma.reservation.groupBy({
        by: ["groupBookingId"],
        where: { groupBookingId: { in: groupBookingIds } },
        _count: { _all: true },
      })
    : [];
  const groupCountById = new Map(
    groupCounts.flatMap((group) =>
      group.groupBookingId
        ? [[group.groupBookingId, group._count._all] as const]
        : [],
    ),
  );

  // Only arrival-sorted results have date groups; newest-first keeps one flat group.
  const groups: ReservationGroup[] = [];
  let currentGroup: ReservationGroup | undefined;

  for (const reservation of reservations) {
    const nightlySummary = nightlyTotalByReservationId.get(reservation.id);
    const total = Number(
      flatReservationNightSummaryTotal({
        arrivalDate: reservation.arrivalDate,
        departureDate: reservation.departureDate,
        rateAmount: reservation.rateAmount,
        summary: nightlySummary
          ? {
              count: nightlySummary._count._all,
              total: nightlySummary._sum.rateAmount,
              firstDate: nightlySummary._min.date,
              lastDate: nightlySummary._max.date,
            }
          : undefined,
      }).toString(),
    );
    const outstanding = reservation.folio
      ? roundedFolioBalance(
          computeFolioTotals(
            reservation.folio.lineItems,
            reservation.folio.payments,
            settings,
          ).balance,
        )
      : null;

    const dateKey = groupByArrival ? formatISODate(reservation.arrivalDate) : "all";

    if (!currentGroup || currentGroup.dateKey !== dateKey) {
      currentGroup = {
        dateKey,
        arrivalDate: reservation.arrivalDate,
        rows: [],
      };
      groups.push(currentGroup);
    }

    currentGroup.rows.push({
      id: reservation.id,
      reservationNo: reservation.reservationNo,
            reservationType: reservation.reservationType,
            roomTypeCode: reservation.roomType.code,
            roomTypeName: reservation.roomType.name,
      guestName: reservation.guest.fullName,
      arrivalDate: reservation.arrivalDate,
      departureDate: reservation.departureDate,
      createdAt: reservation.createdAt,
      adults: reservation.adults,
      children: reservation.children,
      roomNumber: reservation.room?.number ?? null,
      status: reservation.status,
      depositStatus: reservation.depositStatus,
      total,
      outstanding,
      groupBookingId: reservation.groupBookingId,
      groupRoomCount: reservation.groupBookingId
        ? (groupCountById.get(reservation.groupBookingId) ?? 1)
        : null,
    });
  }

  return (
    <section className="animate-in fade-in overflow-hidden rounded-lg border border-slate-200 bg-white shadow-sm duration-300">
      <ReservationFilters
        filters={filters}
        resultCount={totalCount}
                roomTypes={roomTypes}
      />
      <ReservationTable groups={groups} groupByArrival={groupByArrival} filters={filters} sortBy={filters.sortBy} sortDir={filters.sortDir} />
      <ReservationPagination
        filters={filters}
        currentPage={currentPage}
        totalPages={totalPages}
        totalCount={totalCount}
        fromRow={(currentPage - 1) * PAGE_SIZE + 1}
        toRow={Math.min(currentPage * PAGE_SIZE, totalCount)}
      />
    </section>
  );
}
