import {
  ArrangementType,
  ActivityAction,
  ArticleType,
  BedType,
  FBOrderStatus,
  FBStockMovementType,
  FolioStatus,
  GuestIdType,
  LostFoundStatus,
  LostFoundCategory,
  LinenBatchStatus,
  LinenItemType,
  NightAuditStatus,
  PaymentMethod,
  PaymentPurpose,
  DepositStatus,
  ReservationStatus,
  ReservationType,
  ReservationUsageType,
  RoomBlockReason,
  RoomBlockStatus,
  RoomStatus,
  TableLocation,
  TableStatus,
  Prisma,
} from "@prisma/client";
import { compare, hash } from "bcryptjs";
import { addDays, format, subHours, subMinutes } from "date-fns";

import { AMENITY_INGREDIENT_MAP } from "../src/lib/housekeeping/amenities";
import { MEAL_PLAN_DEFINITIONS } from "@/lib/arrangement-inclusions";
import { computeFolioTotals } from "@/lib/folio-totals";
import { buildGrcSnapshot, GRC_SNAPSHOT_SCHEMA_VERSION } from "@/lib/grc-snapshot";
import { calculateGuestLaundryTotal, GuestLaundryMetadataSchema } from "@/lib/laundry/guest-schema";
import { buildAuditStayChargeLines } from "@/lib/night-audit";
import { createReservationNightSchedule } from "@/lib/reservation-night-schedule";
import {
  ROOM_CHARGE_ARTICLE_CODE,
  STAY_CHARGE_ARTICLE_CODES,
} from "@/lib/stay-charges";
import {
  addDateOnlyDays,
  hotelTimestampBoundaryForDate,
  hotelTodayDateOnly,
  hotelTodayTimestampRange,
} from "@/lib/date-only";
import { prisma } from "@/lib/prisma";
import { getRestaurantTableGridPosition } from "@/lib/restaurant-table-layout";

const PASSWORD_COST = 10;
const FO_ACTIVITY_SEED_TAG = "fo-staff-performance-demo";

const roomTypes = [
  { code: "STD", name: "Standard", capacity: 2, baseRate: 550000 },
  { code: "DLX", name: "Deluxe", capacity: 2, baseRate: 850000 },
  { code: "SUP", name: "Superior", capacity: 4, baseRate: 1250000 },
] as const;

type RoomTypeCode = (typeof roomTypes)[number]["code"];

const rooms: Array<{
  number: string;
  floor: number;
  roomTypeCode: RoomTypeCode;
  bedType: BedType;
  status: RoomStatus;
}> = [
  { number: "101", floor: 1, roomTypeCode: "STD", bedType: BedType.TWIN, status: RoomStatus.VC },
  { number: "102", floor: 1, roomTypeCode: "STD", bedType: BedType.TWIN, status: RoomStatus.VD },
  { number: "103", floor: 1, roomTypeCode: "DLX", bedType: BedType.KING, status: RoomStatus.OD },
  { number: "104", floor: 1, roomTypeCode: "STD", bedType: BedType.TWIN, status: RoomStatus.VC },
  { number: "105", floor: 1, roomTypeCode: "DLX", bedType: BedType.KING, status: RoomStatus.VD },
  { number: "106", floor: 1, roomTypeCode: "STD", bedType: BedType.TWIN, status: RoomStatus.VCU },
  { number: "107", floor: 1, roomTypeCode: "DLX", bedType: BedType.KING, status: RoomStatus.VC },
  { number: "108", floor: 1, roomTypeCode: "STD", bedType: BedType.TWIN, status: RoomStatus.OOO },
  { number: "201", floor: 2, roomTypeCode: "DLX", bedType: BedType.KING, status: RoomStatus.VC },
  { number: "202", floor: 2, roomTypeCode: "DLX", bedType: BedType.KING, status: RoomStatus.VC },
  { number: "203", floor: 2, roomTypeCode: "SUP", bedType: BedType.KING, status: RoomStatus.VC },
  { number: "204", floor: 2, roomTypeCode: "DLX", bedType: BedType.KING, status: RoomStatus.VD },
  { number: "205", floor: 2, roomTypeCode: "SUP", bedType: BedType.KING, status: RoomStatus.VCU },
  { number: "206", floor: 2, roomTypeCode: "DLX", bedType: BedType.KING, status: RoomStatus.VC },
  { number: "207", floor: 2, roomTypeCode: "SUP", bedType: BedType.KING, status: RoomStatus.VC },
  { number: "208", floor: 2, roomTypeCode: "DLX", bedType: BedType.KING, status: RoomStatus.VC },
  { number: "301", floor: 3, roomTypeCode: "STD", bedType: BedType.TWIN, status: RoomStatus.OD },
  { number: "302", floor: 3, roomTypeCode: "SUP", bedType: BedType.KING, status: RoomStatus.VC },
  { number: "303", floor: 3, roomTypeCode: "STD", bedType: BedType.TWIN, status: RoomStatus.VC },
  { number: "304", floor: 3, roomTypeCode: "SUP", bedType: BedType.KING, status: RoomStatus.VC },
  { number: "305", floor: 3, roomTypeCode: "STD", bedType: BedType.TWIN, status: RoomStatus.VC },
  { number: "306", floor: 3, roomTypeCode: "SUP", bedType: BedType.KING, status: RoomStatus.VC },
  { number: "307", floor: 3, roomTypeCode: "STD", bedType: BedType.TWIN, status: RoomStatus.VD },
  { number: "308", floor: 3, roomTypeCode: "SUP", bedType: BedType.KING, status: RoomStatus.VC },
];

const hkRoomStatuses: Record<string, RoomStatus> = {
  "101": RoomStatus.OC,
  "102": RoomStatus.VD,
  "103": RoomStatus.OD,
  "104": RoomStatus.VC,
  "105": RoomStatus.VD,
  "106": RoomStatus.VCU,
  "107": RoomStatus.VC,
  "108": RoomStatus.OOO,
  "201": RoomStatus.VC,
  "202": RoomStatus.OC,
  "203": RoomStatus.OC,
  "204": RoomStatus.VD,
  "205": RoomStatus.VCU,
  "206": RoomStatus.VC,
  "207": RoomStatus.OC,
  "208": RoomStatus.VC,
  "301": RoomStatus.OD,
  "302": RoomStatus.VC,
  "303": RoomStatus.VC,
  "304": RoomStatus.VC,
  "305": RoomStatus.VC,
  "306": RoomStatus.VC,
  "307": RoomStatus.VD,
  "308": RoomStatus.VC,
};

const guests = [
  { fullName: "Andi Pratama", idType: GuestIdType.KTP, idNumber: "3273010101900001" },
  { fullName: "Siti Nuraini", idType: GuestIdType.KTP, idNumber: "3273010202910002" },
  { fullName: "Budi Santoso", idType: GuestIdType.KTP, idNumber: "3273010303920003" },
  { fullName: "Hendra Kusuma", idType: GuestIdType.KTP, idNumber: "3273010404930004" },
  { fullName: "Lina Marlina", idType: GuestIdType.KTP, idNumber: "3273010505940005" },
  { fullName: "Tomi Wijaya", idType: GuestIdType.KTP, idNumber: "3273010606950006" },
  { fullName: "Sari Indah", idType: GuestIdType.KTP, idNumber: "3273010707960007" },
  { fullName: "Rina Anggraini", idType: GuestIdType.KTP, idNumber: "3273010808970008" },
] as const;

const purposeOfVisitPool = ["Bisnis", "Liburan", "Keluarga", "Acara"] as const;

const additionalFrontOfficeUsers = [
  {
    username: "fo2",
    fullName: "Front Office Staff 2",
    password: "fo123",
  },
  {
    username: "fo3",
    fullName: "Front Office Staff 3",
    password: "fo123",
  },
  {
    username: "fo4",
    fullName: "Front Office Staff 4",
    password: "fo123",
  },
] as const;

const articles = [
  {
    code: "CORRECTION",
    name: "Correction / Billing Adjustment",
    type: ArticleType.MISC,
    defaultPrice: 0,
  },
  {
    code: "ROOM-CHARGE",
    name: "Room Charge",
    type: ArticleType.ROOM,
    defaultPrice: null,
  },
  {
    code: "MEAL-BB",
    name: "Meal Plan BB",
    type: ArticleType.FB,
    defaultPrice: 50000,
  },
  {
    code: "MEAL-HB",
    name: "Meal Plan HB",
    type: ArticleType.FB,
    defaultPrice: 150000,
  },
  {
    code: "MEAL-FB",
    name: "Meal Plan FB",
    type: ArticleType.FB,
    defaultPrice: 250000,
  },
  {
    code: "FEE-EARLY-CI",
    name: "Early Check-in Fee",
    type: ArticleType.MISC,
    defaultPrice: 100000,
  },
  {
    code: "FEE-LATE-CO",
    name: "Late Check-out Fee",
    type: ArticleType.MISC,
    defaultPrice: 100000,
  },
  {
    code: "BREAKFAST",
    name: "Breakfast",
    type: ArticleType.FB,
    defaultPrice: 75000,
  },
  {
    code: "COFFEE-BREAK",
    name: "Coffee Break",
    type: ArticleType.FB,
    defaultPrice: 50000,
  },
  {
    code: "LUNCH",
    name: "Lunch",
    type: ArticleType.FB,
    defaultPrice: 150000,
  },
  {
    code: "DINNER",
    name: "Dinner",
    type: ArticleType.FB,
    defaultPrice: 175000,
  },
  {
    code: "LAUNDRY",
    name: "Laundry",
    type: ArticleType.SERVICE,
    defaultPrice: 50000,
  },
  {
    code: "LND-KEMEJA",
    name: "Shirt / Blouse",
    type: ArticleType.SERVICE,
    defaultPrice: 25000,
  },
  {
    code: "LND-CELANA",
    name: "Trousers / Pants",
    type: ArticleType.SERVICE,
    defaultPrice: 30000,
  },
  {
    code: "LND-JAS",
    name: "Suit / Blazer",
    type: ArticleType.SERVICE,
    defaultPrice: 60000,
  },
  {
    code: "LND-GAUN",
    name: "Dress",
    type: ArticleType.SERVICE,
    defaultPrice: 45000,
  },
  {
    code: "LND-DRYCLEAN",
    name: "Dry Clean",
    type: ArticleType.SERVICE,
    defaultPrice: 75000,
  },
  {
    code: "MINIBAR",
    name: "Minibar",
    type: ArticleType.MISC,
    defaultPrice: 45000,
  },
  {
    code: "TAX-10",
    name: "Tax 10%",
    type: ArticleType.TAX,
    defaultPrice: null,
  },
] as const;

const menuItems = [
  { code: "COFFEE", name: "Brewed Black Coffee", category: "Beverage", price: 28000 },
  { code: "TEA", name: "Sweet Iced Tea", category: "Beverage", price: 22000 },
  { code: "WATER", name: "Mineral Water", category: "Beverage", price: 18000 },
  { code: "ORANGE-JUICE", name: "Orange Juice", category: "Beverage", price: 35000 },
  { code: "NASI-GORENG", name: "Special Fried Rice", category: "Mains", price: 65000 },
  { code: "MIE-GORENG", name: "Seafood Fried Noodles", category: "Mains", price: 60000 },
  { code: "SATE-AYAM", name: "Chicken Satay", category: "Mains", price: 55000 },
  { code: "SANDWICH", name: "Club Sandwich", category: "Breakfast", price: 55000 },
  { code: "OMELETTE", name: "Omelette", category: "Breakfast", price: 42000 },
  { code: "FRIES", name: "French Fries", category: "Snacks", price: 42000 },
  { code: "PISANG-GORENG", name: "Fried Banana", category: "Dessert", price: 30000 },
  { code: "ES-CAMPUR", name: "Mixed Shaved Ice", category: "Dessert", price: 36000 },
] as const;

const amenityIngredients = Object.values(AMENITY_INGREDIENT_MAP);

const ingredients = [
  { name: "Coffee powder", category: "Beverage", unit: "kg", onHand: "5.250", parLevel: "2.000", menuCode: "COFFEE", location: "Dry storage" },
  { name: "Tea leaves", category: "Beverage", unit: "kg", onHand: "0.750", parLevel: "1.000", menuCode: "TEA", location: "Dry storage" },
  { name: "Rice", category: "Staple", unit: "kg", onHand: "25.000", parLevel: "10.000", menuCode: "NASI-GORENG", location: "Dry storage" },
  { name: "Chicken meat", category: "Meat", unit: "kg", onHand: "8.500", parLevel: "5.000", menuCode: "SATE-AYAM", location: "Chiller" },
  { name: "Eggs", category: "Protein", unit: "pcs", onHand: "60.000", parLevel: "30.000", menuCode: "OMELETTE", location: "Chiller" },
  { name: "Potatoes", category: "Vegetable", unit: "kg", onHand: "0.000", parLevel: "5.000", menuCode: "FRIES", location: "Dry storage" },
  { name: "Sweet oranges", category: "Fruit", unit: "pcs", onHand: "-23.000", parLevel: "30.000", menuCode: "ORANGE-JUICE", location: "Chiller" },
] as const;

