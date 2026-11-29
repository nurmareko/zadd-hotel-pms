"use server";

import {
  ArrangementType,
  Prisma,
  ReservationStatus,
  ReservationUsageType,
  RoomStatus,
} from "@prisma/client";
import { randomUUID } from "crypto";
import { formatISO } from "date-fns";
import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { unstable_rethrow } from "next/navigation";
import type { Session } from "next-auth";
import { z } from "zod";

import { auth } from "@/auth";
import { collectAdvanceReservationDeposit } from "@/lib/check-in/actions";
import { cancelReservation } from "@/lib/reservations/actions";

export { cancelReservation };
import { logActivity } from "@/lib/activity-log";
import { getMealPlanPrices, MEAL_ARTICLE_CODES } from "@/lib/arrangement-inclusions";
import {
  dateOnlyBoundary,
  hotelTodayDateOnly,
  hotelTodayISO,
} from "@/lib/date-only";
import {
  PricingResolutionError,
  resolveNightlySchedule,
} from "@/lib/pricing-resolver";
import {
  applyReservationNightRateOverride,
  createReservationNightMealSnapshot,
  createReservationNightSchedule,
} from "@/lib/reservation-night-schedule";
import {
  FO_RESERVASI_VIEW_COOKIE,
  FO_RESERVASI_VIEW_PATHS,
  type FoReservasiView,
  parseFoReservasiView,
} from "@/lib/nav-preferences";
import { prisma, TRANSACTION_OPTIONS } from "@/lib/prisma";
import { validateRoomTypeCapacity } from "@/lib/reservation-capacity";
import { computeDailyRoomTypeCapacity } from "@/lib/reservation-capacity-logic";
import { getActiveRoomBlocks } from "@/lib/room-blocks/queries";
import { roomBlockedMessage } from "@/lib/room-blocks/overlap";
import {
  createPendingReservationStayFees,
  ReservationStayFeeError,
} from "@/lib/reservation-stay-fees";
import {
  reservationAuthorizationFailure,
  reservationFailure,
  unexpectedReservationFailure,
  type ReservationActionField,
  type ReservationFailure,
} from "./reservation-errors";
import {
  OptionalCustomRateSchema,
  OptionalCustomMealUnitPriceSchema,
  createEditReservationSchema,
  createUnifiedReservationSchema,
  type EditReservationValues,
  type UnifiedReservationValues,
  reservationCapacityError,
} from "./schema";

type CreationFailure = Omit<ReservationFailure, "field"> & {
  field?: ReservationActionField | "advanceDepositAmount";
};

type ReservationQuoteResult =
  | {
      ok: true;
      roomTotal: string;
      inclusionTotal: string;
      reservationTotal: string;
      deposits: string[];
      standardFirstNightRates: number[];
      availableRoomsByRoomTypeId: Record<number, number>;
      inclusionRooms: Array<{
        pax: number;
        nights: number;
        unitPrice: string;
        total: string;
      }>;
    }
  | ReservationFailure;

const ReservationQuoteSchema = z
  .object({
    rooms: z
      .array(
        z.object({
          customRate: OptionalCustomRateSchema,
          roomTypeId: z.coerce.number().int().positive(),
          adults: z.coerce.number().int().min(1),
          children: z.coerce.number().int().min(0),
        }),
      )
      .min(1)
      .max(20),
    arrangementType: z.nativeEnum(ArrangementType),
    customMealUnitPrice: OptionalCustomMealUnitPriceSchema,
    arrivalDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    departureDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  })
  .superRefine((value, context) => {
    const arrival = Date.parse(`${value.arrivalDate}T00:00:00.000Z`);
    const departure = Date.parse(`${value.departureDate}T00:00:00.000Z`);
    const nights = (departure - arrival) / 86_400_000;

    if (!Number.isFinite(nights) || nights < 1 || nights > 366) {
      context.addIssue({
        code: "custom",
        path: ["departureDate"],
        message: "The estimate period must be between 1 and 366 nights.",
      });
    }
  });

const ACTIVE_RESERVATION_STATUSES = [
  ReservationStatus.CONFIRMED,
  ReservationStatus.CHECKED_IN,
];

function reservationCreateRedirectPath(
  origin: FoReservasiView,
  arrival: string,
) {
  if (origin === "kalender") {
    return FO_RESERVASI_VIEW_PATHS.kalender;
  }

  return `${FO_RESERVASI_VIEW_PATHS.list}?from=${arrival}&to=${arrival}`;
}

async function persistFoReservasiView(view: FoReservasiView) {
  const cookieStore = await cookies();

  cookieStore.set(FO_RESERVASI_VIEW_COOKIE, view, {
    maxAge: 60 * 60 * 24 * 365,
    path: "/app/fo/reservasi",
    sameSite: "lax",
  });
}

const RESERVATION_VALIDATION_FIELDS = new Set<ReservationActionField>([
  "fullName",
  "idType",
  "idNumber",
  "phone",
  "email",
  "address",
  "nationality",
  "roomTypeId",
  "roomId",
  "arrivalDate",
  "departureDate",
  "adults",
  "children",
  "reservationType",
  "arrangementType",
  "notes",
  "stayFeeKinds",
  "rooms",
]);

