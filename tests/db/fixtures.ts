import {
  ArrangementType,
  ArticleType,
  DepositStatus,
  FBOrderServiceType,
  FBOrderStatus,
  FolioStatus,
  PaymentMethod,
  PaymentPurpose,
  Prisma,
  ReservationNightRevenueClass,
  ReservationStatus,
  RoomStatus,
  TableLocation,
  TableStatus,
} from "@prisma/client";

import { parseISODateOnly } from "@/lib/date-only";
import { prisma } from "@/lib/prisma";

let sequence = 0;

function nextKey(prefix: string) {
  sequence += 1;
  return `${prefix}-${sequence}`;
}

export async function resetTestDatabase() {
  const tables = await prisma.$queryRaw<Array<{ tablename: string }>>`
    SELECT tablename
    FROM pg_tables
    WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'
    ORDER BY tablename
  `;

  if (tables.length > 0) {
    const identifiers = tables
      .map(({ tablename }) => `"${tablename.replaceAll('"', '""')}"`)
      .join(", ");
    await prisma.$executeRawUnsafe(
      `TRUNCATE TABLE ${identifiers} RESTART IDENTITY CASCADE`,
    );
  }

  sequence = 0;
  delete process.env.TEST_AUTH_USER_ID;
  delete process.env.TEST_AUTH_ROLE;
}

export async function createUser() {
  const key = nextKey("user");
  const user = await prisma.user.create({
    data: {
      username: key,
      passwordHash: "not-used-in-db-tests",
      fullName: `Test User ${sequence}`,
    },
  });

  process.env.TEST_AUTH_USER_ID = String(user.id);
  process.env.TEST_AUTH_ROLE = "FO";
  return user;
}

export async function createHotelSettings({
  serviceChargePercent = 0,
  taxPercent = 0,
  address = null,
}: {
  serviceChargePercent?: Prisma.Decimal.Value;
  taxPercent?: Prisma.Decimal.Value;
  address?: string | null;
} = {}) {
  return prisma.hotelSettings.create({
    data: {
      id: 1,
      hotelName: "Hotel Test",
      address,
      taxPercent,
      serviceChargePercent,
      nightAuditTime: "23:00",
      currency: "IDR",
    },
  });
}

export async function createRoomType({
  baseRate = 550_000,
  capacity = 4,
}: {
  baseRate?: Prisma.Decimal.Value;
  capacity?: number;
} = {}) {
  const key = nextKey("RT");
  return prisma.roomType.create({
    data: { code: key, name: `Room Type ${sequence}`, capacity, baseRate },
  });
}

export async function createRoom(
  roomTypeId: number,
  status: RoomStatus = RoomStatus.VC,
  roomNumber?: string,
) {
  sequence += 1;
  return prisma.room.create({
    data: {
      number: roomNumber ?? String(100 + sequence),
      floor: 1,
      roomTypeId,
      status,
    },
  });
}

export async function createGuest() {
  return prisma.guest.create({
    data: { fullName: `Guest ${nextKey("fixture")}` },
  });
}

export async function createArticle({
  code,
  type,
  defaultPrice,
  name = code,
}: {
  code: string;
  type: ArticleType;
  defaultPrice?: Prisma.Decimal.Value | null;
  name?: string;
}) {
  return prisma.article.create({
    data: { code, name, type, defaultPrice },
  });
}

export async function createReservationFixture({
  userId,
  roomTypeId,
  guestId,
  roomId = null,
  arrivalDate = "2026-08-05",
  nightlyRates = [550_000],
  deposit = nightlyRates[0] ?? 0,
  status = ReservationStatus.CONFIRMED,
  depositStatus = DepositStatus.PENDING,
  arrangementType = ArrangementType.RO,
  adults = 2,
  children = 0,
  revenueClasses,
  mealSnapshots,
  groupBookingId = null,
}: {
  userId: number;
  roomTypeId: number;
  guestId: number;
  roomId?: number | null;
  arrivalDate?: string;
  nightlyRates?: Prisma.Decimal.Value[];
  deposit?: Prisma.Decimal.Value;
  status?: ReservationStatus;
  depositStatus?: DepositStatus;
  arrangementType?: ArrangementType;
  adults?: number;
  children?: number;
  revenueClasses?: ReservationNightRevenueClass[];
  mealSnapshots?: Array<{
    mealPlan: ArrangementType | null;
    mealPax: number | null;
    mealUnitPrice: Prisma.Decimal.Value | null;
    mealAmount: Prisma.Decimal.Value | null;
  }>;
  groupBookingId?: string | null;
}) {
  const arrival = parseISODateOnly(arrivalDate);
  const departure = new Date(
    arrival.getTime() + nightlyRates.length * 86_400_000,
  );
  const reservation = await prisma.reservation.create({
    data: {
      reservationNo: nextKey("RSV"),
      guestId,
      roomTypeId,
      roomId,
      groupBookingId,
      arrivalDate: arrival,
      departureDate: departure,
      adults,
      children,
      status,
      deposit,
      depositStatus,
      arrangementType,
      rateAmount: nightlyRates[0] ?? 0,
      createdById: userId,
    },
  });

  const nights = [];
  for (const [index, rateAmount] of nightlyRates.entries()) {
    const meal = mealSnapshots?.[index];
    nights.push(
      await prisma.reservationNight.create({
        data: {
          reservationId: reservation.id,
          date: new Date(arrival.getTime() + index * 86_400_000),
          rateAmount,
          revenueClass:
            revenueClasses?.[index] ?? ReservationNightRevenueClass.PAID,
          mealPlan: meal?.mealPlan,
          mealPax: meal?.mealPax,
          mealUnitPrice: meal?.mealUnitPrice,
          mealAmount: meal?.mealAmount,
        },
      }),
    );
  }

  return { reservation, nights };
}