const restaurantTables = [
  { number: "T1", capacity: 2, location: TableLocation.INDOOR, status: TableStatus.AVAILABLE },
  { number: "T2", capacity: 2, location: TableLocation.INDOOR, status: TableStatus.AVAILABLE },
  { number: "T3", capacity: 4, location: TableLocation.INDOOR, status: TableStatus.OCCUPIED },
  { number: "T4", capacity: 4, location: TableLocation.INDOOR, status: TableStatus.AVAILABLE },
  { number: "T5", capacity: 4, location: TableLocation.INDOOR, status: TableStatus.AVAILABLE },
  { number: "T6", capacity: 2, location: TableLocation.INDOOR, status: TableStatus.OUT_OF_SERVICE, notes: "Chair needs replacement." },
  { number: "T7", capacity: 4, location: TableLocation.OUTDOOR, status: TableStatus.AVAILABLE },
  { number: "T8", capacity: 6, location: TableLocation.OUTDOOR, status: TableStatus.RESERVED, notes: "Reserved for guest lecturer." },
  { number: "T9", capacity: 8, location: TableLocation.PRIVATE, status: TableStatus.AVAILABLE },
] as const;

const reservations: Array<{
  reservationNo: string;
  guestFullName: (typeof guests)[number]["fullName"];
  roomTypeCode: RoomTypeCode;
  roomNumber: string | null;
  arrivalOffset: number;
  departureOffset: number;
  adults: number;
  children?: number;
  status: ReservationStatus;
  arrangementType: ArrangementType;
  reservationType: ReservationType;
  groupBookingId?: string;
  deposit?: number;
  notes?: string;
  seedPostedMeal?: boolean;
}> = [
  {
    reservationNo: "DEMO-RSV-001",
    guestFullName: "Sari Indah",
    roomTypeCode: "STD",
    roomNumber: "102",
    arrivalOffset: -6,
    departureOffset: -4,
    adults: 2,
    status: ReservationStatus.CHECKED_OUT,
    arrangementType: ArrangementType.RO,
    reservationType: ReservationType.INDIVIDUAL,
    deposit: 550000,
  },
  {
    reservationNo: "DEMO-RSV-002",
        guestFullName: "Rina Anggraini",
        roomTypeCode: "SUP",
        roomNumber: "203",
        arrivalOffset: -5,
        departureOffset: -2,
        adults: 2,
        children: 2,
        status: ReservationStatus.CHECKED_OUT,
        arrangementType: ArrangementType.BB,
    reservationType: ReservationType.INDIVIDUAL,
    deposit: 1250000,
  },
  {
    reservationNo: "DEMO-RSV-003",
    guestFullName: "Budi Santoso",
    roomTypeCode: "DLX",
    roomNumber: "105",
    arrivalOffset: -4,
    departureOffset: -1,
    adults: 2,
    status: ReservationStatus.CHECKED_OUT,
    arrangementType: ArrangementType.RO,
    reservationType: ReservationType.OTA,
    deposit: 850000,
  },
  {
    reservationNo: "DEMO-RSV-004",
    guestFullName: "Andi Pratama",
    roomTypeCode: "STD",
    roomNumber: "101",
    arrivalOffset: -2,
    departureOffset: 0,
    adults: 1,
    status: ReservationStatus.CHECKED_IN,
    arrangementType: ArrangementType.RO,
    reservationType: ReservationType.INDIVIDUAL,
    deposit: 550000,
  },
  {
    reservationNo: "DEMO-RSV-005",
        guestFullName: "Siti Nuraini",
        roomTypeCode: "DLX",
        roomNumber: "103",
        arrivalOffset: -1,
        departureOffset: 3,
        adults: 2,
        status: ReservationStatus.CHECKED_IN,
        arrangementType: ArrangementType.BB,
    reservationType: ReservationType.INDIVIDUAL,
    deposit: 850000,
    notes:
      "Late arrival, prepare a quiet room. Fresh towels only; guest dislikes strong fragrances.",
  },
  {
    reservationNo: "DEMO-RSV-006",
    guestFullName: "Hendra Kusuma",
    roomTypeCode: "DLX",
    roomNumber: "202",
    arrivalOffset: -3,
    departureOffset: 0,
    adults: 1,
    status: ReservationStatus.CHECKED_IN,
    arrangementType: ArrangementType.RO,
    reservationType: ReservationType.COMPANY,
    deposit: 850000,
    notes:
      "Company booking, billing contact to follow. Prioritize turnover; laptop stand on the desk belongs to the guest.",
  },
  {
    reservationNo: "DEMO-RSV-007",
        guestFullName: "Lina Marlina",
        roomTypeCode: "SUP",
        roomNumber: "203",
        arrivalOffset: 0,
        departureOffset: 4,
        adults: 2,
        children: 1,
        status: ReservationStatus.CHECKED_IN,
        arrangementType: ArrangementType.FB,
    reservationType: ReservationType.INDIVIDUAL,
    deposit: 1250000,
  },
  {
    reservationNo: "DEMO-RSV-008",
    guestFullName: "Tomi Wijaya",
    roomTypeCode: "STD",
    roomNumber: "301",
    arrivalOffset: -1,
    departureOffset: 5,
    adults: 1,
    status: ReservationStatus.CHECKED_IN,
    arrangementType: ArrangementType.RO,
    reservationType: ReservationType.INDIVIDUAL,
    deposit: 550000,
  },
  {
    reservationNo: "DEMO-RSV-009",
    guestFullName: "Budi Santoso",
    roomTypeCode: "DLX",
    roomNumber: "105",
    arrivalOffset: 0,
    departureOffset: 4,
    adults: 2,
    status: ReservationStatus.CONFIRMED,
    arrangementType: ArrangementType.RO,
    reservationType: ReservationType.INDIVIDUAL,
    deposit: 850000,
    notes:
      "ETA 14:30. Prepare a baby cot near the window and extra blankets.",
  },
  {
    reservationNo: "DEMO-RSV-010",
        guestFullName: "Sari Indah",
        roomTypeCode: "DLX",
        roomNumber: "201",
        arrivalOffset: 0,
        departureOffset: 6,
        adults: 2,
        status: ReservationStatus.CONFIRMED,
        arrangementType: ArrangementType.BB,
    reservationType: ReservationType.INDIVIDUAL,
    deposit: 850000,
    notes: "ETA 16:00. Prepare VIP amenity before arrival; check minibar seal.",
  },
  {
    reservationNo: "DEMO-RSV-011",
    guestFullName: "Rina Anggraini",
    roomTypeCode: "DLX",
    roomNumber: "204",
    arrivalOffset: 3,
    departureOffset: 5,
    adults: 1,
    status: ReservationStatus.CONFIRMED,
    arrangementType: ArrangementType.RO,
    reservationType: ReservationType.INDIVIDUAL,
    deposit: 850000,
  },
  {
    reservationNo: "DEMO-RSV-012",
    guestFullName: "Andi Pratama",
    roomTypeCode: "SUP",
    roomNumber: "302",
    arrivalOffset: 5,
    departureOffset: 9,
    adults: 2,
    children: 2,
    status: ReservationStatus.CONFIRMED,
    arrangementType: ArrangementType.RO,
    reservationType: ReservationType.INDIVIDUAL,
    deposit: 1250000,
  },
  {
    reservationNo: "DEMO-RSV-013",
        guestFullName: "Siti Nuraini",
        roomTypeCode: "SUP",
        roomNumber: "306",
        arrivalOffset: 7,
        departureOffset: 10,
        adults: 2,
        status: ReservationStatus.CONFIRMED,
        arrangementType: ArrangementType.BB,
    reservationType: ReservationType.INDIVIDUAL,
    deposit: 1250000,
  },
  {
    reservationNo: "DEMO-RSV-014",
    guestFullName: "Hendra Kusuma",
    roomTypeCode: "SUP",
    roomNumber: "304",
    arrivalOffset: 4,
    departureOffset: 8,
    adults: 1,
    status: ReservationStatus.CANCELLED,
    arrangementType: ArrangementType.RO,
    reservationType: ReservationType.INDIVIDUAL,
    notes: "Cancelled by guest before arrival.",
  },
  {
    reservationNo: "DEMO-GRP-A-001",
    guestFullName: "Andi Pratama",
    roomTypeCode: "STD",
    roomNumber: "303",
    arrivalOffset: 11,
    departureOffset: 14,
    adults: 2,
    status: ReservationStatus.CONFIRMED,
    arrangementType: ArrangementType.RO,
    reservationType: ReservationType.COMPANY,
    groupBookingId: "DEMO-GRP-INCLUSION-ALL",
    deposit: 550000,
  },
  {
    reservationNo: "DEMO-GRP-A-002",
    guestFullName: "Siti Nuraini",
    roomTypeCode: "SUP",
    roomNumber: "304",
    arrivalOffset: 11,
    departureOffset: 14,
    adults: 2,
    children: 1,
    status: ReservationStatus.CONFIRMED,
    arrangementType: ArrangementType.RO,
    reservationType: ReservationType.COMPANY,
    groupBookingId: "DEMO-GRP-INCLUSION-ALL",
    deposit: 1250000,
  },
  {
    reservationNo: "DEMO-GRP-A-003",
    guestFullName: "Budi Santoso",
    roomTypeCode: "STD",
    roomNumber: "305",
    arrivalOffset: 11,
    departureOffset: 14,
    adults: 1,
    status: ReservationStatus.CONFIRMED,
    arrangementType: ArrangementType.HB,
    reservationType: ReservationType.COMPANY,
    groupBookingId: "DEMO-GRP-INCLUSION-ALL",
    deposit: 550000,
  },
  {
    reservationNo: "DEMO-GRP-B-001",
    guestFullName: "Hendra Kusuma",
    roomTypeCode: "DLX",
    roomNumber: "206",
    arrivalOffset: 0,
    departureOffset: 3,
    adults: 2,
    status: ReservationStatus.CONFIRMED,
    arrangementType: ArrangementType.RO,
    reservationType: ReservationType.COMPANY,
    groupBookingId: "DEMO-GRP-INCLUSION-MIXED",
    deposit: 850000,
  },
  {
    reservationNo: "DEMO-GRP-B-002",
    guestFullName: "Lina Marlina",
    roomTypeCode: "SUP",
    roomNumber: "207",
    arrivalOffset: -1,
    departureOffset: 3,
    adults: 2,
    children: 1,
    status: ReservationStatus.CHECKED_IN,
    arrangementType: ArrangementType.HB,
    reservationType: ReservationType.COMPANY,
    groupBookingId: "DEMO-GRP-INCLUSION-MIXED",
    deposit: 1250000,
    seedPostedMeal: true,
  },
  {
    reservationNo: "DEMO-GRP-B-003",
    guestFullName: "Tomi Wijaya",
    roomTypeCode: "DLX",
    roomNumber: "208",
    arrivalOffset: 0,
    departureOffset: 3,
    adults: 2,
    status: ReservationStatus.CANCELLED,
    arrangementType: ArrangementType.FB,
    reservationType: ReservationType.COMPANY,
    groupBookingId: "DEMO-GRP-INCLUSION-MIXED",
    notes: "Cancelled for the mixed-status group booking fixture.",
  },
];

function dateFromOffset(today: Date, offset: number) {
  return new Date(addDateOnlyDays(today, offset).getTime() + 12 * 60 * 60 * 1000);
}

function localNoonForDateOnly(date: Date) {
  return new Date(`${date.toISOString().slice(0, 10)}T12:00:00`);
}

function purposeOfVisitForReservation(index: number) {
  return purposeOfVisitPool[index % purposeOfVisitPool.length];
}

function hoursAgo(hours: number) {
  const date = new Date();
  date.setHours(date.getHours() - hours);

  return date;
}

function minutesAgo(minutes: number) {
  const date = new Date();
  date.setMinutes(date.getMinutes() - minutes);

  return date;
}

function activityTimestamp(todayStart: Date, dayOffset: number, hour: number, minute = 0) {
  const businessDayStart = addDays(todayStart, dayOffset);

  return new Date(
    businessDayStart.getTime() + (hour * 60 + minute) * 60 * 1000,
  );
}

async function getDemoPasswordHash(username: string, password: string) {
  const existingUser = await prisma.user.findUnique({
    where: { username },
    select: { passwordHash: true },
  });

  if (existingUser) {
    const passwordMatches = await compare(password, existingUser.passwordHash);

    if (passwordMatches) {
      return existingUser.passwordHash;
    }
  }

  return hash(password, PASSWORD_COST);
}