const SAFE_VALIDATION_MESSAGE_PREFIXES = [
  "Custom meal unit price",
  "Custom rate reason",
  "Custom rate",
  "Address must not exceed",
  "Email must not exceed",
  "Stay flexibility",
  "Email format",
  "Stay flexibility fee type",
  "ID type",
  "Guest count",
  "Adult count",
  "Child count",
  "The same physical room",
  "Invalid room",
  "Departure",
  "Nationality must not exceed",
  "Maximum",
  "Minimum",
  "Guest name",
  "Phone number",
  "Advance deposit",
  "Add at least",
  "Date",
  "Invalid date",
  "Room type",
];

function reservationValidationField(path: PropertyKey[]) {
  const fieldPath = path.map(String).join(".");

  if (RESERVATION_VALIDATION_FIELDS.has(fieldPath as ReservationActionField)) {
    return fieldPath as ReservationActionField;
  }

  if (/^rooms\.\d+\.(customRate|customRateReason)$/.test(fieldPath)) return "rooms";

  return /^rooms\.\d+\.(roomTypeId|roomId|adults|children)$/.test(fieldPath)
    ? (fieldPath as ReservationActionField)
    : undefined;
}

function validationFailure(
  error: { issues: { message: string; path: PropertyKey[] }[] },
): ReservationFailure {
  const issue = error.issues[0];
  const field = issue ? reservationValidationField(issue.path) : undefined;
  const safeMessage = issue?.message
    ? SAFE_VALIDATION_MESSAGE_PREFIXES.some((prefix) =>
        issue.message.startsWith(prefix),
      )
      ? issue.message
      : undefined
    : undefined;

  return reservationFailure("INVALID_RESERVATION_DATA", {
    ...(safeMessage ? { message: safeMessage } : {}),
    ...(field ? { field } : {}),
  });
}

type ReservationMutationAction = "create" | "edit" | "cancel";

type ReservationPostCommitSideEffect =
  | "activity-log"
  | "preference-cookie"
  | "revalidate-list"
  | "revalidate-detail"
  | "revalidate-calendar";

function logUnexpectedReservationAction(
  action: "quote" | ReservationMutationAction,
  error: unknown,
) {
  console.error("Reservation action failed", { action }, error);
}

async function attemptReservationPostCommitSideEffect(
  action: ReservationMutationAction,
  sideEffect: ReservationPostCommitSideEffect,
  operation: () => unknown | Promise<unknown>,
) {
  try {
    await operation();
  } catch (error) {
    unstable_rethrow(error);
    console.error(
      "Reservation post-commit side effect failed",
      { action, sideEffect },
      error,
    );
  }
}

function isRetryableReservationNumberError(error: unknown) {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    (error.code === "P2002" || error.code === "P2034")
  );
}

function isSerializationConflict(error: unknown) {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    (error.code === "P2034" || error.code === "P2028")
  );
}

function reservationConflictFailure(roomId: number | null) {
  return roomId === null
    ? reservationFailure("RESERVATION_CONFLICT")
    : reservationFailure("ROOM_UNAVAILABLE");
}

type ReservationRoomAssignment = {
  roomType: {
    id: number;
    baseRate: Prisma.Decimal;
    capacity: number;
  };
  room: {
    id: number;
    number: string;
    roomTypeId: number;
    status: RoomStatus;
  } | null;
};

type ReservationRoomAssignmentInput = {
  roomTypeId: number;
  roomId: number | null;
  arrivalDate: Date;
  departureDate: Date;
  adults: number;
  children: number;
};

function sameDateOnly(left: Date, right: Date) {
  return (
    formatISO(dateOnlyBoundary(left), { representation: "date" }) ===
    formatISO(dateOnlyBoundary(right), { representation: "date" })
  );
}



async function validateReservationRoomAssignment(
  tx: Prisma.TransactionClient,
  input: ReservationRoomAssignmentInput,
  reservationId?: number,
): Promise<
  | { ok: true; assignment: ReservationRoomAssignment }
  | ReservationFailure
> {
  const roomType = await tx.roomType.findUnique({
    where: { id: input.roomTypeId },
    select: {
      id: true,
      baseRate: true,
      capacity: true,
    },
  });

  if (!roomType) {
    return reservationFailure("INVALID_ROOM_TYPE", { field: "roomTypeId" });
  }

  const totalGuests = input.adults + input.children;

  if (totalGuests > roomType.capacity) {
    return reservationFailure("INVALID_RESERVATION_DATA", {
      message: reservationCapacityError(totalGuests, roomType.capacity),
      field: "children",
    });
  }

  if (input.roomId === null) {
    return { ok: true, assignment: { roomType, room: null } };
  }

  await tx.$queryRaw<Array<{ id: number }>>`
    SELECT id FROM "room" WHERE id = ${input.roomId} FOR UPDATE
  `;

  const room = await tx.room.findUnique({
    where: { id: input.roomId },
    select: {
      id: true,
      number: true,
      roomTypeId: true,
      status: true,
    },
  });

  if (!room || room.roomTypeId !== input.roomTypeId) {
    return reservationFailure("INVALID_ROOM", { field: "roomId" });
  }

  const [block] = await getActiveRoomBlocks({ roomId: room.id, range: {
    startDate: dateOnlyBoundary(input.arrivalDate).toISOString().slice(0, 10),
    endDate: dateOnlyBoundary(input.departureDate).toISOString().slice(0, 10),
  } }, tx);
  if (block) {
    return reservationFailure("ROOM_BLOCKED", {
      message: roomBlockedMessage(block),
      field: "roomId",
    });
  }

  if (room.status === RoomStatus.OOO && input.arrivalDate <= hotelTodayDateOnly()) {
    return reservationFailure("ROOM_UNAVAILABLE", {
      message: `Room ${room.number} is currently Out of Order. Select another room or release its block.`,
      field: "roomId",
    });
  }

  const overlappingReservation = await tx.reservation.findFirst({
    where: {
      ...(reservationId ? { id: { not: reservationId } } : {}),
      roomId: room.id,
      status: { in: ACTIVE_RESERVATION_STATUSES },
      arrivalDate: { lt: input.departureDate },
      departureDate: { gt: input.arrivalDate },
    },
    select: { id: true },
  });

  if (overlappingReservation) {
    return reservationFailure("ROOM_UNAVAILABLE", {
      message: `Room ${room.number} is no longer available for those dates. Select another room.`,
      field: "roomId",
    });
  }

  return { ok: true, assignment: { roomType, room } };
}

