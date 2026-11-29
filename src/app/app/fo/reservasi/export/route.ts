import type { ReservationStatus, ReservationType } from "@prisma/client";

import { auth } from "@/auth";
import type { AppRole } from "@/auth.config";
import { can } from "@/lib/permissions";
import { createStreamingCsvResponse, formatCsvChunk, type CsvColumn } from "@/lib/csv";
import { hotelTodayISO } from "@/lib/date-only";
import { flatReservationNightSummaryTotal } from "@/lib/flat-reservation-night-total";
import { roundedFolioBalance } from "@/lib/folio-balance-display";
import { computeFolioTotals } from "@/lib/folio-totals";
import { formatISODate } from "@/lib/format";
import { prisma } from "@/lib/prisma";

import { buildReservationListWhere, buildReservationOrderBy, parseReservationListParams } from "../(views)/list/query";
import { computedReservationIds, orderByReservationIds } from "../(views)/list/computed-sort";

export const dynamic = "force-dynamic";

const BATCH_SIZE = 100;

const STATUS_LABELS: Record<ReservationStatus, string> = {
  CONFIRMED: "Confirmed",
  CHECKED_IN: "Checked In",
  CHECKED_OUT: "Checked Out",
  CANCELLED: "Cancelled",
  NO_SHOW: "No-show",
};

const RESERVATION_TYPE_LABELS: Record<ReservationType, string> = {
  INDIVIDUAL: "Individual",
  COMPANY: "Corporate",
  GOVERNMENT: "Government",
  OTA: "OTA",
  WALK_IN: "Walk-in",
};

type ReservationCsvRow = {
  reservationNo: string;
  guestName: string;
  phone: string | null;
  email: string | null;
  status: ReservationStatus;
  reservationType: ReservationType;
  roomNumber: string | null;
  roomTypeName: string;
  guests: string;
  arrivalDate: Date;
  departureDate: Date;
  createdAt: Date;
  total: number;
  outstanding: number | null;
  groupLabel: string | null;
};

function guestCountLabel(adults: number, children: number): string {
  return children > 0
    ? `${adults} adults, ${children} children`
    : `${adults} adults`;
}

const CSV_COLUMNS: CsvColumn<ReservationCsvRow>[] = [
  { header: "Reservation Number", accessor: (row) => row.reservationNo },
  { header: "Guest Name", accessor: (row) => row.guestName },
  { header: "Phone Number", accessor: (row) => row.phone },
  { header: "Email", accessor: (row) => row.email },
  { header: "Status", accessor: (row) => STATUS_LABELS[row.status] },
  { header: "Room", accessor: (row) => row.roomNumber },
  { header: "Room Type", accessor: (row) => row.roomTypeName },
  { header: "Guest", accessor: (row) => row.guests },
  { header: "Check-in", accessor: (row) => formatISODate(row.arrivalDate) },
  { header: "Check-out", accessor: (row) => formatISODate(row.departureDate) },
  { header: "Created", accessor: (row) => row.createdAt },
  { header: "Total (Rp)", accessor: (row) => row.total },
  { header: "Balance (Rp)", accessor: (row) => row.outstanding },
  { header: "Group", accessor: (row) => row.groupLabel },
  { header: "Reservation Type", accessor: (row) => RESERVATION_TYPE_LABELS[row.reservationType] },
];

export async function GET(req: Request) {
  const session = await auth();

  if (!session?.user) {
    return new Response("Unauthorized", { status: 401 });
  }

  if (!can(session.user.role as AppRole, "reservations:read")) {
    return new Response("Forbidden", { status: 403 });
  }

  const searchParams = new URL(req.url).searchParams;
  const filters = parseReservationListParams(
    Object.fromEntries(
      Array.from(new Set(searchParams.keys()), (key) => [key, searchParams.getAll(key)]),
    ),
  );
  const where = buildReservationListWhere(filters);

  return createStreamingCsvResponse({
    filename: `reservasi-${hotelTodayISO()}.csv`,
    columns: CSV_COLUMNS,
    streamRows: async (enqueue) => {
      const settings = await prisma.hotelSettings.findUniqueOrThrow({ where: { id: 1 } });
      const sortedIds = await computedReservationIds(where, filters, settings);
      let offset = 0;
      let cursorId: number | undefined;

      while (true) {
        const batchIds = sortedIds?.slice(offset, offset + BATCH_SIZE);
        if (batchIds?.length === 0) break;
        const reservations = await prisma.reservation.findMany({
          where: batchIds ? { AND: [where, { id: { in: batchIds } }] } : where,
          take: BATCH_SIZE,
          ...(!batchIds && cursorId ? { skip: 1, cursor: { id: cursorId } } : {}),
          select: {
            id: true,
            reservationNo: true,
            reservationType: true,
            status: true,
            adults: true,
            children: true,
            arrivalDate: true,
            departureDate: true,
            createdAt: true,
            rateAmount: true,
            groupBookingId: true,
            guest: { select: { fullName: true, phone: true, email: true } },
            room: { select: { number: true } },
            roomType: { select: { name: true } },
            folio: {
              include: {
                lineItems: { include: { article: true } },
                payments: true,
              },
            },
          },
          orderBy: buildReservationOrderBy(filters),
        });
        if (batchIds) orderByReservationIds(reservations, batchIds);
        if (reservations.length === 0 && !batchIds) break;

        const reservationIds = reservations.map((reservation) => reservation.id);
        const groupBookingIds = Array.from(
          new Set(
            reservations.flatMap((reservation) =>
              reservation.groupBookingId ? [reservation.groupBookingId] : [],
            ),
          ),
        );
        const [nightlyTotals, groupCounts] = await Promise.all([
          reservationIds.length
            ? prisma.reservationNight.groupBy({
                by: ["reservationId"],
                where: { reservationId: { in: reservationIds } },
                _count: { _all: true },
                _sum: { rateAmount: true },
                _min: { date: true },
                _max: { date: true },
              })
            : [],
          groupBookingIds.length
            ? prisma.reservation.groupBy({
                by: ["groupBookingId"],
                where: { groupBookingId: { in: groupBookingIds } },
                _count: { _all: true },
              })
            : [],
        ]);
        const nightlyTotalByReservationId = new Map(
          nightlyTotals.map((total) => [total.reservationId, total]),
        );
        const groupCountById = new Map(
          groupCounts.flatMap((group) =>
            group.groupBookingId
              ? [[group.groupBookingId, group._count._all] as const]
              : [],
          ),
        );

        const rows: ReservationCsvRow[] = reservations.map((reservation) => {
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
          const groupLabel = reservation.groupBookingId
            ? `${reservation.groupBookingId} (${groupCountById.get(reservation.groupBookingId) ?? 1} rooms)`
            : null;

          return {
            reservationNo: reservation.reservationNo,
            guestName: reservation.guest.fullName,
            phone: reservation.guest.phone,
            email: reservation.guest.email,
            status: reservation.status,
            reservationType: reservation.reservationType,
            roomNumber: reservation.room?.number ?? null,
            roomTypeName: reservation.roomType.name,
            guests: guestCountLabel(reservation.adults, reservation.children),
            arrivalDate: reservation.arrivalDate,
            departureDate: reservation.departureDate,
            createdAt: reservation.createdAt,
            total,
            outstanding,
            groupLabel,
          };
        });

        enqueue(formatCsvChunk(CSV_COLUMNS, rows));
        if (batchIds) {
          offset += BATCH_SIZE;
        } else {
          if (reservations.length < BATCH_SIZE) break;
          cursorId = reservations[reservations.length - 1].id;
        }
      }
    },
  });
}