async function seedAdditionalFrontOfficeUsers() {
  const role = await prisma.role.findUniqueOrThrow({ where: { code: "FO" } });

  for (const userToSeed of additionalFrontOfficeUsers) {
    const passwordHash = await getDemoPasswordHash(
      userToSeed.username,
      userToSeed.password,
    );

    const user = await prisma.user.upsert({
      where: { username: userToSeed.username },
      create: {
        username: userToSeed.username,
        fullName: userToSeed.fullName,
        passwordHash,
        isActive: true,
      },
      update: {
        fullName: userToSeed.fullName,
        passwordHash,
        isActive: true,
      },
    });

    await prisma.userRole.upsert({
      where: {
        userId_roleId: {
          userId: user.id,
          roleId: role.id,
        },
      },
      create: {
        userId: user.id,
        roleId: role.id,
      },
      update: {},
    });
  }

  const foUsers = await prisma.user.findMany({
    where: {
      username: {
        in: ["fo1", ...additionalFrontOfficeUsers.map((user) => user.username)],
      },
    },
    orderBy: { username: "asc" },
    select: { id: true, username: true, fullName: true },
  });

  console.log(
    `✓ seeded ${additionalFrontOfficeUsers.length} additional FO demo users (${foUsers
      .map((user) => user.username)
      .join(", ")})`,
  );

  return foUsers;
}

async function findSeedUser() {
  const foUser = await prisma.user.findUnique({ where: { username: "fo1" } });

  if (!foUser) {
    throw new Error(
      "Run the main Prisma seed first so demo data can be attributed to fo1.",
    );
  }

  return foUser;
}

async function findHousekeepingUser() {
  const hkUser = await prisma.user.findUnique({ where: { username: "hk1" } });

  if (!hkUser) {
    throw new Error(
      "Run the main Prisma seed first so housekeeping logs can be attributed to hk1.",
    );
  }

  return hkUser;
}

async function findSecondHousekeepingUser() {
  const hkUser = await prisma.user.findUnique({ where: { username: "hk2" } });

  if (!hkUser) {
    throw new Error(
      "Run the main Prisma seed first so floor-1 assignments can be attributed to hk2.",
    );
  }

  return hkUser;
}

async function findFoodBeverageUser() {
  const fbUser = await prisma.user.findUnique({ where: { username: "fb1" } });

  if (!fbUser) {
    throw new Error(
      "Run the main Prisma seed first so F&B orders can be attributed to fb1.",
    );
  }

  return fbUser;
}

async function findAccountingUser() {
  const accUser = await prisma.user.findUnique({ where: { username: "acc1" } });

  if (!accUser) {
    throw new Error(
      "Run the main Prisma seed first so night audits can be attributed to acc1.",
    );
  }

  return accUser;
}

function computeFbAmounts(
  itemSeeds: Array<{ quantity: number; unitPrice: number }>,
  hotelSettings: { serviceChargePercent: unknown; taxPercent: unknown },
) {
  const subtotal = itemSeeds.reduce(
    (sum, item) => sum + item.quantity * item.unitPrice,
    0,
  );
  const serviceCharge =
    subtotal * (Number(hotelSettings.serviceChargePercent) / 100);
  const tax = (subtotal + serviceCharge) * (Number(hotelSettings.taxPercent) / 100);

  return {
    subtotal: Math.round(subtotal),
    serviceCharge: Math.round(serviceCharge),
    tax: Math.round(tax),
    total: Math.round(subtotal + serviceCharge + tax),
  };
}

async function seedHousekeepingLogs({
  roomsByNumber,
  updatedById,
  inspectedById,
}: {
  roomsByNumber: Map<string, { id: number }>;
  updatedById: number;
  inspectedById: number;
}) {
  const seededRoomIds = [...roomsByNumber.values()].map((room) => room.id);

  await prisma.housekeepingLog.deleteMany({
    where: { roomId: { in: seededRoomIds } },
  });

  for (const [number, status] of Object.entries(hkRoomStatuses)) {
    const room = roomsByNumber.get(number);

    if (!room) {
      throw new Error(`Missing room ${number} for HK demo logs.`);
    }

    await prisma.room.update({
      where: { id: room.id },
      data: { status },
    });
  }

  type HousekeepingLogSeed = {
    roomNumber: string;
    oldStatus: RoomStatus;
    newStatus: RoomStatus;
    note?: string | null;
    updatedAt: Date;
    updatedById?: number;
  };

  const logSeeds: HousekeepingLogSeed[] = [
    {
      roomNumber: "101",
      oldStatus: RoomStatus.VC,
      newStatus: RoomStatus.OC,
      note: "Guest checked in, room occupied.",
      updatedAt: hoursAgo(44),
    },
    {
      roomNumber: "102",
      oldStatus: RoomStatus.OC,
      newStatus: RoomStatus.OD,
      note: "Guest in-house, turn-down service required.",
      updatedAt: hoursAgo(62),
    },
    {
      roomNumber: "102",
      oldStatus: RoomStatus.OD,
      newStatus: RoomStatus.VCU,
      note: "No issues found.",
      updatedAt: hoursAgo(27),
    },
    {
      roomNumber: "102",
      oldStatus: RoomStatus.VCU,
      newStatus: RoomStatus.VD,
      note: "Floor still wet.",
      updatedAt: minutesAgo(26 * 60 + 45),
      updatedById: inspectedById,
    },
    {
      roomNumber: "103",
      oldStatus: RoomStatus.VC,
      newStatus: RoomStatus.OC,
      note: "Guest checked in, room occupied.",
      updatedAt: hoursAgo(29),
    },
    {
      roomNumber: "106",
      oldStatus: RoomStatus.VD,
      newStatus: RoomStatus.VCU,
      note: "Cleaning completed.",
      updatedAt: hoursAgo(35),
    },
    {
      roomNumber: "108",
      oldStatus: RoomStatus.VC,
      newStatus: RoomStatus.OOO,
      note: "AC not cooling, awaiting engineering.",
      updatedAt: hoursAgo(51),
    },
    {
      roomNumber: "202",
      oldStatus: RoomStatus.VC,
      newStatus: RoomStatus.OC,
      note: "Corporate guest checked in.",
      updatedAt: hoursAgo(53),
    },
    {
      roomNumber: "203",
      oldStatus: RoomStatus.VC,
      newStatus: RoomStatus.OC,
      note: "Family room occupied.",
      updatedAt: hoursAgo(19),
    },
    {
      roomNumber: "204",
      oldStatus: RoomStatus.OC,
      newStatus: RoomStatus.VD,
      note: "Check-out completed, prioritize for next arrival.",
      updatedAt: hoursAgo(23),
    },
    {
      roomNumber: "205",
      oldStatus: RoomStatus.VD,
      newStatus: RoomStatus.VCU,
      note: null,
      updatedAt: hoursAgo(48),
    },
    {
      roomNumber: "301",
      oldStatus: RoomStatus.OC,
      newStatus: RoomStatus.OD,
      note: "Guest requested afternoon cleaning; prioritize due to imminent departure.",
      updatedAt: hoursAgo(5),
    },
    {
      roomNumber: "307",
      oldStatus: RoomStatus.OC,
      newStatus: RoomStatus.VD,
      note: "Room vacant after group check-out.",
      updatedAt: hoursAgo(31),
    },
    {
      roomNumber: "307",
      oldStatus: RoomStatus.VD,
      newStatus: RoomStatus.VCU,
      note: "AC slightly noisy; reported.",
      updatedAt: minutesAgo(30 * 60 + 30),
    },
    {
      roomNumber: "307",
      oldStatus: RoomStatus.VCU,
      newStatus: RoomStatus.VD,
      note: "Linen not yet changed.",
      updatedAt: hoursAgo(30),
      updatedById: inspectedById,
    },
    {
      roomNumber: "201",
      oldStatus: RoomStatus.VD,
      newStatus: RoomStatus.VCU,
      note: "Turnover completed for VIP arrival.",
      updatedAt: minutesAgo(270),
    },
    {
      roomNumber: "201",
      oldStatus: RoomStatus.VCU,
      newStatus: RoomStatus.VC,
      note: "Inspection passed.",
      updatedAt: hoursAgo(4),
      updatedById: inspectedById,
    },
  ];

  const logData = logSeeds.map((log) => {
    const room = roomsByNumber.get(log.roomNumber);

    if (!room) {
      throw new Error(`Missing room ${log.roomNumber} for HK log.`);
    }

    return {
      roomId: room.id,
      oldStatus: log.oldStatus,
      newStatus: log.newStatus,
      note: log.note ?? null,
      updatedById: log.updatedById ?? updatedById,
      updatedAt: log.updatedAt,
    };
  });

  await prisma.housekeepingLog.createMany({ data: logData });

  console.log(
    `✓ seeded ${logData.length} housekeeping log entries across ${Object.keys(hkRoomStatuses).length} rooms`,
  );
}

async function seedHousekeepingListDemo({
  roomsByNumber,
  primaryHousekeeperId,
  secondaryHousekeeperId,
  inspectedById,
  date,
}: {
  roomsByNumber: Map<string, { id: number }>;
  primaryHousekeeperId: number;
  secondaryHousekeeperId: number;
  inspectedById: number;
  date: Date;
}) {
  const seededRoomIds = [...roomsByNumber.values()].map((room) => room.id);
  // hk2 owns the floor-1 worklist (a VD turnover, an OD stayover, plus already
  // clean / awaiting-inspection rooms) so the housekeeper "My Rooms" view has a
  // room in each priority group; hk1 keeps the upper floors.
  const assignmentsByHousekeeper: Array<{
    housekeeperId: number;
    roomNumbers: string[];
  }> = [
    {
      housekeeperId: secondaryHousekeeperId,
      roomNumbers: ["101", "102", "103", "105", "106"],
    },
    {
      housekeeperId: primaryHousekeeperId,
      roomNumbers: ["201", "202", "204", "205", "301", "307"],
    },
  ];

  await prisma.housekeepingAssignment.deleteMany({
    where: { date, roomId: { in: seededRoomIds } },
  });
  await prisma.cleaningSession.deleteMany({
    where: { date, roomId: { in: seededRoomIds } },
  });

  await prisma.housekeepingAssignment.createMany({
    data: assignmentsByHousekeeper.flatMap(({ housekeeperId, roomNumbers }) =>
      roomNumbers.map((roomNumber) => {
        const room = roomsByNumber.get(roomNumber);

        if (!room) {
          throw new Error(`Missing room ${roomNumber} for HK assignment seed.`);
        }

        return {
          roomId: room.id,
          housekeeperId,
          date,
        };
      }),
    ),
  });

  function roomIdForSession(roomNumber: string) {
    const room = roomsByNumber.get(roomNumber);

    if (!room) {
      throw new Error(`Missing room ${roomNumber} for HK cleaning session seed.`);
    }

    return room.id;
  }

  await prisma.cleaningSession.createMany({
    data: [
      {
        roomId: roomIdForSession("204"),
        housekeeperId: primaryHousekeeperId,
        date,
        startedAt: minutesAgo(55),
        finishedAt: null,
        inspectedAt: null,
        inspectedById: null,
      },
      {
        roomId: roomIdForSession("106"),
        housekeeperId: secondaryHousekeeperId,
        date,
        startedAt: hoursAgo(35),
        finishedAt: hoursAgo(34),
        inspectedAt: null,
        inspectedById: null,
      },
      {
        roomId: roomIdForSession("205"),
        housekeeperId: primaryHousekeeperId,
        date,
        startedAt: hoursAgo(48),
        finishedAt: hoursAgo(47),
        inspectedAt: null,
        inspectedById: null,
      },
      {
        roomId: roomIdForSession("201"),
        housekeeperId: primaryHousekeeperId,
        date,
        startedAt: hoursAgo(5),
        finishedAt: minutesAgo(270),
        inspectedAt: hoursAgo(4),
        inspectedById,
      },
      {
        roomId: roomIdForSession("102"),
        housekeeperId: secondaryHousekeeperId,
        date,
        startedAt: hoursAgo(28),
        finishedAt: hoursAgo(27),
        inspectedAt: minutesAgo(26 * 60 + 45),
        inspectedById,
      },
      {
        roomId: roomIdForSession("307"),
        housekeeperId: primaryHousekeeperId,
        date,
        startedAt: hoursAgo(31),
        finishedAt: minutesAgo(30 * 60 + 30),
        inspectedAt: hoursAgo(30),
        inspectedById,
      },
    ],
  });

  const assignmentCount = assignmentsByHousekeeper.reduce(
    (total, group) => total + group.roomNumbers.length,
    0,
  );

  console.log(
    `✓ seeded ${assignmentCount} HK list assignments and cleaning sessions`,
  );
}