async function currentReservationSchema() {
  const roomTypes = await prisma.roomType.findMany({
    select: { id: true, capacity: true },
  });

  return createEditReservationSchema(roomTypes);
}

async function currentUnifiedReservationSchema() {
  const roomTypes = await prisma.roomType.findMany({
    select: { id: true, capacity: true },
  });

  return createUnifiedReservationSchema(roomTypes);
}

async function createReservationNumbers(
  tx: Prisma.TransactionClient,
  count: number,
) {
  const now = new Date();
  const reservationPrefix = hotelTodayISO(now).replace(/-/g, "");
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'reservation-no-' + reservationPrefix}))`;
  const reservationCount = await tx.reservation.count({
    where: { reservationNo: { startsWith: reservationPrefix } },
  });

  if (reservationCount + count > 99_999) {
    throw new Error("The daily reservation number limit has been reached.");
  }

  return Array.from(
    { length: count },
    (_, index) =>
      `${reservationPrefix}${String(reservationCount + index + 1).padStart(
        5,
        "0",
      )}`,
  );
}

function createGroupBookingId() {
  const datePart = hotelTodayISO(new Date()).replace(/-/g, "").slice(2);

  return `GRP-${datePart}-${randomUUID().replace(/-/g, "").slice(0, 8).toUpperCase()}`;
}

async function runCreateReservationTransaction(
  input: UnifiedReservationValues,
  userId: number,
) {
  return prisma.$transaction(
    async (tx) => {
      const mealPlanPrices = await getMealPlanPrices(tx);
      const stayFeeKinds = input.stayFeeKinds ?? [];
      const assignments: ReservationRoomAssignment[] = [];
      // Lock multi-room allocations in a stable order before validating any row.
      const roomIds = [...new Set(input.rooms.flatMap((room) => room.roomId === null ? [] : [room.roomId]))].sort((a, b) => a - b);
      for (const roomId of roomIds) {
        await tx.$queryRaw`SELECT id FROM "room" WHERE id = ${roomId} FOR UPDATE`;
      }

      for (const [roomIndex, room] of input.rooms.entries()) {
        const validatedAssignment = await validateReservationRoomAssignment(
          tx,
          {
            ...room,
            arrivalDate: input.arrivalDate,
            departureDate: input.departureDate,
          },
        );

        if (!validatedAssignment.ok) {
          const field = validatedAssignment.field;

          return field && ["roomTypeId", "roomId", "adults", "children"].includes(field)
            ? {
                ...validatedAssignment,
                field: `rooms.${roomIndex}.${field}` as ReservationActionField,
              }
            : validatedAssignment;
        }

        assignments.push(validatedAssignment.assignment);
      }

      const requestedByRoomTypeId = new Map<number, number>();

      for (const room of input.rooms) {
        requestedByRoomTypeId.set(
          room.roomTypeId,
          (requestedByRoomTypeId.get(room.roomTypeId) ?? 0) + 1,
        );
      }

      for (const [roomTypeId, requestedCount] of requestedByRoomTypeId) {
        const validatedCapacity = await validateRoomTypeCapacity(
          {
            roomTypeId,
            arrival: input.arrivalDate,
            departure: input.departureDate,
            requestedCount,
          },
          tx,
        );

        if (!validatedCapacity.ok) {
          const roomIndex = input.rooms.findIndex(
            (room) => room.roomTypeId === roomTypeId,
          );

          return reservationFailure("ROOM_UNAVAILABLE", {
            message: validatedCapacity.error,
            field: `rooms.${roomIndex}.roomTypeId`,
          });
        }
      }

      const arrivalDate = formatISO(input.arrivalDate, { representation: "date" });
      const departureDate = formatISO(input.departureDate, {
        representation: "date",
      });
      const resolvedSchedules = new Map<
        number,
        Awaited<ReturnType<typeof resolveNightlySchedule>>
      >();

      for (const roomTypeId of requestedByRoomTypeId.keys()) {
        resolvedSchedules.set(
          roomTypeId,
          await resolveNightlySchedule(
            { roomTypeId, arrivalDate, departureDate },
            tx,
          ),
        );
      }

      // Validate every room before any writes: returning a failure does not roll back a transaction.
      const depositAmounts: Prisma.Decimal[] = [];
      for (const room of input.rooms) {
        const standardSchedule = resolvedSchedules.get(room.roomTypeId);
        if (!standardSchedule?.[0]) {
          throw new PricingResolutionError("The reservation rate schedule is unavailable.");
        }
        const schedule = applyReservationNightRateOverride(standardSchedule, room.customRate);
        const amount = new Prisma.Decimal(input.advanceDepositAmount ?? schedule[0].rate);
        if (amount.lessThanOrEqualTo(0)) {
          return {
            ...reservationFailure("INVALID_RESERVATION_DATA", {
              message: "Advance deposit must be greater than zero.",
            }),
            field: "advanceDepositAmount" as const,
          };
        }
        // Nightly rates already include the meal-plan allocation.
        const packageTotal = schedule.reduce((total, night) => total.plus(night.rate), new Prisma.Decimal(0));
        if (amount.greaterThan(packageTotal)) {
          return {
            ...reservationFailure("INVALID_RESERVATION_DATA", {
              message: "Advance deposit must not exceed the room and inclusion package total for each room.",
            }),
            field: "advanceDepositAmount" as const,
          };
        }
        depositAmounts.push(amount);
      }

      const guestData = {
        fullName: input.fullName,
        idType: input.idType,
        idNumber: input.idNumber,
        phone: input.phone,
        email: input.email,
        address: input.address,
        nationality: input.nationality,
      };
      const existingGuest = input.guestId != null
        ? await tx.guest.findUnique({
            where: { id: input.guestId },
            select: { id: true },
          })
        : null;
      const guest = existingGuest
        ? await tx.guest.update({
            where: { id: existingGuest.id },
            data: guestData,
            select: { id: true },
          })
        : await tx.guest.create({
            data: guestData,
            select: { id: true },
          });
      const reservationNumbers = await createReservationNumbers(
        tx,
        input.rooms.length,
      );
      const groupBookingId =
        input.rooms.length > 1 ? createGroupBookingId() : null;
      const reservationIds: number[] = [];
      const rateOverrideMetadata: Record<number, Prisma.InputJsonObject> = {};

      for (const [index, room] of input.rooms.entries()) {
        const { room: selectedRoom } = assignments[index];
        const standardSchedule = resolvedSchedules.get(room.roomTypeId);

        if (!standardSchedule?.[0]) {
          throw new PricingResolutionError("The reservation rate schedule is unavailable.");
        }

        const resolvedSchedule = applyReservationNightRateOverride(standardSchedule, room.customRate);

        // A name alone cannot safely identify an existing guest or their identity data.
        const occupantGuest = room.occupantName && room.occupantName !== input.fullName
          ? await tx.guest.create({
              data: {
                fullName: room.occupantName,
                phone: input.phone,
                email: input.email,
              },
              select: { id: true },
            })
          : guest;

        const reservation = await tx.reservation.create({
          data: {
            reservationNo: reservationNumbers[index],
            type: ReservationUsageType.REGULAR,
            arrangementType: input.arrangementType,
            reservationType: input.reservationType,
            guestId: occupantGuest.id,
            roomTypeId: room.roomTypeId,
            roomId: selectedRoom?.id ?? null,
            groupBookingId,
            arrivalDate: input.arrivalDate,
            departureDate: input.departureDate,
            adults: room.adults,
            children: room.children,
            status: ReservationStatus.CONFIRMED,
            rateAmount: resolvedSchedule[0].rate,
            deposit: depositAmounts[index],
            notes: input.notes,
            createdById: userId,
          },
          select: { id: true },
        });

        await tx.reservationNight.createMany({
          data: createReservationNightSchedule({
            reservationId: reservation.id,
            resolvedSchedule,
            mealSnapshot: {
              arrangementType: input.arrangementType,
              mealPax: room.adults + room.children,
              unitPriceOverride: new Prisma.Decimal(
                input.arrangementType === ArrangementType.RO
                  ? 0
                  : input.customMealUnitPrice ?? mealPlanPrices[input.arrangementType],
              ),
            },
          }),
        });

        if (stayFeeKinds.length > 0) {
          await createPendingReservationStayFees(tx, {
            reservationId: reservation.id,
            kinds: stayFeeKinds,
            selectedById: userId,
          });
        }

        const customRate = room.customRate;
        if (customRate !== undefined && standardSchedule.some((night) => !night.rate.equals(customRate))) {
          // Scalar comparison is first-night only; nightly detail captures variable standards.
          rateOverrideMetadata[reservation.id] = {
            rateOverride: true,
            standardRate: standardSchedule[0].rate.toNumber(),
            customRate,
            variance: resolvedSchedule[0].rate.minus(standardSchedule[0].rate).toNumber(),
            ...(room.customRateReason ? { reason: room.customRateReason } : {}),
            nights: standardSchedule.map((night) => ({
              date: night.date.toISOString().slice(0, 10),
              standardRate: night.rate.toNumber(),
              customRate,
              variance: new Prisma.Decimal(customRate).minus(night.rate).toNumber(),
            })),
          };
        }
        reservationIds.push(reservation.id);
      }

      return {
        ok: true as const,
        reservationIds,
        depositAmounts,
        rateOverrideMetadata,
        reservationNumbers,
        guestName: input.fullName,
        groupBookingId,
      };
    },
    {
      isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
      ...TRANSACTION_OPTIONS,
    },
  );
}

async function runUpdateReservationTransaction(
  reservationId: number,
  input: EditReservationValues,
) {
  return prisma.$transaction(
    async (tx) => {
      const mealSnapshotBoundary = hotelTodayDateOnly();
      const existingReservation = await tx.reservation.findUnique({
        where: { id: reservationId },
        select: {
          id: true,
          guestId: true,
          roomTypeId: true,
          arrivalDate: true,
          departureDate: true,
          adults: true,
          children: true,
          arrangementType: true,
          status: true,
          deposit: true,
          depositStatus: true,
          reservationNights: {
            orderBy: { date: "asc" },
            select: {
              id: true,
              date: true,
              mealPlan: true,
              mealPax: true,
              mealUnitPrice: true,
              mealAmount: true,
              folioLineItems: {
                where: {
                  article: { code: { in: [...MEAL_ARTICLE_CODES] } },
                },
                take: 1,
                select: { id: true },
              },
            },
          },
          folio: {
            select: {
              lineItems: {
                take: 1,
                select: { id: true },
              },
            },
          },
        },
      });

      if (!existingReservation) {
        return reservationFailure("RESERVATION_NOT_FOUND");
      }

      if (
        existingReservation.status === ReservationStatus.CHECKED_OUT ||
        existingReservation.status === ReservationStatus.CANCELLED ||
        existingReservation.status === ReservationStatus.NO_SHOW
      ) {
        return reservationFailure("POST_CHECK_IN_EDIT_RESTRICTED", {
          message:
            "Checked-out, cancelled, and no-show reservations are final and cannot be changed.",
        });
      }

      if (
        input.roomId === null &&
        existingReservation.status !== ReservationStatus.CONFIRMED
      ) {
        return reservationFailure("POST_CHECK_IN_EDIT_RESTRICTED", {
          message: "A room must be selected for a checked-in reservation.",
          field: "roomId",
        });
      }

      const validatedAssignment = await validateReservationRoomAssignment(
        tx,
        input,
        reservationId,
      );

      if (!validatedAssignment.ok) {
        return validatedAssignment;
      }

      const { room } = validatedAssignment.assignment;
      const isMealSnapshotRelevant =
        existingReservation.adults !== input.adults ||
        existingReservation.children !== input.children;
      const isPricingRelevant =
        existingReservation.roomTypeId !== input.roomTypeId ||
        !sameDateOnly(existingReservation.arrivalDate, input.arrivalDate) ||
        !sameDateOnly(existingReservation.departureDate, input.departureDate);

      if (isPricingRelevant) {
        if (existingReservation.status === ReservationStatus.CHECKED_IN) {
          return reservationFailure("POST_CHECK_IN_EDIT_RESTRICTED", {
            message:
              "The room type and stay dates cannot be changed after check-in.",
          });
        }

        if (existingReservation.status !== ReservationStatus.CONFIRMED) {
          return reservationFailure("POST_CHECK_IN_EDIT_RESTRICTED", {
            message:
              "The room type or stay dates can only be changed for Confirmed reservations.",
          });
        }

        if (existingReservation.folio?.lineItems.length) {
          return reservationFailure("POST_CHECK_IN_EDIT_RESTRICTED", {
            message:
              "The room type and stay dates cannot be changed after folio charges have been posted.",
          });
        }
      }

      let resolvedSchedule: Awaited<ReturnType<typeof resolveNightlySchedule>> | null =
        null;

      if (isPricingRelevant) {
        const validatedCapacity = await validateRoomTypeCapacity(
          {
            roomTypeId: input.roomTypeId,
            arrival: input.arrivalDate,
            departure: input.departureDate,
            excludeReservationId: reservationId,
          },
          tx,
        );

        if (!validatedCapacity.ok) {
          return reservationFailure("ROOM_UNAVAILABLE", {
            message: validatedCapacity.error,
            field: validatedCapacity.field,
          });
        }

        resolvedSchedule = await resolveNightlySchedule(
          {
            roomTypeId: input.roomTypeId,
            arrivalDate: formatISO(input.arrivalDate, { representation: "date" }),
            departureDate: formatISO(input.departureDate, {
              representation: "date",
            }),
          },
          tx,
        );

        if (!resolvedSchedule[0]) {
          throw new PricingResolutionError("The reservation rate schedule is unavailable.");
        }

        // Collected money remains credit even if the revised stay costs less.
        // Pending requirements must still fit the inclusive package before any writes.
        const deposit = existingReservation.deposit ?? resolvedSchedule[0].rate;
        const packageTotal = resolvedSchedule.reduce(
          (total, night) => total.plus(night.rate), new Prisma.Decimal(0),
        );
        if (existingReservation.depositStatus !== "COLLECTED" && deposit.greaterThan(packageTotal)) {
          return reservationFailure("INVALID_RESERVATION_DATA", {
            message: "The pending deposit exceeds the revised room and inclusion package total. Change the room type or stay dates to keep the package total at least equal to the deposit.",
          });
        }
      }

      await tx.guest.update({
        where: { id: existingReservation.guestId },
        data: {
          fullName: input.fullName,
          idType: input.idType,
          idNumber: input.idNumber,
          phone: input.phone,
          email: input.email,
          address: input.address,
          nationality: input.nationality,
        },
      });

      await tx.reservation.update({
        where: { id: reservationId },
        data: {
          roomTypeId: input.roomTypeId,
          roomId: room?.id ?? null,
          arrivalDate: input.arrivalDate,
          departureDate: input.departureDate,
          adults: input.adults,
          children: input.children,
          ...(resolvedSchedule
            ? {
                rateAmount: resolvedSchedule[0].rate,
                deposit: existingReservation.deposit ?? resolvedSchedule[0].rate,
              }
            : {}),
          notes: input.notes,
          reservationType: input.reservationType,
        },
      });

      if (resolvedSchedule) {
        const mealPlanPrices = await getMealPlanPrices(tx);
        await tx.reservationNight.deleteMany({
          where: { reservationId },
        });
        await tx.reservationNight.createMany({
          data: createReservationNightSchedule({
            reservationId,
            resolvedSchedule,
            mealSnapshot: {
              arrangementType: existingReservation.arrangementType,
              mealPax: input.adults + input.children,
              unitPriceOverride: new Prisma.Decimal(mealPlanPrices[existingReservation.arrangementType]),
            },
          }).map((night) => {
            const previous = existingReservation.reservationNights.find(
              (stored) => sameDateOnly(stored.date, night.date as Date),
            );
            if (!previous) return night;
            // Room/date edits must not silently reprice retained meal snapshots.
            const snapshot = previous.date < mealSnapshotBoundary || !isMealSnapshotRelevant
              ? {
                  mealPlan: previous.mealPlan,
                  mealPax: previous.mealPax,
                  mealUnitPrice: previous.mealUnitPrice,
                  mealAmount: previous.mealAmount,
                }
              : createReservationNightMealSnapshot(
                  previous.mealPlan ?? "RO",
                  input.adults + input.children,
                  previous.mealUnitPrice,
                );
            return { ...night, ...snapshot };
          }),
        });
      } else if (isMealSnapshotRelevant) {
        const eligibleNights = existingReservation.reservationNights.filter(
          (night) => night.date >= mealSnapshotBoundary && night.folioLineItems.length === 0,
        );

        for (const night of eligibleNights) {
          const updated = await tx.reservationNight.updateMany({
            where: {
              id: night.id,
              reservationId,
              date: { gte: mealSnapshotBoundary },
              folioLineItems: {
                none: {
                  article: { code: { in: [...MEAL_ARTICLE_CODES] } },
                },
              },
            },
            data: createReservationNightMealSnapshot(
              night.mealPlan ?? "RO",
              input.adults + input.children,
              night.mealUnitPrice,
            ),
          });
          if (updated.count !== 1) {
            throw new Error("MEAL_SNAPSHOT_CONFLICT");
          }
        }
      }

      return { ok: true as const };
    },
    {
      isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
      ...TRANSACTION_OPTIONS,
    },
  );
}

export async function getReservationQuote(
  input: unknown,
): Promise<ReservationQuoteResult> {
  let session: Session | null;

  try {
    session = await auth();
  } catch (error) {
    unstable_rethrow(error);
    logUnexpectedReservationAction("quote", error);
    return unexpectedReservationFailure("quote");
  }

  const authorizationFailure = reservationAuthorizationFailure(
    session,
    "reservations:read",
  );

  if (authorizationFailure) {
    return authorizationFailure;
  }

  const parsed = ReservationQuoteSchema.safeParse(input);

  if (!parsed.success) {
    return reservationFailure("INVALID_RESERVATION_DATA", {
      message: "Invalid rate summary data. Check the form.",
    });
  }

  try {
    const schedules = new Map<
      number,
      Awaited<ReturnType<typeof resolveNightlySchedule>>
    >();

    for (const roomTypeId of new Set(parsed.data.rooms.map((room) => room.roomTypeId))) {
      schedules.set(
        roomTypeId,
        await resolveNightlySchedule({
          roomTypeId,
          arrivalDate: parsed.data.arrivalDate,
          departureDate: parsed.data.departureDate,
        }),
      );
    }

    const roomTypes = await prisma.roomType.findMany({
      select: { id: true, _count: { select: { rooms: true } } },
    });
    const range = { startDate: parsed.data.arrivalDate, endDate: parsed.data.departureDate };
    const availableRoomsByRoomTypeId: Record<number, number> = {};
    for (const roomType of roomTypes) {
      const [reservations, blocks] = await Promise.all([
        prisma.reservation.findMany({
          where: {
            roomTypeId: roomType.id,
            status: { in: ACTIVE_RESERVATION_STATUSES },
            arrivalDate: { lt: dateOnlyBoundary(new Date(`${parsed.data.departureDate}T00:00:00.000Z`)) },
            departureDate: { gt: dateOnlyBoundary(new Date(`${parsed.data.arrivalDate}T00:00:00.000Z`)) },
          },
          select: { arrivalDate: true, departureDate: true },
        }),
        getActiveRoomBlocks({ roomTypeId: roomType.id, range }),
      ]);
      const days = computeDailyRoomTypeCapacity({
        range,
        roomCount: roomType._count.rooms,
        blocks,
        reservations: reservations.map((reservation) => ({
          arrivalDate: reservation.arrivalDate.toISOString().slice(0, 10),
          departureDate: reservation.departureDate.toISOString().slice(0, 10),
        })),
      });
      availableRoomsByRoomTypeId[roomType.id] = Math.max(0, Math.min(...days.map((day) => day.available)));
    }

    const mealPlanPrices = await getMealPlanPrices();
    const deposits: string[] = [];
    const standardFirstNightRates: number[] = [];
    const inclusionRooms: Array<{
      pax: number;
      nights: number;
      unitPrice: string;
      total: string;
    }> = [];
    let roomTotal = new Prisma.Decimal(0);
    let inclusionTotal = new Prisma.Decimal(0);

    for (const room of parsed.data.rooms) {
      const standardSchedule = schedules.get(room.roomTypeId);
      const standardFirstNight = standardSchedule?.[0];

      if (!standardSchedule || !standardFirstNight) {
        throw new PricingResolutionError("The reservation rate schedule is unavailable.");
      }

      const schedule = applyReservationNightRateOverride(standardSchedule, room.customRate);
      standardFirstNightRates.push(standardFirstNight.rate.toNumber());
      deposits.push(schedule[0].rate.toString());
      roomTotal = schedule.reduce(
        (total, night) => total.plus(night.rate),
        roomTotal,
      );

      const pax = room.adults + room.children;
      const nightlyMealSnapshot = createReservationNightMealSnapshot(
        parsed.data.arrangementType,
        pax,
        new Prisma.Decimal(
          parsed.data.arrangementType === ArrangementType.RO
            ? 0
            : parsed.data.customMealUnitPrice ?? mealPlanPrices[parsed.data.arrangementType],
        ),
      );
      const unitPrice = new Prisma.Decimal(
        nightlyMealSnapshot.mealUnitPrice ?? 0,
      );
      const nightlyAmount = new Prisma.Decimal(
        nightlyMealSnapshot.mealAmount ?? 0,
      );
      const roomInclusionTotal = nightlyAmount.mul(schedule.length);

      inclusionRooms.push({
        pax,
        nights: schedule.length,
        unitPrice: unitPrice.toString(),
        total: roomInclusionTotal.toString(),
      });
      inclusionTotal = inclusionTotal.plus(roomInclusionTotal);
    }

    return {
      ok: true,
      roomTotal: roomTotal.toString(),
      inclusionTotal: inclusionTotal.toString(),
      reservationTotal: roomTotal.toString(),
      deposits,
      standardFirstNightRates,
      availableRoomsByRoomTypeId,
      inclusionRooms,
    };
  } catch (error) {
    unstable_rethrow(error);
    if (!(error instanceof PricingResolutionError)) {
      logUnexpectedReservationAction("quote", error);
    }

    return reservationFailure("PRICING_QUOTE_FAILED");
  }
}

export async function createReservation(
  input: unknown,
  originView: unknown = "list",
): Promise<
  | {
      ok: true;
      data: {
        reservationIds: number[];
        reservationNumbers: string[];
        depositCollection?: {
          collected: number;
          total: number;
          failures: Array<{ reservationId: number; reservationNo: string; message: string }>;
        };
        guestName: string;
        groupBookingId: string | null;
        redirectUrl: string;
      };
    }
  | CreationFailure
> {
  let session: Session | null;

  try {
    session = await auth();
  } catch (error) {
    unstable_rethrow(error);
    logUnexpectedReservationAction("create", error);
    return unexpectedReservationFailure("create");
  }

  const authorizationFailure = reservationAuthorizationFailure(session);

  if (authorizationFailure) {
    return authorizationFailure;
  }

  let schema: Awaited<ReturnType<typeof currentUnifiedReservationSchema>>;

  try {
    schema = await currentUnifiedReservationSchema();
  } catch (error) {
    unstable_rethrow(error);
    logUnexpectedReservationAction("create", error);
    return unexpectedReservationFailure("create");
  }

  const parsed = schema.safeParse(input);

  if (!parsed.success) {
    const failure = validationFailure(parsed.error);
    return parsed.error.issues[0]?.path[0] === "advanceDepositAmount"
      ? { ...failure, field: "advanceDepositAmount" }
      : failure;
  }

  const userId = Number(session?.user.id);
  let result: Awaited<ReturnType<typeof runCreateReservationTransaction>> | null =
    null;
  let retriedAfterConflict = false;

  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      result = await runCreateReservationTransaction(parsed.data, userId);
      break;
    } catch (error) {
      unstable_rethrow(error);
      if (error instanceof PricingResolutionError) {
        return reservationFailure("PRICING_QUOTE_FAILED");
      }

      if (error instanceof ReservationStayFeeError) {
        return reservationFailure("STAY_FEE_UNAVAILABLE", {
          field: "stayFeeKinds",
        });
      }

      if (attempt < 2 && isRetryableReservationNumberError(error)) {
        retriedAfterConflict = true;
        continue;
      }

      if (retriedAfterConflict || isSerializationConflict(error)) {
        const firstRoomId = parsed.data.rooms[0]?.roomId ?? null;

        return parsed.data.rooms.length === 1
          ? reservationConflictFailure(firstRoomId)
          : reservationFailure("RESERVATION_CONFLICT");
      }

      logUnexpectedReservationAction("create", error);
      return unexpectedReservationFailure("create");
    }
  }

  if (!result) {
    const error = new Error("Reservation create retry loop completed without a result");
    logUnexpectedReservationAction("create", error);
    return unexpectedReservationFailure("create");
  }

  if (!result.ok) {
    return result;
  }

  const depositCollection = parsed.data.collectDepositNow
    ? { collected: 0, total: result.depositAmounts.filter((amount) => amount.greaterThan(0)).length, failures: [] as Array<{ reservationId: number; reservationNo: string; message: string }> }
    : undefined;
  if (depositCollection && parsed.data.depositMethod) {
    for (const [index, reservationId] of result.reservationIds.entries()) {
      const amount = result.depositAmounts[index];
      if (amount.isZero()) continue;
      let message: string | undefined;
      try {
        const deposit = await collectAdvanceReservationDeposit({
          reservationId,
          depositMethod: parsed.data.depositMethod,
          depositReference: parsed.data.depositReference,
          amount: amount.toNumber(),
        });
        if (deposit.ok) depositCollection.collected += 1;
        else message = deposit.error;
      } catch (error) {
        unstable_rethrow(error);
        logUnexpectedReservationAction("create", error);
        message = "Deposit collection could not be confirmed. Review payments before collecting again.";
      }
      if (message) {
        depositCollection.failures.push({ reservationId, reservationNo: result.reservationNumbers[index], message });
      }
    }
  }

  const arrival = formatISO(parsed.data.arrivalDate, { representation: "date" });
  const origin =
    parseFoReservasiView(typeof originView === "string" ? originView : undefined) ??
    "list";

  for (const reservationId of result.reservationIds) {
    const metadata = result.rateOverrideMetadata?.[reservationId];
    await attemptReservationPostCommitSideEffect(
      "create",
      "activity-log",
      () =>
        logActivity({
          userId,
          action: "RESERVATION_CREATED",
          reservationId,
          ...(metadata ? { metadata } : {}),
        }),
    );
  }

  await attemptReservationPostCommitSideEffect(
    "create",
    "preference-cookie",
    () => persistFoReservasiView(origin),
  );
  await attemptReservationPostCommitSideEffect("create", "revalidate-list", () =>
    revalidatePath(FO_RESERVASI_VIEW_PATHS.list),
  );
  await attemptReservationPostCommitSideEffect(
    "create",
    "revalidate-calendar",
    () => revalidatePath(FO_RESERVASI_VIEW_PATHS.kalender),
  );
  return {
    ok: true,
    data: {
      reservationIds: result.reservationIds,
      reservationNumbers: result.reservationNumbers,
      ...(depositCollection ? { depositCollection } : {}),
      guestName: parsed.data.fullName,
      groupBookingId: result.groupBookingId,
      redirectUrl: reservationCreateRedirectPath(origin, arrival),
    },
  };
}

export async function updateReservation(
  reservationId: number,
  input: unknown,
): Promise<
  | { ok: true; data: { reservationId: number; redirectUrl: string } }
  | ReservationFailure
> {
  let session: Session | null;

  try {
    session = await auth();
  } catch (error) {
    unstable_rethrow(error);
    logUnexpectedReservationAction("edit", error);
    return unexpectedReservationFailure("edit");
  }

  const authorizationFailure = reservationAuthorizationFailure(session);

  if (authorizationFailure) {
    return authorizationFailure;
  }

  if (!Number.isInteger(reservationId) || reservationId <= 0) {
    return reservationFailure("INVALID_RESERVATION_DATA");
  }

  let schema: Awaited<ReturnType<typeof currentReservationSchema>>;

  try {
    schema = await currentReservationSchema();
  } catch (error) {
    unstable_rethrow(error);
    logUnexpectedReservationAction("edit", error);
    return unexpectedReservationFailure("edit");
  }

  const parsed = schema.safeParse(input);

  if (!parsed.success) {
    return validationFailure(parsed.error);
  }

  const userId = Number(session?.user.id);
  let result: Awaited<ReturnType<typeof runUpdateReservationTransaction>> | null =
    null;

  try {
    result = await runUpdateReservationTransaction(reservationId, parsed.data);
  } catch (error) {
    unstable_rethrow(error);
    if (error instanceof PricingResolutionError) {
      return reservationFailure("PRICING_QUOTE_FAILED");
    }

    if (
      isSerializationConflict(error) ||
      (error instanceof Error && error.message === "MEAL_SNAPSHOT_CONFLICT")
    ) {
      return reservationConflictFailure(parsed.data.roomId);
    }

    logUnexpectedReservationAction("edit", error);
    return unexpectedReservationFailure("edit");
  }

  if (!result.ok) {
    return result;
  }

  await attemptReservationPostCommitSideEffect("edit", "activity-log", () =>
    logActivity({
      userId,
      action: "RESERVATION_UPDATED",
      reservationId,
    }),
  );
  await attemptReservationPostCommitSideEffect("edit", "revalidate-list", () =>
    revalidatePath(FO_RESERVASI_VIEW_PATHS.list),
  );
  await attemptReservationPostCommitSideEffect(
    "edit",
    "revalidate-detail",
    () => revalidatePath(`/app/fo/reservasi/${reservationId}`),
  );
  await attemptReservationPostCommitSideEffect(
    "edit",
    "revalidate-calendar",
    () => revalidatePath(FO_RESERVASI_VIEW_PATHS.kalender),
  );
  return {
    ok: true,
    data: {
      reservationId,
      redirectUrl: `/app/fo/reservasi/${reservationId}?mode=view`,
    },
  };
}