export async function createFolio(
  reservationId: number,
  status: FolioStatus = FolioStatus.OPEN,
) {
  return prisma.folio.create({
    data: {
      folioNo: nextKey("FOL"),
      reservationId,
      status,
    },
  });
}

export async function createFolioLine({
  folioId,
  articleId,
  postedById,
  amount,
  reservationNightId = null,
  quantity = 1,
  unitPrice = amount,
  postedAt,
}: {
  folioId: number;
  articleId: number;
  postedById: number;
  amount: Prisma.Decimal.Value;
  reservationNightId?: string | null;
  quantity?: Prisma.Decimal.Value;
  unitPrice?: Prisma.Decimal.Value;
  postedAt?: Date;
}) {
  return prisma.folioLineItem.create({
    data: {
      folioId,
      articleId,
      postedById,
      reservationNightId,
      description: "Test charge",
      quantity,
      unitPrice,
      amount,
      ...(postedAt ? { postedAt } : {}),
    },
  });
}

export async function createFolioPayment({
  folioId,
  receivedById,
  amount,
  purpose = PaymentPurpose.PAYMENT,
}: {
  folioId: number;
  receivedById: number;
  amount: Prisma.Decimal.Value;
  purpose?: PaymentPurpose;
}) {
  return prisma.payment.create({
    data: {
      folioId,
      fbOrderId: null,
      receivedById,
      amount,
      method: PaymentMethod.CASH,
      purpose,
    },
  });
}

export async function createRestaurantTable({
  tableNumber = nextKey("T"),
  capacity = 2,
  location = TableLocation.INDOOR,
  status = TableStatus.AVAILABLE,
}: {
  tableNumber?: string;
  capacity?: number;
  location?: TableLocation;
  status?: TableStatus;
} = {}) {
  return prisma.restaurantTable.create({
    data: { number: tableNumber, capacity, location, status },
  });
}

export async function createMenuItem({
  name = "Test Menu",
  price = 10_000,
  category = "Makanan",
  isAvailable = true,
}: {
  name?: string;
  price?: Prisma.Decimal.Value;
  category?: string;
  isAvailable?: boolean;
} = {}) {
  return prisma.menuItem.create({
    data: { code: nextKey("MENU"), name, price, category, isActive: isAvailable },
  });
}

export async function createIngredient(
  overrides: Partial<Prisma.FBIngredientCreateInput> & { menuItemId?: number } = {},
) {
  const { menuItemId, ...data } = overrides;
  return prisma.fBIngredient.create({
    data: {
      name: nextKey("ing"),
      category: "Bahan Basah",
      unit: "kg",
      onHand: "10.000",
      parLevel: "5.000",
      location: "Kitchen",
      ...(menuItemId === undefined ? {} : { menuItem: { connect: { id: menuItemId } } }),
      ...data,
    },
  });
}

export async function createFBOrderItem({
  fbOrderId,
  menuItemId,
  quantity = 1,
  unitPrice,
  amount = new Prisma.Decimal(unitPrice).mul(quantity),
  notes = null,
}: {
  fbOrderId: number;
  menuItemId: number;
  quantity?: number;
  unitPrice: Prisma.Decimal.Value;
  amount?: Prisma.Decimal.Value;
  notes?: string | null;
}) {
  return prisma.fBOrderItem.create({
    data: { fbOrderId, menuItemId, quantity, unitPrice, amount, notes },
  });
}

export async function createFBArticle() {
  return createArticle({ code: "DINNER", type: ArticleType.FB });
}

export async function createFBOrder({
  waitedById,
  total = 100_000,
  subtotal = total,
  serviceCharge = 0,
  tax = 0,
  status = FBOrderStatus.CLOSED,
  closedAt = new Date(),
  tableNo = "T1",
  tableId = null,
  serviceType = FBOrderServiceType.DINE_IN,
  chargedFolioId = null,
  guestCount = 1,
}: {
  waitedById: number;
  total?: Prisma.Decimal.Value;
  subtotal?: Prisma.Decimal.Value;
  serviceCharge?: Prisma.Decimal.Value;
  tax?: Prisma.Decimal.Value;
  status?: FBOrderStatus;
  closedAt?: Date | null;
  tableNo?: string | null;
  tableId?: number | null;
  serviceType?: FBOrderServiceType;
  chargedFolioId?: number | null;
  guestCount?: number;
}) {
  const orderNo = nextKey("FBO");
  return prisma.fBOrder.create({
    data: {
      orderNo,
      tableNo,
      tableId,
      serviceType,
      chargedFolioId,
      status,
      guestCount,
      subtotal,
      serviceCharge,
      tax,
      total,
      waitedById,
      closedAt: status === FBOrderStatus.CLOSED ? closedAt : null,
    },
  });
}