async function seedLinenBatches(recordedById: number, receivedById: number) {
  const batches = [
    {
      batchCode: "DEMO-LINEN-001",
      itemType: LinenItemType.BED_SHEET,
      sentQuantity: 40,
      receivedQuantity: 37,
      damagedQuantity: 2,
      status: LinenBatchStatus.CLEAN,
      vendor: "Laundry Mitra Bandung",
      notes: "Reconciliation complete: 37 clean, 2 damaged, 1 lost.",
      sentAt: hoursAgo(72),
      completedAt: hoursAgo(24),
      receivedById,
    },
    {
      batchCode: "DEMO-LINEN-002",
      itemType: LinenItemType.BATH_TOWEL,
      sentQuantity: 30,
      receivedQuantity: null,
      damagedQuantity: 0,
      status: LinenBatchStatus.WASHING,
      vendor: "Laundry Mitra Bandung",
      notes: "Being washed by external laundry provider.",
      sentAt: hoursAgo(24),
      completedAt: null,
      receivedById: null,
    },
    {
      batchCode: "DEMO-LINEN-003",
      itemType: LinenItemType.PILLOW_CASE,
      sentQuantity: 50,
      receivedQuantity: null,
      damagedQuantity: 0,
      status: LinenBatchStatus.SENT,
      vendor: "Laundry Mitra Bandung",
      notes: "Dispatched, awaiting washing process.",
      sentAt: hoursAgo(2),
      completedAt: null,
      receivedById: null,
    },
  ];

  // Upsert only these fixtures; no unrelated batches or User FK targets are deleted.
  await prisma.$transaction(
    batches.map((batch) =>
      prisma.linenBatch.upsert({
        where: { batchCode: batch.batchCode },
        create: { ...batch, recordedById },
        update: { ...batch, recordedById },
      }),
    ),
  );
  console.log("✓ seeded 3 linen batches (clean, washing, sent)");
}

async function seedLostFoundItems({
  roomsByNumber,
  housekeepingUserId,
  secondHousekeepingUserId,
  frontOfficeUserId,
}: {
  roomsByNumber: Map<string, { id: number }>;
  housekeepingUserId: number;
  secondHousekeepingUserId: number;
  frontOfficeUserId: number;
}) {
  function roomId(roomNumber: string) {
    const room = roomsByNumber.get(roomNumber);

    if (!room) {
      throw new Error(`Missing room ${roomNumber} for Lost & Found seed.`);
    }

    return room.id;
  }

  const fixtures: Array<
    Omit<Prisma.LostFoundItemCreateManyInput, "referenceCode" | "createdAt"> & {
      createdAt: Date;
    }
  > = [
      {
        roomId: roomId("102"),

        category: LostFoundCategory.ELECTRONICS,
        locationDetails: "Beside the bed",
        description: "Black phone charger left beside the bed",
        foundById: secondHousekeepingUserId,
        status: LostFoundStatus.UNCLAIMED,
        createdAt: minutesAgo(90),
      },
      {
        roomId: roomId("301"),

        category: LostFoundCategory.CLOTHING,
        locationDetails: "Wardrobe",
        description: "Blue denim jacket left in wardrobe",
        foundById: housekeepingUserId,
        status: LostFoundStatus.UNCLAIMED,
        createdAt: hoursAgo(5),
      },
      {
        roomId: null,

        category: LostFoundCategory.OTHER,
        locationDetails: "Lobby lounge",
        description: "Silver water bottle found in lobby lounge",
        foundById: frontOfficeUserId,
        status: LostFoundStatus.RETURNED,
        returnedAt: minutesAgo(25),
        returnedById: frontOfficeUserId,
        claimantName: "Demo Guest",
        claimantPhone: "000000000000",
        claimantIdNumber: "DEMO-ID-0003",
        resolution: "Returned to guest after identity verification at front desk",
        createdAt: hoursAgo(6),
      },
      {

        category: LostFoundCategory.ACCESSORIES,
        roomId: null,
        locationDetails: "Lobby umbrella stand",
        description: "Broken umbrella unclaimed after retention period",
        foundById: housekeepingUserId,
        status: LostFoundStatus.DISPOSED,
        disposedById: housekeepingUserId,
        disposedAt: hoursAgo(1),
        disposalReason: "Retention period expired; item damaged and unusable",
        createdAt: addDays(new Date(), -90),
      },
  ];
  // Match previous seed wording without rewriting existing Lost & Found records.
  const legacyDescriptions: Record<string, string[]> = {
    "Black phone charger left beside the bed": [
      "Pengisi daya ponsel hitam tertinggal di samping tempat tidur",
      "Phone charger hitam tertinggal di samping tempat tidur",
    ],
    "Blue denim jacket left in wardrobe": [
      "Jaket denim biru tertinggal di lemari pakaian",
    ],
    "Silver water bottle found in lobby lounge": [
      "Botol minum perak ditemukan di area duduk lobi",
      "Botol minum silver ditemukan di area duduk lobby",
    ],
    "Broken umbrella unclaimed after retention period": [
      "Payung rusak tidak diambil setelah masa penyimpanan",
    ],
  };

  await prisma.$transaction(async (tx) => {
    // Block competing inserts while checking fixture identity and allocating suffixes.
    await tx.$executeRaw`LOCK TABLE "lost_found_item" IN SHARE ROW EXCLUSIVE MODE`;
    const references = await tx.lostFoundItem.findMany({
      select: { referenceCode: true },
    });
    const maxSequenceByMonth = new Map<string, bigint>();
    for (const { referenceCode } of references) {
      const match = /^LF-(\d{4})-(\d{4,})$/.exec(referenceCode);
      if (!match) continue;
      const sequence = BigInt(match[2]);
      if (sequence > (maxSequenceByMonth.get(match[1]) ?? BigInt(0))) {
        maxSequenceByMonth.set(match[1], sequence);
      }
    }

    for (const fixture of fixtures) {
      const legacyDescription = legacyDescriptions[fixture.description];
      const existing = await tx.lostFoundItem.findFirst({
        where: {
          roomId: fixture.roomId,
          foundById: fixture.foundById,
          description: {
            in: legacyDescription
              ? [fixture.description, ...legacyDescription]
              : [fixture.description],
          },
        },
        select: { id: true },
      });
      if (existing) continue;

      const hotelDate = hotelTodayDateOnly(fixture.createdAt);
      const month = hotelDate.toISOString().slice(2, 7).replace("-", "");
      const sequence = (maxSequenceByMonth.get(month) ?? BigInt(0)) + BigInt(1);
      const referenceCode = `LF-${month}-${sequence.toString().padStart(4, "0")}`;
      await tx.lostFoundItem.create({ data: { ...fixture, referenceCode } });
      maxSequenceByMonth.set(month, sequence);
    }
  }, { timeout: 20000 });

  console.log("✓ ensured 4 lost & found demo fixtures (existing records preserved)");
}

type FrontOfficeUserSeed = Awaited<
  ReturnType<typeof seedAdditionalFrontOfficeUsers>
>[number];

type DemoActivitySeed = {
  username: string;
  action: ActivityAction;
  dayOffset: number;
  hour: number;
  minute?: number;
  reservationNo: string;
  amount?: number;
  method?: PaymentMethod;
  article?: string;
  note?: string;
};

