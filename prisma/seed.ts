import { ArticleType } from "@prisma/client";
import { compare, hash } from "bcryptjs";

import { AMENITY_INGREDIENT_MAP } from "../src/lib/housekeeping/amenities";
import { getRestaurantTableGridPosition } from "../src/lib/restaurant-table-layout";
import { prisma } from "../src/lib/prisma";

const PASSWORD_COST = 10;
const EMPTY_PERMISSIONS = {};

const amenityIngredients = Object.values(AMENITY_INGREDIENT_MAP);

const roles = [
  { code: "FO", name: "Front Office" },
  { code: "HK", name: "Housekeeping" },
  { code: "FB", name: "Food & Beverage" },
  { code: "ACC", name: "Accounting" },
  { code: "ADMIN", name: "Administrator" },
  { code: "GM", name: "General Manager", permissions: [] },
] as const;

const users = [
  {
    username: "gm1",
    fullName: "General Manager",
    roleCode: "GM",
    password: "password123",
  },
  {
    username: "admin",
    fullName: "System Administrator",
    roleCode: "ADMIN",
    password: "admin123",
  },
  {
    username: "fo1",
    fullName: "Front Office Staff 1",
    roleCode: "FO",
    password: "fo123",
  },
  {
    username: "hk1",
    fullName: "Housekeeping Supervisor",
    roleCode: "HK",
    password: "hk123",
  },
  {
    username: "hk2",
    fullName: "Room Attendant 1",
    roleCode: "HK",
    password: "hk2123",
  },
  {
    username: "hk3",
    fullName: "Room Attendant 2",
    roleCode: "HK",
    password: "hk3123",
  },
  {
    username: "fb1",
    fullName: "Restaurant Cashier",
    roleCode: "FB",
    password: "fb123",
  },
  {
    username: "acc1",
    fullName: "Accounting Officer",
    roleCode: "ACC",
    password: "acc123",
  },
] as const;

async function getPasswordHash(username: string, password: string) {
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

async function main() {
  for (const role of roles) {
    await prisma.role.upsert({
      where: { code: role.code },
      create: {
        code: role.code,
        name: role.name,
        permissions: "permissions" in role ? role.permissions : EMPTY_PERMISSIONS,
      },
      update: {
        name: role.name,
        permissions: "permissions" in role ? role.permissions : EMPTY_PERMISSIONS,
      },
    });

    console.log(`✓ seeded role ${role.code}`);
  }

  await prisma.hotelSettings.upsert({
    where: { id: 1 },
    create: {
      id: 1,
      hotelName: "Linggian Hotel",
      address: "Bandung, Indonesia",
      taxPercent: 10,
      serviceChargePercent: 5,
      nightAuditTime: "23:00",
      currency: "IDR",
    },
    update: {
      hotelName: "Linggian Hotel",
      address: "Bandung, Indonesia",
      taxPercent: 10,
      serviceChargePercent: 5,
      nightAuditTime: "23:00",
      currency: "IDR",
    },
  });

  console.log("✓ seeded hotel settings");

  const correctionArticle = {
    code: "CORRECTION",
    name: "Correction / Billing Adjustment",
    type: ArticleType.MISC,
    defaultPrice: 0,
  };
  await prisma.article.upsert({
    where: { code: correctionArticle.code },
    create: correctionArticle,
    update: correctionArticle,
  });

  console.log("✓ seeded correction article");

  const guestLaundryArticles = [
    { code: "LND-KEMEJA", name: "Shirt / Blouse", defaultPrice: 25000 },
    { code: "LND-CELANA", name: "Trousers / Pants", defaultPrice: 30000 },
    { code: "LND-JAS", name: "Suit / Blazer", defaultPrice: 60000 },
    { code: "LND-GAUN", name: "Dress", defaultPrice: 45000 },
    { code: "LND-DRYCLEAN", name: "Dry Clean", defaultPrice: 75000 },
  ];
  for (const article of guestLaundryArticles) {
    const data = { ...article, type: ArticleType.SERVICE };
    await prisma.article.upsert({
      where: { code: article.code },
      create: data,
      update: data,
    });
  }

  console.log("✓ seeded guest laundry articles");

  for (const ingredient of amenityIngredients) {
    const data = {
      ...ingredient,
      category: "Amenities",
      location: "Housekeeping Storage",
      menuItemId: null,
    };
    // Names are not unique; resolve the amenity before upserting by primary key.
    const existing = await prisma.fBIngredient.findFirst({
      where: { name: data.name, category: data.category },
      orderBy: { id: "asc" },
      select: { id: true },
    });
    await prisma.fBIngredient.upsert({
      where: { id: existing?.id ?? 0 },
      create: { ...data, onHand: ingredient.parLevel * 2 },
      // Normal seeding must not replenish consumed stock or replace its history.
      update: data,
    });
  }

  console.log(`✓ seeded ${amenityIngredients.length} amenity ingredients`);

  for (const userToSeed of users) {
    const passwordHash = await getPasswordHash(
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

    console.log(`✓ seeded user ${userToSeed.username}`);

    const role = await prisma.role.findUniqueOrThrow({
      where: { code: userToSeed.roleCode },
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

    console.log(
      `✓ seeded user role ${userToSeed.username} -> ${userToSeed.roleCode}`,
    );
  }

  const unpositionedTables = await prisma.restaurantTable.findMany({
    where: { posX: 0, posY: 0 },
    orderBy: { number: "asc" },
    select: { id: true },
  });

  if (unpositionedTables.length > 0) {
    await prisma.$transaction(
      unpositionedTables.map((table, index) =>
        prisma.restaurantTable.update({
          where: { id: table.id },
          data: getRestaurantTableGridPosition(index),
        }),
      ),
    );

    console.log(`✓ positioned ${unpositionedTables.length} restaurant tables`);
  }
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