async function seedFrontOfficeActivityLogs({
  frontOfficeUsers,
  todayStart,
}: {
  frontOfficeUsers: FrontOfficeUserSeed[];
  todayStart: Date;
}) {
  const usersByUsername = new Map(
    frontOfficeUsers.map((user) => [user.username, user]),
  );
  const seededReservations = await prisma.reservation.findMany({
    where: {
      reservationNo: { in: reservations.map((reservation) => reservation.reservationNo) },
    },
    select: {
      id: true,
      reservationNo: true,
      roomId: true,
      folio: { select: { id: true, folioNo: true } },
    },
  });
  const reservationsByNo = new Map(
    seededReservations.map((reservation) => [reservation.reservationNo, reservation]),
  );

  const activitySeeds: DemoActivitySeed[] = [
    { username: "fo1", action: ActivityAction.CHECK_IN_COMPLETED, dayOffset: 0, hour: 8, minute: 20, reservationNo: "DEMO-RSV-007", note: "Early family arrival" },
    { username: "fo1", action: ActivityAction.PAYMENT_RECORDED, dayOffset: 0, hour: 9, minute: 5, reservationNo: "DEMO-RSV-004", amount: 550000, method: PaymentMethod.CARD },
    { username: "fo1", action: ActivityAction.FOLIO_CHARGE_POSTED, dayOffset: 0, hour: 10, minute: 40, reservationNo: "DEMO-RSV-008", amount: 45000, article: "MINIBAR" },
    { username: "fo2", action: ActivityAction.RESERVATION_CREATED, dayOffset: 0, hour: 11, minute: 15, reservationNo: "DEMO-RSV-010", note: "Phone booking, VIP amenity requested" },
    { username: "fo2", action: ActivityAction.PAYMENT_RECORDED, dayOffset: 0, hour: 12, minute: 35, reservationNo: "DEMO-RSV-010", amount: 425000, method: PaymentMethod.TRANSFER },
    { username: "fo3", action: ActivityAction.CHECK_IN_COMPLETED, dayOffset: 0, hour: 14, minute: 10, reservationNo: "DEMO-RSV-008", note: "Walk-in single guest" },
    { username: "fo4", action: ActivityAction.CHECK_OUT_COMPLETED, dayOffset: 0, hour: 16, minute: 45, reservationNo: "DEMO-RSV-006", note: "Corporate guest late checkout" },
    { username: "fo4", action: ActivityAction.PAYMENT_RECORDED, dayOffset: 0, hour: 17, minute: 5, reservationNo: "DEMO-RSV-006", amount: 935000, method: PaymentMethod.CASH },

    { username: "fo1", action: ActivityAction.CHECK_IN_COMPLETED, dayOffset: -1, hour: 7, minute: 50, reservationNo: "DEMO-RSV-004" },
    { username: "fo1", action: ActivityAction.CHECK_IN_COMPLETED, dayOffset: -1, hour: 10, minute: 25, reservationNo: "DEMO-RSV-005" },
    { username: "fo1", action: ActivityAction.FOLIO_CHARGE_POSTED, dayOffset: -1, hour: 13, minute: 35, reservationNo: "DEMO-RSV-004", amount: 75000, article: "BREAKFAST" },
    { username: "fo2", action: ActivityAction.RESERVATION_CREATED, dayOffset: -1, hour: 9, minute: 10, reservationNo: "DEMO-RSV-011" },
    { username: "fo2", action: ActivityAction.RESERVATION_UPDATED, dayOffset: -1, hour: 15, minute: 20, reservationNo: "DEMO-RSV-011", note: "Adjusted ETA and room preference" },
    { username: "fo3", action: ActivityAction.PAYMENT_RECORDED, dayOffset: -1, hour: 18, minute: 30, reservationNo: "DEMO-RSV-003", amount: 850000, method: PaymentMethod.TRANSFER },
    { username: "fo4", action: ActivityAction.FOLIO_CHARGE_POSTED, dayOffset: -1, hour: 19, minute: 5, reservationNo: "DEMO-RSV-005", amount: 50000, article: "LAUNDRY" },

    { username: "fo1", action: ActivityAction.CHECK_IN_COMPLETED, dayOffset: -2, hour: 8, minute: 45, reservationNo: "DEMO-RSV-006" },
    { username: "fo1", action: ActivityAction.CHECK_OUT_COMPLETED, dayOffset: -2, hour: 11, minute: 25, reservationNo: "DEMO-RSV-002" },
    { username: "fo1", action: ActivityAction.PAYMENT_RECORDED, dayOffset: -2, hour: 11, minute: 40, reservationNo: "DEMO-RSV-002", amount: 4312500, method: PaymentMethod.CARD },
    { username: "fo2", action: ActivityAction.RESERVATION_CREATED, dayOffset: -2, hour: 12, minute: 10, reservationNo: "DEMO-RSV-012" },
    { username: "fo2", action: ActivityAction.FOLIO_CHARGE_POSTED, dayOffset: -2, hour: 20, minute: 15, reservationNo: "DEMO-RSV-006", amount: 175000, article: "DINNER" },
    { username: "fo4", action: ActivityAction.CHECK_IN_COMPLETED, dayOffset: -2, hour: 15, minute: 30, reservationNo: "DEMO-RSV-006" },

    { username: "fo1", action: ActivityAction.CHECK_IN_COMPLETED, dayOffset: -3, hour: 8, minute: 5, reservationNo: "DEMO-RSV-004" },
    { username: "fo1", action: ActivityAction.FOLIO_CHARGE_POSTED, dayOffset: -3, hour: 16, minute: 10, reservationNo: "DEMO-RSV-004", amount: 45000, article: "MINIBAR" },
    { username: "fo2", action: ActivityAction.RESERVATION_CREATED, dayOffset: -3, hour: 10, minute: 45, reservationNo: "DEMO-RSV-013" },
    { username: "fo2", action: ActivityAction.PAYMENT_RECORDED, dayOffset: -3, hour: 13, minute: 15, reservationNo: "DEMO-RSV-013", amount: 625000, method: PaymentMethod.TRANSFER },
    { username: "fo3", action: ActivityAction.RESERVATION_CREATED, dayOffset: -3, hour: 14, minute: 35, reservationNo: "DEMO-RSV-009" },

    { username: "fo1", action: ActivityAction.CHECK_OUT_COMPLETED, dayOffset: -4, hour: 10, minute: 50, reservationNo: "DEMO-RSV-001" },
    { username: "fo1", action: ActivityAction.PAYMENT_RECORDED, dayOffset: -4, hour: 11, minute: 5, reservationNo: "DEMO-RSV-001", amount: 1265000, method: PaymentMethod.CASH },
    { username: "fo2", action: ActivityAction.RESERVATION_CANCELLED, dayOffset: -4, hour: 16, minute: 20, reservationNo: "DEMO-RSV-014", note: "Guest cancelled before arrival" },
    { username: "fo4", action: ActivityAction.RESERVATION_CREATED, dayOffset: -4, hour: 17, minute: 10, reservationNo: "DEMO-RSV-010" },

    { username: "fo1", action: ActivityAction.CHECK_IN_COMPLETED, dayOffset: -5, hour: 9, minute: 20, reservationNo: "DEMO-RSV-002" },
    { username: "fo2", action: ActivityAction.RESERVATION_CREATED, dayOffset: -5, hour: 13, minute: 55, reservationNo: "DEMO-RSV-009" },
    { username: "fo3", action: ActivityAction.FOLIO_CHARGE_POSTED, dayOffset: -5, hour: 18, minute: 45, reservationNo: "DEMO-RSV-002", amount: 150000, article: "LUNCH" },
    { username: "fo4", action: ActivityAction.PAYMENT_RECORDED, dayOffset: -5, hour: 19, minute: 10, reservationNo: "DEMO-RSV-002", amount: 1250000, method: PaymentMethod.CARD },

    { username: "fo1", action: ActivityAction.CHECK_IN_COMPLETED, dayOffset: -6, hour: 8, minute: 35, reservationNo: "DEMO-RSV-001" },
    { username: "fo2", action: ActivityAction.RESERVATION_CREATED, dayOffset: -6, hour: 11, minute: 25, reservationNo: "DEMO-RSV-012" },
    { username: "fo3", action: ActivityAction.PAYMENT_RECORDED, dayOffset: -6, hour: 15, minute: 40, reservationNo: "DEMO-RSV-001", amount: 550000, method: PaymentMethod.TRANSFER },

    { username: "fo1", action: ActivityAction.CHECK_IN_COMPLETED, dayOffset: -9, hour: 8, minute: 15, reservationNo: "DEMO-RSV-004" },
    { username: "fo1", action: ActivityAction.PAYMENT_RECORDED, dayOffset: -10, hour: 12, minute: 5, reservationNo: "DEMO-RSV-004", amount: 275000, method: PaymentMethod.CASH },
    { username: "fo2", action: ActivityAction.RESERVATION_CREATED, dayOffset: -11, hour: 10, minute: 30, reservationNo: "DEMO-RSV-011" },
    { username: "fo2", action: ActivityAction.RESERVATION_CREATED, dayOffset: -13, hour: 14, minute: 45, reservationNo: "DEMO-RSV-012" },
    { username: "fo3", action: ActivityAction.CHECK_OUT_COMPLETED, dayOffset: -14, hour: 10, minute: 10, reservationNo: "DEMO-RSV-003" },
    { username: "fo4", action: ActivityAction.FOLIO_CHARGE_POSTED, dayOffset: -15, hour: 18, minute: 25, reservationNo: "DEMO-RSV-005", amount: 75000, article: "BREAKFAST" },
    { username: "fo1", action: ActivityAction.CHECK_IN_COMPLETED, dayOffset: -17, hour: 9, minute: 5, reservationNo: "DEMO-RSV-005" },
    { username: "fo2", action: ActivityAction.PAYMENT_RECORDED, dayOffset: -18, hour: 15, minute: 55, reservationNo: "DEMO-RSV-011", amount: 850000, method: PaymentMethod.TRANSFER },
    { username: "fo3", action: ActivityAction.RESERVATION_CREATED, dayOffset: -21, hour: 11, minute: 40, reservationNo: "DEMO-RSV-013" },
    { username: "fo4", action: ActivityAction.CHECK_IN_COMPLETED, dayOffset: -23, hour: 13, minute: 10, reservationNo: "DEMO-RSV-008" },
    { username: "fo1", action: ActivityAction.FOLIO_CHARGE_POSTED, dayOffset: -25, hour: 20, minute: 5, reservationNo: "DEMO-RSV-004", amount: 50000, article: "LAUNDRY" },
    { username: "fo2", action: ActivityAction.RESERVATION_CREATED, dayOffset: -28, hour: 9, minute: 50, reservationNo: "DEMO-RSV-010" },

    { username: "fo1", action: ActivityAction.CHECK_IN_COMPLETED, dayOffset: -36, hour: 8, minute: 55, reservationNo: "DEMO-RSV-001" },
    { username: "fo2", action: ActivityAction.RESERVATION_CREATED, dayOffset: -39, hour: 10, minute: 20, reservationNo: "DEMO-RSV-009" },
    { username: "fo4", action: ActivityAction.PAYMENT_RECORDED, dayOffset: -42, hour: 16, minute: 35, reservationNo: "DEMO-RSV-003", amount: 1700000, method: PaymentMethod.CARD },
    { username: "fo1", action: ActivityAction.CHECK_OUT_COMPLETED, dayOffset: -48, hour: 11, minute: 15, reservationNo: "DEMO-RSV-002" },
    { username: "fo3", action: ActivityAction.FOLIO_CHARGE_POSTED, dayOffset: -52, hour: 19, minute: 45, reservationNo: "DEMO-RSV-002", amount: 175000, article: "DINNER" },
    { username: "fo2", action: ActivityAction.RESERVATION_CREATED, dayOffset: -58, hour: 12, minute: 25, reservationNo: "DEMO-RSV-012" },
  ];

  await prisma.activityLog.deleteMany({
    where: {
      metadata: {
        path: ["seed"],
        equals: FO_ACTIVITY_SEED_TAG,
      },
    },
  });

  const activityData = activitySeeds.map((seed) => {
    const user = usersByUsername.get(seed.username);
    const reservation = reservationsByNo.get(seed.reservationNo);

    if (!user) {
      throw new Error(`Missing FO user ${seed.username} for activity seed.`);
    }

    if (!reservation) {
      throw new Error(`Missing reservation ${seed.reservationNo} for activity seed.`);
    }

    const metadata = {
      seed: FO_ACTIVITY_SEED_TAG,
      reservationNo: seed.reservationNo,
      ...(seed.amount !== undefined ? { amount: seed.amount } : {}),
      ...(seed.method !== undefined ? { method: seed.method } : {}),
      ...(seed.article !== undefined ? { article: seed.article } : {}),
      ...(seed.note !== undefined ? { note: seed.note } : {}),
    } satisfies Prisma.InputJsonObject;

    return {
      userId: user.id,
      action: seed.action,
      createdAt: activityTimestamp(
        todayStart,
        seed.dayOffset,
        seed.hour,
        seed.minute,
      ),
      reservationId: reservation.id,
      folioId: reservation.folio?.id ?? null,
      roomId: reservation.roomId,
      metadata,
    };
  });

  await prisma.activityLog.createMany({ data: activityData });

  const perStaff = activitySeeds.reduce<Record<string, number>>((counts, seed) => {
    counts[seed.username] = (counts[seed.username] ?? 0) + 1;
    return counts;
  }, {});
  const oldest = activityData
    .map((activity) => activity.createdAt)
    .sort((first, second) => first.getTime() - second.getTime())[0];
  const newest = activityData
    .map((activity) => activity.createdAt)
    .sort((first, second) => second.getTime() - first.getTime())[0];

  console.log(
    `✓ seeded ${activityData.length} FO ActivityLog rows (${Object.entries(perStaff)
      .map(([username, count]) => `${username}: ${count}`)
      .join(", ")})`,
  );
  console.log(
    `✓ FO ActivityLog time spread ${oldest.toISOString()} -> ${newest.toISOString()}`,
  );
}

async function main() {
  try {
    const today = hotelTodayDateOnly();
    const { start: todayTimestampStart } = hotelTodayTimestampRange();
    const createdBy = await findSeedUser();
    const frontOfficeUsers = await seedAdditionalFrontOfficeUsers();
    const housekeepingUser = await findHousekeepingUser();
    const secondHousekeepingUser = await findSecondHousekeepingUser();
    const fbUser = await findFoodBeverageUser();
    const accountingUser = await findAccountingUser();
    const roomTypesByCode = new Map<RoomTypeCode, { id: number; baseRate: unknown }>();
    const roomsByNumber = new Map<string, { id: number }>();
    const guestsByFullName = new Map<string, { id: number }>();
    let grcCheckedInCount = 0;
    let grcCheckedOutCount = 0;

    for (const roomType of roomTypes) {
      const seededRoomType = await prisma.roomType.upsert({
        where: { code: roomType.code },
        create: {
          code: roomType.code,
          name: roomType.name,
          capacity: roomType.capacity,
          baseRate: roomType.baseRate,
        },
        update: {
          name: roomType.name,
          capacity: roomType.capacity,
          baseRate: roomType.baseRate,
        },
      });

      roomTypesByCode.set(roomType.code, {
        id: seededRoomType.id,
        baseRate: seededRoomType.baseRate,
      });
    }

    console.log(`✓ seeded ${roomTypes.length} room types`);

    for (const room of rooms) {
      const roomType = roomTypesByCode.get(room.roomTypeCode);

      if (!roomType) {
        throw new Error(`Missing room type ${room.roomTypeCode}`);
      }

      const seededRoom = await prisma.room.upsert({
        where: { number: room.number },
        create: {
          number: room.number,
          floor: room.floor,
          roomTypeId: roomType.id,
          status: room.status,
          bedType: room.bedType,
        },
        update: {
          floor: room.floor,
          roomTypeId: roomType.id,
          status: room.status,
          bedType: room.bedType,
        },
      });

      roomsByNumber.set(room.number, { id: seededRoom.id });
    }

    console.log(`✓ seeded ${rooms.length} rooms`);

    const blockedRoom = roomsByNumber.get("108");
    if (!blockedRoom) {
      throw new Error("Missing room 108 for room block seed.");
    }

    const roomBlockFixture = {
      roomId: blockedRoom.id,
      createdById: createdBy.id,
      reason: RoomBlockReason.MAINTENANCE,
      note: "AC pipe repair and wall restoration.",
    };
    await prisma.$transaction(async (tx) => {
      await tx.roomBlock.deleteMany({
              where: {
                ...roomBlockFixture,
                // Include the previous demo wording when replacing this fixture.
                note: { in: [roomBlockFixture.note, "Perbaikan pipa AC dan peremajaan dinding."] },
              },
            });
      await tx.roomBlock.create({
        data: {
          ...roomBlockFixture,
          startDate: addDateOnlyDays(today, -2),
          endDate: addDateOnlyDays(today, 5),
          status: RoomBlockStatus.ACTIVE,
        },
      });
    });

    console.log("✓ seeded active maintenance block for room 108");

    for (const guest of guests) {
      const existingGuest = await prisma.guest.findFirst({
        where: { fullName: guest.fullName },
      });
      const seededGuest = await prisma.guest.upsert({
        where: { id: existingGuest?.id ?? -1 },
        create: {
          ...guest,
          nationality: "Indonesia",
        },
        update: {
          ...guest,
          nationality: "Indonesia",
        },
      });

      guestsByFullName.set(guest.fullName, { id: seededGuest.id });
    }

    console.log(`✓ seeded ${guests.length} guests`);

    for (const article of articles) {
      await prisma.article.upsert({
        where: { code: article.code },
        create: article,
        update: article,
      });
    }

    console.log(`✓ seeded ${articles.length} articles`);

    for (const menuItem of menuItems) {
      await prisma.menuItem.upsert({
        where: { code: menuItem.code },
        create: {
          ...menuItem,
          isActive: true,
        },
        update: {
          ...menuItem,
          isActive: true,
        },
      });
    }

    console.log(`✓ seeded ${menuItems.length} menu items`);

    await prisma.$transaction(async (tx) => {
      // Include previous demo names so localization does not duplicate inventory.
            const demoIngredientFilter = { name: { in: [
              ...ingredients.map((ingredient) => ingredient.name),
              "Kopi bubuk", "Daun teh", "Beras", "Daging ayam", "Telur", "Kentang", "Jeruk manis",
            ] } };
      // Reset only demo inventory, with children removed before their parents.
      await tx.fBStockLedger.deleteMany({ where: { ingredient: demoIngredientFilter } });
      await tx.fBIngredient.deleteMany({ where: demoIngredientFilter });

      for (const { menuCode, onHand, parLevel, ...ingredient } of ingredients) {
        const menuItem = await tx.menuItem.findUniqueOrThrow({
          where: { code: menuCode },
          select: { id: true },
        });
        const openingBalance = new Prisma.Decimal(onHand);
        const openingType = openingBalance.isZero()
          ? FBStockMovementType.STOCK_TAKE
          : openingBalance.isNegative()
            ? FBStockMovementType.CONSUMPTION
            : FBStockMovementType.RECEIVE;
        const openingAt = new Date();
        await tx.fBIngredient.create({
          data: {
            ...ingredient,
            onHand: openingBalance,
            parLevel: new Prisma.Decimal(parLevel),
            menuItemId: menuItem.id,
            lastCountedAt: openingType === FBStockMovementType.STOCK_TAKE ? openingAt : null,
            movements: {
              create: {
                type: openingType,
                quantityDelta: openingBalance,
                balanceAfter: openingBalance,
                notes: "Synthetic opening balance for stock demonstration",
                recordedById: fbUser.id,
                createdAt: openingAt,
              },
            },
          },
        });
      }
    }, { timeout: 15000 });

    console.log(`✓ seeded ${ingredients.length} ingredients with opening stock ledger entries`);

    await prisma.$transaction(async (tx) => {
      for (const ingredient of amenityIngredients) {
        const existing = await tx.fBIngredient.findFirst({
          where: { name: ingredient.name, category: "Amenities" },
          orderBy: { id: "asc" },
          select: { id: true },
        });
        // Demo reruns reset stock and history, but retain the amenity's identity.
        if (existing) {
          await tx.fBStockLedger.deleteMany({ where: { ingredientId: existing.id } });
        }
        const openingBalance = new Prisma.Decimal(ingredient.parLevel * 2);
        const data = {
          ...ingredient,
          category: "Amenities",
          location: "Housekeeping Storage",
          menuItemId: null,
          onHand: openingBalance,
          lastCountedAt: null,
          movements: {
            create: {
              type: FBStockMovementType.RECEIVE,
              quantityDelta: openingBalance,
              balanceAfter: openingBalance,
              notes: "Synthetic opening balance for amenities demonstration",
              recordedById: housekeepingUser.id,
            },
          },
        };
        await tx.fBIngredient.upsert({
          where: { id: existing?.id ?? 0 },
          create: data,
          update: data,
        });
      }
    }, { timeout: 15000 });

    console.log(`✓ seeded ${amenityIngredients.length} amenity ingredients with opening stock ledger entries`);

    for (const [index, table] of restaurantTables.entries()) {
      const layoutPosition = getRestaurantTableGridPosition(index);

      await prisma.restaurantTable.upsert({
        where: { number: table.number },
        create: { ...table, ...layoutPosition },
        update: { ...table, ...layoutPosition },
      });
    }

    console.log(`✓ seeded ${restaurantTables.length} restaurant tables`);

    const checkedInReservations: Array<{
      reservationNo: string;
      reservationId: number;
      arrivalDate: Date;
      deposit: number;
      postedMealPlan: ArrangementType | null;
    }> = [];
    const checkedOutReservations: Array<{
      reservationNo: string;
      reservationId: number;
      arrivalDate: Date;
      departureDate: Date;
      deposit: number;
    }> = [];
    let mealSnapshotBackfilledNightCount = 0;
    let mealSnapshotBackfilledReservationCount = 0;

    for (const [index, reservation] of reservations.entries()) {
      const guest = guestsByFullName.get(reservation.guestFullName);
      const roomType = roomTypesByCode.get(reservation.roomTypeCode);
      const room =
        reservation.roomNumber === null
          ? null
          : roomsByNumber.get(reservation.roomNumber);

      if (!guest) {
        throw new Error(`Missing guest ${reservation.guestFullName}`);
      }

      if (!roomType) {
        throw new Error(`Missing room type ${reservation.roomTypeCode}`);
      }

      if (reservation.roomNumber && !room) {
        throw new Error(`Missing room ${reservation.roomNumber}`);
      }

      const arrivalDate = dateFromOffset(today, reservation.arrivalOffset);
      const departureDate = dateFromOffset(today, reservation.departureOffset);
      const hasCompletedGrc =
        reservation.status === ReservationStatus.CHECKED_IN
          || reservation.status === ReservationStatus.CHECKED_OUT;
      const grcFilledAt = hasCompletedGrc ? arrivalDate : null;
      const purposeOfVisit = hasCompletedGrc
        ? purposeOfVisitForReservation(index)
        : null;

      const seededReservation = await prisma.reservation.upsert({
        where: { reservationNo: reservation.reservationNo },
        create: {
          reservationNo: reservation.reservationNo,
          type: ReservationUsageType.REGULAR,
          arrangementType: reservation.arrangementType,
          reservationType: reservation.reservationType,
          guestId: guest.id,
          roomTypeId: roomType.id,
          roomId: room?.id,
          groupBookingId: reservation.groupBookingId ?? null,
          arrivalDate,
          departureDate,
          adults: reservation.adults,
          children: reservation.children ?? 0,
          status: reservation.status,
          rateAmount: Number(roomType.baseRate),
          deposit: reservation.deposit ?? 0,
          depositStatus: hasCompletedGrc
            ? DepositStatus.COLLECTED
            : DepositStatus.PENDING,
          notes: reservation.notes ?? null,
          grcFilledAt,
          purposeOfVisit,
          createdById: createdBy.id,
        },
        update: {
          type: ReservationUsageType.REGULAR,
          arrangementType: reservation.arrangementType,
          reservationType: reservation.reservationType,
          guestId: guest.id,
          roomTypeId: roomType.id,
          roomId: room?.id,
          groupBookingId: reservation.groupBookingId ?? null,
          arrivalDate,
          departureDate,
          adults: reservation.adults,
          children: reservation.children ?? 0,
          status: reservation.status,
          rateAmount: Number(roomType.baseRate),
          deposit: reservation.deposit ?? 0,
          depositStatus: hasCompletedGrc
            ? DepositStatus.COLLECTED
            : DepositStatus.PENDING,
          notes: reservation.notes ?? null,
          grcFilledAt,
          purposeOfVisit,
          createdById: createdBy.id,
        },
      });

      // Demo reservations are a deterministic fixture. Regenerate their local
      // schedule after the upsert so repeated db:demo runs cannot leave nights
      // at a prior fixture date or rate. Meal snapshots intentionally backfill
      // only the current/future unelapsed fixture nights.
      const reservationNightSchedule = createReservationNightSchedule({
        reservationId: seededReservation.id,
        arrivalDate,
        departureDate,
        rateAmount: seededReservation.rateAmount,
        mealSnapshot: {
          arrangementType: reservation.arrangementType,
          mealPax: reservation.adults + (reservation.children ?? 0),
          fromDate: localNoonForDateOnly(today),
        },
      });
      const snapshottedMealNights = reservationNightSchedule.filter(
        (night) => night.mealPlan !== null && night.mealPlan !== undefined,
      ).length;

      mealSnapshotBackfilledNightCount += snapshottedMealNights;
      if (snapshottedMealNights > 0) {
        mealSnapshotBackfilledReservationCount += 1;
      }

      await prisma.$transaction(async (tx) => {
        await tx.reservationStayFee.deleteMany({
          where: { reservationId: seededReservation.id },
        });
        await tx.folioLineItem.deleteMany({
          where: {
            folio: { reservationId: seededReservation.id },
            OR: [
              { reservationNight: { reservationId: seededReservation.id } },
              {
                article: {
                  code: {
                    in: [
                      ROOM_CHARGE_ARTICLE_CODE,
                      "FEE-EARLY-CI",
                      "FEE-LATE-CO",
                    ],
                  },
                },
              },
            ],
          },
        });
        const scheduledDates = reservationNightSchedule.map(
          (night) => new Date(night.date),
        );
        await tx.reservationNight.deleteMany({
          where: {
            reservationId: seededReservation.id,
            date: { notIn: scheduledDates },
          },
        });

        for (const night of reservationNightSchedule) {
          await tx.reservationNight.upsert({
            where: {
              reservationId_date: {
                reservationId: seededReservation.id,
                date: night.date,
              },
            },
            create: night,
            update: {
              rateAmount: night.rateAmount,
              mealPlan: night.mealPlan ?? null,
              mealPax: night.mealPax ?? null,
              mealUnitPrice: night.mealUnitPrice ?? null,
              mealAmount: night.mealAmount ?? null,
              revenueClass: night.revenueClass,
              sourcePricingRuleId: night.sourcePricingRuleId ?? null,
            },
          });
        }
      });

      if (hasCompletedGrc && !room) {
        throw new Error(`${reservation.reservationNo} needs an assigned room.`);
      }

      if (reservation.status === ReservationStatus.CHECKED_IN) {
        const roomNumber = reservation.roomNumber;

        if (!roomNumber) {
          throw new Error(`${reservation.reservationNo} needs an assigned room.`);
        }

        const roomSeed = rooms.find(
          (roomToFind) => roomToFind.number === roomNumber,
        );
        const checkedInRoomType = roomSeed
          ? roomTypesByCode.get(roomSeed.roomTypeCode)
          : null;

        if (!roomSeed || !checkedInRoomType) {
          throw new Error(`Missing seed data for room ${roomNumber}`);
        }

        await prisma.room.upsert({
          where: { number: roomNumber },
          create: {
            number: roomNumber,
            floor: roomSeed.floor,
            roomTypeId: checkedInRoomType.id,
            status: RoomStatus.OC,
          },
          update: {
            status: RoomStatus.OC,
          },
        });

        checkedInReservations.push({
          reservationNo: reservation.reservationNo,
          reservationId: seededReservation.id,
          arrivalDate,
          deposit: reservation.deposit ?? 0,
          postedMealPlan: reservation.seedPostedMeal
            ? reservation.arrangementType
            : null,
        });
        grcCheckedInCount += 1;
      }

      if (reservation.status === ReservationStatus.CHECKED_OUT) {
        checkedOutReservations.push({
          reservationNo: reservation.reservationNo,
          reservationId: seededReservation.id,
          arrivalDate,
          departureDate,
          deposit: reservation.deposit ?? 0,
        });
        grcCheckedOutCount += 1;
      }

      if ((index + 1) % 5 === 0) {
        console.log(`✓ seeded ${index + 1} reservations...`);
      }
    }

    console.log(`✓ seeded ${reservations.length} reservations`);
    console.log(
      `✓ backfilled ${mealSnapshotBackfilledNightCount} future meal-night snapshots across ${mealSnapshotBackfilledReservationCount} demo reservations`,
    );
    console.log(
      `✓ populated GRC data for ${grcCheckedInCount} checked-in and ${grcCheckedOutCount} checked-out reservations`,
    );

    await seedHousekeepingLogs({
      roomsByNumber,
      updatedById: housekeepingUser.id,
      inspectedById: secondHousekeepingUser.id,
    });

    await seedHousekeepingListDemo({
      roomsByNumber,
      primaryHousekeeperId: housekeepingUser.id,
      secondaryHousekeeperId: secondHousekeepingUser.id,
      inspectedById: secondHousekeepingUser.id,
      date: today,
    });

    await seedLinenBatches(housekeepingUser.id, secondHousekeepingUser.id);

    await seedLostFoundItems({
      roomsByNumber,
      housekeepingUserId: housekeepingUser.id,
      secondHousekeepingUserId: secondHousekeepingUser.id,
      frontOfficeUserId: createdBy.id,
    });

    let postedGroupMealLineCount = 0;

    for (const [index, reservation] of checkedInReservations.entries()) {
      const folio = await prisma.folio.upsert({
        where: { reservationId: reservation.reservationId },
        create: {
          folioNo: `DEMO-FOL-${String(index + 1).padStart(3, "0")}`,
          reservationId: reservation.reservationId,
          status: FolioStatus.OPEN,
          openedAt: reservation.arrivalDate,
        },
        update: {
          status: FolioStatus.OPEN,
          openedAt: reservation.arrivalDate,
          closedAt: null,
        },
      });

      await prisma.payment.deleteMany({ where: { folioId: folio.id } });
      await prisma.payment.create({
        data: {
          folioId: folio.id,
          fbOrderId: null,
          amount: reservation.deposit,
          method: PaymentMethod.CASH,
          purpose: PaymentPurpose.DEPOSIT,
          reference: null,
          receivedById: createdBy.id,
          receivedAt: reservation.arrivalDate,
        },
      });

      if (reservation.postedMealPlan) {
        const mealDefinition = MEAL_PLAN_DEFINITIONS[reservation.postedMealPlan];
        const currentNight = await prisma.reservationNight.findFirst({
          where: {
            reservationId: reservation.reservationId,
            date: today,
          },
          select: {
            id: true,
            mealPax: true,
            mealUnitPrice: true,
            mealAmount: true,
          },
        });

        if (!mealDefinition || !currentNight?.mealPax
          || !currentNight.mealUnitPrice || !currentNight.mealAmount) {
          throw new Error(
            `Missing current meal snapshot for ${reservation.reservationNo}.`,
          );
        }

        const mealArticle = await prisma.article.findUnique({
          where: { code: mealDefinition.articleCode },
        });

        if (!mealArticle) {
          throw new Error(`Missing ${mealDefinition.articleCode} article.`);
        }

        await prisma.folioLineItem.upsert({
          where: {
            reservationNightId_articleId: {
              reservationNightId: currentNight.id,
              articleId: mealArticle.id,
            },
          },
          create: {
            folioId: folio.id,
            articleId: mealArticle.id,
            fbOrderId: null,
            reservationNightId: currentNight.id,
            description: `Inklusi demo grup ${reservation.postedMealPlan}`,
            quantity: currentNight.mealPax,
            unitPrice: currentNight.mealUnitPrice,
            amount: currentNight.mealAmount,
            postedById: accountingUser.id,
            postedAt: todayTimestampStart,
          },
          update: {
            folioId: folio.id,
            fbOrderId: null,
            description: `Inklusi demo grup ${reservation.postedMealPlan}`,
            quantity: currentNight.mealPax,
            unitPrice: currentNight.mealUnitPrice,
            amount: currentNight.mealAmount,
            postedById: accountingUser.id,
            postedAt: todayTimestampStart,
          },
        });
        postedGroupMealLineCount += 1;
      }
    }

    console.log(
      `✓ seeded ${checkedInReservations.length} open folios with classified deposit payments`,
    );
    console.log(
      `✓ seeded ${postedGroupMealLineCount} current-night posted group meal line`,
    );

    const [stayChargeArticles, hotelSettings] = await Promise.all([
      prisma.article.findMany({
        where: { code: { in: [...STAY_CHARGE_ARTICLE_CODES] } },
        select: {
          id: true,
          code: true,
          name: true,
          type: true,
          defaultPrice: true,
        },
      }),
      prisma.hotelSettings.findUnique({ where: { id: 1 } }),
    ]);
    const missingStayChargeArticles = STAY_CHARGE_ARTICLE_CODES.filter(
      (code) => !stayChargeArticles.some((article) => article.code === code),
    );

    if (missingStayChargeArticles.length > 0) {
      throw new Error(
        `Missing stay-charge article(s): ${missingStayChargeArticles.join(", ")}.`,
      );
    }

    if (!hotelSettings) {
      throw new Error("Run the main Prisma seed first so hotel settings exist.");
    }

    const signedReservations = await prisma.reservation.findMany({
      where: { reservationNo: { in: ["DEMO-RSV-004", "DEMO-RSV-006"] } },
      include: {
        guest: { select: { fullName: true, idType: true, idNumber: true, phone: true, email: true, nationality: true } },
        room: true,
        roomType: true,
        folio: true,
        reservationNights: { orderBy: { date: "asc" } },
      },
    });
    if (signedReservations.length !== 2) {
      throw new Error("Missing demo reservations for signed GRCs.");
    }
    const signatureDataUrl = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
    for (const reservation of signedReservations) {
      if (reservation.status !== ReservationStatus.CHECKED_IN || !reservation.folio) {
        throw new Error(`Signed GRC fixture requires an in-house folio: ${reservation.reservationNo}.`);
      }
      const signedAt = reservation.arrivalDate;
      const snapshot = buildGrcSnapshot({
        reservation: { ...reservation, signedAt, signatureDataUrl },
        hotelAddress: hotelSettings.address,
        filledByName: frontOfficeUsers[0].fullName,
        capturedAt: signedAt,
      });
      await prisma.reservation.update({
        where: { id: reservation.id },
        data: { signedAt, signatureDataUrl, grcSnapshot: snapshot as unknown as Prisma.InputJsonValue, grcSnapshotVersion: GRC_SNAPSHOT_SCHEMA_VERSION },
      });
    }
    console.log("✓ seeded 2 signed in-house GRC snapshots");

    const laundryArticle = await prisma.article.findUniqueOrThrow({ where: { code: "LAUNDRY" } });
    const laundrySeeds = [
      { reservationNo: "DEMO-RSV-004", status: "RECEIVED", quantity: 1, minutesAgo: 20 },
      { reservationNo: "DEMO-RSV-006", status: "WASHING", quantity: 2, minutesAgo: 90 },
      { reservationNo: "DEMO-RSV-004", status: "DELIVERED", quantity: 3, minutesAgo: 180 },
    ] as const;
    await prisma.$transaction(async (tx) => {
      await tx.activityLog.deleteMany({
        where: { action: ActivityAction.FOLIO_CHARGE_POSTED, metadata: { path: ["seedTag"], equals: "guest-laundry-demo" } },
      });
      for (const seed of laundrySeeds) {
        const reservation = signedReservations.find((item) => item.reservationNo === seed.reservationNo)!;
        const folioId = reservation.folio!.id;
        const description = `Demo guest laundry: ${seed.status}`;
        const createdAt = subMinutes(new Date(), seed.minutesAgo);
        const items = [{ articleId: laundryArticle.id, name: laundryArticle.name, quantity: seed.quantity, unitPrice: Number(laundryArticle.defaultPrice) }];
        const metadata = GuestLaundryMetadataSchema.parse({
          source: "GUEST_LAUNDRY",
          status: seed.status,
          settlementType: "CHARGE_TO_ROOM",
          items,
          amount: calculateGuestLaundryTotal(items),
          ...(seed.status === "DELIVERED" ? {
            deliveredAt: new Date().toISOString(),
            deliveredById: housekeepingUser.id,
            deliveryNotes: "Delivered to guest in room",
          } : {}),
        });
        await tx.folioLineItem.deleteMany({ where: { folioId, articleId: laundryArticle.id, description } });
        const line = await tx.folioLineItem.create({
          data: { folioId, articleId: laundryArticle.id, description, quantity: seed.quantity, unitPrice: items[0].unitPrice, amount: metadata.amount, postedById: housekeepingUser.id, postedAt: createdAt },
        });
        await tx.activityLog.create({
          data: {
            action: ActivityAction.FOLIO_CHARGE_POSTED,
            userId: housekeepingUser.id,
            roomId: reservation.roomId,
            reservationId: reservation.id,
            createdAt,
            metadata: { ...metadata, seedTag: "guest-laundry-demo", lineItemIds: [line.id], paymentId: null },
          },
        });
      }
    });
    console.log("✓ seeded 3 guest laundry orders (RECEIVED, WASHING, DELIVERED) with folio charges");

    const seededHotelSettings = hotelSettings;
    let closedFolioCount = 0;
    let closedFolioLineItemCount = 0;

    for (const [index, reservation] of checkedOutReservations.entries()) {
      const folioNo = `FOL-DEMO-${String(index + 1).padStart(3, "0")}`;
      const lineItemCount = await prisma.$transaction(async (tx) => {
        const folio = await tx.folio.upsert({
          where: { folioNo },
          create: {
            folioNo,
            reservationId: reservation.reservationId,
            status: FolioStatus.CLOSED,
            openedAt: reservation.arrivalDate,
            closedAt: reservation.departureDate,
          },
          update: {
            reservationId: reservation.reservationId,
            status: FolioStatus.CLOSED,
            openedAt: reservation.arrivalDate,
            closedAt: reservation.departureDate,
          },
        });
        const seededReservation = await tx.reservation.findUnique({
          where: { id: reservation.reservationId },
          select: {
            id: true,
            reservationNo: true,
            arrivalDate: true,
            departureDate: true,
            reservationNights: {
              select: {
                id: true,
                reservationId: true,
                date: true,
                rateAmount: true,
                mealPlan: true,
                mealPax: true,
                mealUnitPrice: true,
                mealAmount: true,
              },
              orderBy: { date: "asc" },
            },
          },
        });

        if (!seededReservation) {
          throw new Error(`Missing checked-out reservation ${reservation.reservationNo}.`);
        }

        await tx.folioLineItem.deleteMany({ where: { folioId: folio.id } });
        await tx.payment.deleteMany({ where: { folioId: folio.id } });

        const canonicalLines: ReturnType<typeof buildAuditStayChargeLines> = [];
        const existingLineItems: Array<{
          articleId: number;
          fbOrderId: number | null;
          reservationNightId: string | null;
        }> = [];

        for (const night of seededReservation.reservationNights) {
          const lines = buildAuditStayChargeLines({
            reservation: {
              reservationId: seededReservation.id,
              reservationNo: seededReservation.reservationNo,
              folioId: folio.id,
              arrivalDate: localNoonForDateOnly(seededReservation.arrivalDate),
              departureDate: localNoonForDateOnly(seededReservation.departureDate),
              reservationNights: seededReservation.reservationNights,
            },
            existingLineItems,
            articles: stayChargeArticles,
            businessDate: localNoonForDateOnly(night.date),
            postedById: accountingUser.id,
            postedAt: hotelTimestampBoundaryForDate(
              addDateOnlyDays(night.date, 1).toISOString().slice(0, 10),
            ),
            label: night.date.toISOString().slice(0, 10),
          });

          canonicalLines.push(...lines);
          existingLineItems.push(
            ...lines.map((line) => ({
              articleId: line.articleId,
              fbOrderId: line.fbOrderId,
              reservationNightId: line.reservationNightId,
            })),
          );
        }

        if (canonicalLines.length > 0) {
          await tx.folioLineItem.createMany({ data: canonicalLines });
        }

        const lineItems = await tx.folioLineItem.findMany({
          where: { folioId: folio.id },
          include: { article: true },
        });
        const roomLines = lineItems.filter(
          (lineItem) => lineItem.article.code === ROOM_CHARGE_ARTICLE_CODE,
        );
        const nightlyRates = new Map(
          seededReservation.reservationNights.map((night) => [
            night.id,
            night.rateAmount,
          ]),
        );
        const invalidRoomLine = roomLines.find((lineItem) => {
          const nightlyRate = lineItem.reservationNightId
            ? nightlyRates.get(lineItem.reservationNightId)
            : null;

          return !nightlyRate || !lineItem.amount.equals(nightlyRate);
        });

        if (
          roomLines.length !== seededReservation.reservationNights.length ||
          invalidRoomLine
        ) {
          throw new Error(
            `Canonical room-charge replay mismatch for ${reservation.reservationNo}.`,
          );
        }

        const totalsBeforePayment = computeFolioTotals(lineItems, [], hotelSettings);
        const settlementAmount = totalsBeforePayment.totalCharges - reservation.deposit;

        if (settlementAmount < 0) {
          throw new Error(
            `Deposit exceeds total charges for ${reservation.reservationNo}.`,
          );
        }

        await tx.payment.createMany({
          data: [
            {
              folioId: folio.id,
              fbOrderId: null,
              amount: reservation.deposit,
              method: PaymentMethod.CASH,
              purpose: PaymentPurpose.DEPOSIT,
              reference: null,
              receivedById: createdBy.id,
              receivedAt: reservation.arrivalDate,
            },
            {
              folioId: folio.id,
              fbOrderId: null,
              amount: settlementAmount,
              method: PaymentMethod.CASH,
              purpose: PaymentPurpose.SETTLEMENT,
              reference: null,
              receivedById: createdBy.id,
              receivedAt: reservation.departureDate,
            },
          ],
        });

        const payments = await tx.payment.findMany({ where: { folioId: folio.id } });
        const settledTotals = computeFolioTotals(lineItems, payments, hotelSettings);

        if (settledTotals.balance !== 0) {
          throw new Error(
            `Closed folio ${folioNo} has balance ${settledTotals.balance}.`,
          );
        }

        return lineItems.length;
      });

      closedFolioCount += 1;
      closedFolioLineItemCount += lineItemCount;
    }

    console.log(
      `✓ seeded ${closedFolioCount} settled closed folios with ${closedFolioLineItemCount} canonical linked line items`,
    );

    const orderPrefix = `FB-${format(today, "ddMM")}-`;
    const existingDemoFbOrders = await prisma.fBOrder.findMany({
      where: { orderNo: { startsWith: orderPrefix } },
      select: { id: true },
    });
    const existingDemoFbOrderIds = existingDemoFbOrders.map((order) => order.id);

    if (existingDemoFbOrderIds.length > 0) {
      await prisma.folioLineItem.deleteMany({
        where: { fbOrderId: { in: existingDemoFbOrderIds } },
      });
      await prisma.payment.deleteMany({
        where: { fbOrderId: { in: existingDemoFbOrderIds } },
      });
      await prisma.fBOrder.deleteMany({
        where: { id: { in: existingDemoFbOrderIds } },
      });
    }

    const [seededMenuItems, seededTables, dinnerArticle, chargeToRoomFolio] =
      await Promise.all([
        prisma.menuItem.findMany(),
        prisma.restaurantTable.findMany(),
        prisma.article.findUnique({ where: { code: "DINNER" } }),
        prisma.folio.findFirst({
          where: {
            status: FolioStatus.OPEN,
            reservation: { status: ReservationStatus.CHECKED_IN },
          },
          orderBy: { id: "asc" },
        }),
      ]);

    if (!dinnerArticle) {
      throw new Error("Missing DINNER article for F&B charge-to-room seed.");
    }

    if (!chargeToRoomFolio) {
      throw new Error("Missing checked-in open folio for charge-to-room seed.");
    }

    const menuByCode = new Map(
      seededMenuItems.map((menuItem) => [menuItem.code, menuItem]),
    );
    const tableByNumber = new Map(
      seededTables.map((table) => [table.number, table]),
    );

    async function createFbOrder({
      sequence,
      status,
      tableNumber,
      guestCount,
      openedAt,
      closedAt,
      kitchenStartedAt,
      paymentMethod,
      chargedFolioId,
      items,
    }: {
      sequence: number;
      status: FBOrderStatus;
      tableNumber: string;
      guestCount: number;
      openedAt: Date;
      closedAt?: Date;
      kitchenStartedAt?: Date;
      paymentMethod?: PaymentMethod;
      chargedFolioId?: number;
      items: Array<{ code: string; quantity: number; notes?: string }>;
    }) {
      const table = tableByNumber.get(tableNumber);

      if (!table) {
        throw new Error(`Missing restaurant table ${tableNumber}.`);
      }

      const itemSeeds = items.map((item) => {
        const menuItem = menuByCode.get(item.code);

        if (!menuItem) {
          throw new Error(`Missing menu item ${item.code}.`);
        }

        const unitPrice = Number(menuItem.price);

        return {
          ...item,
          menuItemId: menuItem.id,
          unitPrice,
          amount: item.quantity * unitPrice,
        };
      });
      const amounts = computeFbAmounts(itemSeeds, seededHotelSettings);

      return prisma.fBOrder.create({
        data: {
          orderNo: `${orderPrefix}${String(sequence).padStart(4, "0")}`,
          tableNo: table.number,
          tableId: table.id,
          guestCount,
          status,
          paymentMethod,
          chargedFolioId,
          subtotal: amounts.subtotal,
          serviceCharge: amounts.serviceCharge,
          tax: amounts.tax,
          total: amounts.total,
          waitedById: fbUser.id,
          openedAt,
          closedAt: closedAt ?? null,
          kitchenStartedAt: kitchenStartedAt ?? null,
          items: {
            create: itemSeeds.map((item) => ({
              menuItemId: item.menuItemId,
              quantity: item.quantity,
              unitPrice: item.unitPrice,
              amount: item.amount,
              notes: item.notes ?? null,
            })),
          },
        },
      });
    }

    const openOrder = await createFbOrder({
      sequence: 1,
      status: FBOrderStatus.OPEN,
      tableNumber: "T3",
      guestCount: 4,
      openedAt: subMinutes(new Date(), 42),
      items: [
        { code: "NASI-GORENG", quantity: 2, notes: "Medium spicy" },
        { code: "SATE-AYAM", quantity: 1 },
        { code: "TEA", quantity: 4, notes: "Less sugar" },
      ],
    });

    const cashOrder = await createFbOrder({
      sequence: 2,
      status: FBOrderStatus.CLOSED,
      tableNumber: "T2",
      guestCount: 2,
      openedAt: subHours(new Date(), 4),
      closedAt: subHours(new Date(), 3),
      paymentMethod: PaymentMethod.CASH,
      items: [
        { code: "OMELETTE", quantity: 2 },
        { code: "COFFEE", quantity: 2 },
        { code: "PISANG-GORENG", quantity: 1 },
      ],
    });

    await prisma.payment.create({
      data: {
        folioId: null,
        fbOrderId: cashOrder.id,
        amount: cashOrder.total,
        method: PaymentMethod.CASH,
        reference: "DEMO-CASH",
        receivedById: fbUser.id,
        receivedAt: cashOrder.closedAt ?? new Date(),
      },
    });

    const roomChargeOrder = await createFbOrder({
      sequence: 3,
      status: FBOrderStatus.CLOSED,
      tableNumber: "T7",
      guestCount: 3,
      openedAt: subHours(new Date(), 2),
      closedAt: subMinutes(new Date(), 75),
      paymentMethod: PaymentMethod.CHARGE_TO_ROOM,
      chargedFolioId: chargeToRoomFolio.id,
      items: [
        { code: "MIE-GORENG", quantity: 2, notes: "No seafood, spicy" },
        { code: "ORANGE-JUICE", quantity: 3 },
        { code: "ES-CAMPUR", quantity: 1 },
      ],
    });

    await prisma.folioLineItem.create({
      data: {
        folioId: chargeToRoomFolio.id,
        articleId: dinnerArticle.id,
        fbOrderId: roomChargeOrder.id,
        description: `F&B charge ${roomChargeOrder.orderNo}`,
        quantity: 1,
        unitPrice: roomChargeOrder.total,
        amount: roomChargeOrder.total,
        postedById: fbUser.id,
        postedAt: roomChargeOrder.closedAt ?? new Date(),
      },
    });

    const newOrder = await createFbOrder({
      sequence: 4,
      status: FBOrderStatus.OPEN,
      tableNumber: "T4",
      guestCount: 2,
      openedAt: subMinutes(new Date(), 5),
      items: [{ code: "NASI-GORENG", quantity: 2 }, { code: "TEA", quantity: 2 }],
    });
    const preparingOrder = await createFbOrder({
      sequence: 5,
      status: FBOrderStatus.OPEN,
      tableNumber: "T1",
      guestCount: 2,
      openedAt: subMinutes(new Date(), 14),
      kitchenStartedAt: subMinutes(new Date(), 10),
      items: [{ code: "SATE-AYAM", quantity: 2 }, { code: "ORANGE-JUICE", quantity: 2 }],
    });
    const cardOrder = await createFbOrder({
      sequence: 6,
      status: FBOrderStatus.CLOSED,
      tableNumber: "T5",
      guestCount: 2,
      openedAt: subHours(new Date(), 2),
      closedAt: subMinutes(new Date(), 60),
      paymentMethod: PaymentMethod.CARD,
      items: [{ code: "MIE-GORENG", quantity: 2 }, { code: "COFFEE", quantity: 2 }],
    });
    await prisma.payment.create({
      data: {
        fbOrderId: cardOrder.id,
        amount: cardOrder.total,
        method: PaymentMethod.CARD,
        reference: "DEMO-CARD-BCA",
        receivedById: fbUser.id,
        receivedAt: cardOrder.closedAt!,
      },
    });
    console.log(
      `✓ seeded 6 F&B orders (${openOrder.orderNo}, ${cashOrder.orderNo}, ${roomChargeOrder.orderNo}, ${newOrder.orderNo}, ${preparingOrder.orderNo}, ${cardOrder.orderNo})`,
    );
    console.log(
      `✓ charge-to-room linked ${roomChargeOrder.orderNo} to folio ${chargeToRoomFolio.folioNo}`,
    );

    await seedFrontOfficeActivityLogs({
      frontOfficeUsers,
      todayStart: todayTimestampStart,
    });

    const auditSeeds = [
      {
        offset: -1,
        roomsOccupied: 16,
        occupancyRate: 66.67,
        fbRevenue: 2750000,
        otherRevenue: 450000,
        hkRevenue: 250000,
        miscRevenue: 200000,
        checkInCount: 7,
        checkOutCount: 5,
        inHouseCount: 16,
      },
      {
        offset: -2,
        roomsOccupied: 15,
        occupancyRate: 62.5,
        fbRevenue: 2100000,
        otherRevenue: 325000,
        hkRevenue: 200000,
        miscRevenue: 125000,
        checkInCount: 6,
        checkOutCount: 6,
        inHouseCount: 15,
      },
      {
        offset: -3,
        roomsOccupied: 14,
        occupancyRate: 58.33,
        fbRevenue: 1850000,
        otherRevenue: 290000,
        hkRevenue: 180000,
        miscRevenue: 110000,
        checkInCount: 5,
        checkOutCount: 4,
        inHouseCount: 14,
      },
      {
        offset: -4,
        roomsOccupied: 13,
        occupancyRate: 54.17,
        fbRevenue: 1650000,
        otherRevenue: 210000,
        hkRevenue: 130000,
        miscRevenue: 80000,
        checkInCount: 4,
        checkOutCount: 5,
        inHouseCount: 13,
      },
    ];

    const seededAudits = await prisma.$transaction(async (tx) => {
      await tx.nightAudit.deleteMany({});

      const stayChargeArticles = await tx.article.findMany({
        where: { code: { in: [...STAY_CHARGE_ARTICLE_CODES] } },
        select: {
          id: true,
          code: true,
          name: true,
          type: true,
          defaultPrice: true,
        },
      });
      const roomArticleId = stayChargeArticles.find(
        (article) => article.code === ROOM_CHARGE_ARTICLE_CODE,
      )?.id;

      if (!roomArticleId) {
        throw new Error(`Missing ${ROOM_CHARGE_ARTICLE_CODE} article.`);
      }

      const historicalReservations = await tx.reservation.findMany({
        where: {
          id: { in: checkedInReservations.map((reservation) => reservation.reservationId) },
        },
        orderBy: { reservationNo: "asc" },
        select: {
          id: true,
          reservationNo: true,
          arrivalDate: true,
          departureDate: true,
          reservationNights: {
            select: {
              id: true,
              reservationId: true,
              date: true,
              rateAmount: true,
              mealPlan: true,
              mealPax: true,
              mealUnitPrice: true,
              mealAmount: true,
            },
            orderBy: { date: "asc" },
          },
          folio: {
            select: { id: true, status: true },
          },
        },
      });
      const summaries: Array<{
        businessDate: Date;
        roomRevenue: Prisma.Decimal;
        roomNights: number;
      }> = [];

      for (const audit of [...auditSeeds].sort((left, right) => left.offset - right.offset)) {
        const businessDate = addDateOnlyDays(today, audit.offset);
        const nextBusinessDate = addDateOnlyDays(businessDate, 1);
        const runAt = new Date(
          hotelTimestampBoundaryForDate(
            nextBusinessDate.toISOString().slice(0, 10),
          ).getTime() +
            (60 + 45 + (Math.abs(audit.offset) - 1) * 7) * 60_000,
        );
        const lineItemsToCreate = [];

        for (const reservation of historicalReservations) {
          if (
            reservation.arrivalDate > businessDate ||
            reservation.departureDate <= businessDate
          ) {
            continue;
          }
          if (!reservation.folio || reservation.folio.status !== FolioStatus.OPEN) {
            throw new Error(
              `Historical Night Audit posting requires an OPEN folio for ${reservation.reservationNo}.`,
            );
          }

          const existingLineItems = await tx.folioLineItem.findMany({
            where: { folioId: reservation.folio.id },
            select: {
              articleId: true,
              fbOrderId: true,
              reservationNightId: true,
            },
          });
          const lines = buildAuditStayChargeLines({
            reservation: {
              reservationId: reservation.id,
              reservationNo: reservation.reservationNo,
              folioId: reservation.folio.id,
              arrivalDate: localNoonForDateOnly(reservation.arrivalDate),
              departureDate: localNoonForDateOnly(reservation.departureDate),
              reservationNights: reservation.reservationNights,
            },
            existingLineItems,
            articles: stayChargeArticles,
            businessDate: localNoonForDateOnly(businessDate),
            postedById: accountingUser.id,
            postedAt: runAt,
            label: businessDate.toISOString().slice(0, 10),
          });
          lineItemsToCreate.push(...lines);
        }

        if (lineItemsToCreate.length > 0) {
          await tx.folioLineItem.createMany({ data: lineItemsToCreate });
        }

        const roomLines = lineItemsToCreate.filter(
          (line) => line.articleId === roomArticleId,
        );
        const nightDateById = new Map(
          historicalReservations.flatMap((reservation) =>
            reservation.reservationNights.map((night) => [night.id, night.date] as const),
          ),
        );
        const wrongServiceDate = roomLines.find(
          (line) =>
            nightDateById.get(line.reservationNightId)?.getTime() !==
            businessDate.getTime(),
        );

        if (wrongServiceDate) {
          throw new Error(
            `Historical Night Audit ${businessDate.toISOString().slice(0, 10)} produced a catch-up room charge outside its service date.`,
          );
        }

        const roomRevenue = roomLines.reduce(
          (sum, line) => sum.plus(line.amount),
          new Prisma.Decimal(0),
        );
        const inclusionRevenue = lineItemsToCreate
          .filter((line) => line.articleId !== roomArticleId)
          .reduce(
            (sum, line) => sum.plus(line.amount),
            new Prisma.Decimal(0),
          );
        const fbRevenue = inclusionRevenue.plus(audit.fbRevenue);
        const totalRevenue = roomRevenue.plus(fbRevenue).plus(audit.otherRevenue);

        await tx.nightAudit.create({
          data: {
            businessDate,
            status: NightAuditStatus.COMPLETED,
            runAt,
            runById: accountingUser.id,
            totalRooms: rooms.length,
            roomsOccupied: audit.roomsOccupied,
            occupancyRate: audit.occupancyRate,
            roomRevenue,
            fbRevenue,
            otherRevenue: audit.otherRevenue,
            hkRevenue: audit.hkRevenue,
            miscRevenue: audit.miscRevenue,
            totalRevenue,
            checkInCount: audit.checkInCount,
            checkOutCount: audit.checkOutCount,
            inHouseCount: audit.inHouseCount,
            createdAt: runAt,
          },
        });
        summaries.push({
          businessDate,
          roomRevenue,
          roomNights: roomLines.length,
        });
      }

      return summaries;
    });

    console.log(
      `✓ seeded ${seededAudits.length} historical night audits with canonical linked room charges (today left unaudited)`,
    );
    for (const audit of seededAudits) {
      console.log(
        `  ${audit.businessDate.toISOString().slice(0, 10)}: ${audit.roomNights} room night(s), room revenue ${audit.roomRevenue.toString()}`,
      );
    }
    console.log("✓ demo seed complete");
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
  } finally {
    await prisma.$disconnect();
  }
}

void main();
