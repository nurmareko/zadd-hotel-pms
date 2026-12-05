import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import test from "node:test";
import * as targetRunner from "./target.mjs";
import { PassThrough } from "node:stream";
import { parseEnv } from "node:util";
import { cleanEnvironment, commandPlan, confirm, confirmationPhrases, databaseEnvironment, databaseIdentity, destinationLabel, parseArgs, safeReleasePath, validateDatabaseIsolation, validateProject } from "./target.mjs";

const project = {
  projectName: "zadd-hotel-pms", projectId: "prj_fixture", orgId: "team_fixture",
  databases: { development: { host: "ep-fixture.neon.tech", database: "hotel", schema: "public" } },
};
const values = {
  DATABASE_URL: "postgresql://fixture:fixture@ep-fixture-pooler.neon.tech/hotel?sslmode=require",
  DATABASE_URL_UNPOOLED: "postgresql://fixture:fixture@ep-fixture.neon.tech/hotel?sslmode=require",
};

test("strict explicit targets, operations, environments and argument count", () => {
  assert.deepEqual(parseArgs(["pms", "db:status"]), { target: "pms", operation: "db:status", environment: "development" });
  for (const args of [[], ["pms"], ["other", "db:reset"], ["../pms", "db:status"], ["pms", "exec"], ["pms", "db:status", "prod"], ["pms", "deploy"], ["pms", "deploy", "development"], ["pms", "db:reset", "production", "--yes"]]) assert.throws(() => parseArgs(args));
  assert.equal(parseArgs(["partel", "deploy", "production"]).environment, "production");
});

test("telu is accepted and the old telyu spelling is rejected", () => {
  assert.deepEqual(parseArgs(["telu", "db:status"]), { target: "telu", operation: "db:status", environment: "development" });
  assert.deepEqual(parseArgs(["telu", "deploy", "production"]), { target: "telu", operation: "deploy", environment: "production" });
  assert.throws(() => parseArgs(["telyu", "db:status"]), targetRunner.TargetError);
  assert.throws(() => parseArgs(["telyu", "deploy", "production"]), targetRunner.TargetError);
});

test("unconfigured and duplicate IDs fail without guessing", () => {
  assert.throws(() => validateProject({ pms: { ...project, projectId: null } }, "pms"), /Configure/);
  assert.throws(() => validateProject({ pms: project, telu: project }, "pms"), /distinct/);
  assert.equal(validateProject({ pms: project }, "pms"), project);
});

test("inherited credentials, execution hooks and test URLs are removed", () => {
  const inherited = { PATH: "/bin", DATABASE_URL: "wrong", DATABASE_URL_UNPOOLED: "wrong", TEST_DATABASE_URL: "untouched", NODE_OPTIONS: "--require wrong", VERCEL_PROJECT_ID: "wrong", AUTH_SECRET: "wrong" };
  assert.deepEqual(cleanEnvironment(inherited), { PATH: "/bin" });
  const env = databaseEnvironment({ ...values, NODE_OPTIONS: "bad", TEST_DATABASE_URL: "bad" }, project, "development", inherited);
  assert.equal(env.DATABASE_URL, values.DATABASE_URL);
  assert.equal(env.DATABASE_URL_UNPOOLED, values.DATABASE_URL_UNPOOLED);
  assert.equal(env.TEST_DATABASE_URL, undefined);
  assert.equal(env.NODE_OPTIONS, undefined);
  assert.equal(inherited.TEST_DATABASE_URL, "untouched");
});

test("both URLs must come from selected file; pin and direct endpoint enforced", () => {
  for (const key of Object.keys(values)) {
    assert.throws(() => databaseEnvironment({ ...values, [key]: "" }, project, "development", values), /must define/);
    assert.throws(() => databaseEnvironment({ ...values, [key]: values[key].replace("hotel", "other") }, project, "development"), /pin/);
  }
  assert.throws(() => databaseEnvironment(values, project, "production"), /pin/);
  assert.throws(() => databaseEnvironment({ ...values, DATABASE_URL_UNPOOLED: values.DATABASE_URL }, project, "development"), /direct/);
});

test("URLs cannot override host through query parameters or use ambiguous options", () => {
  for (const suffix of ["&host=evil", "&schema=public&schema=other", "&options=evil", "#fragment"]) assert.throws(() => databaseIdentity(values.DATABASE_URL + suffix));
  for (const raw of ["not a url", "https://user:password@example.com/db", "postgres://localhost/db", values.DATABASE_URL + "\n"]) assert.throws(() => databaseIdentity(raw));
  assert.equal(databaseIdentity(values.DATABASE_URL).host, "ep-fixture.neon.tech");
  assert.equal(databaseIdentity("postgres://u:p@other-pooler.example.com/db").host, "other-pooler.example.com");
});

test("pins cannot share target databases or disguise production as development", () => {
  assert.throws(() => validateDatabaseIsolation({ pms: project, telu: project }, "pms", "development"), /independent/);
  const shared = { ...project, databases: { development: project.databases.development, production: project.databases.development } };
  assert.doesNotThrow(() => validateDatabaseIsolation({ pms: shared }, "pms", "development"));
  assert.throws(() => validateDatabaseIsolation({ telu: shared }, "telu", "development"), /independent/);
});

test("destination output never includes credentials or raw DB identifiers", () => {
  const output = destinationLabel(values.DATABASE_URL);
  assert.match(output, /^database fingerprint [a-f0-9]{16}$/);
  assert.equal(output, destinationLabel(values.DATABASE_URL_UNPOOLED));
  assert.ok(!output.includes("fixture"));
});

test("standard env parsing preserves quoted values without shell expansion", () => {
  const parsed = parseEnv('DATABASE_URL="postgres://u:p@host/db"\nAUTH_SECRET="literal$VALUE"\n');
  assert.equal(parsed.AUTH_SECRET, "literal$VALUE");
});

test("every mutation requires confirmation; protected production requires two", async () => {
  for (const target of ["pms", "telu", "partel"]) {
    for (const operation of ["db:seed", "db:demo", "db:reset", "db:migrate", "deploy"]) {
      const selection = { target, operation, environment: "production" };
      const phrases = confirmationPhrases(selection);
      assert.equal(phrases[0], `${operation} ${target} production`);
      assert.equal(phrases.length, target !== "pms" && ["db:seed", "db:demo", "db:reset"].includes(operation) ? 2 : 1);
      await assert.rejects(confirm(selection, { isTTY: false }, { isTTY: false }), /interactive/);
    }
  }
  assert.deepEqual(confirmationPhrases(parseArgs(["pms", "db:status"])), []);
});

test("interactive confirmation accepts only the exact phrase", async () => {
  for (const answer of ["yes", "db:reset pms production", "db:reset pms development ", "db:reset pms development"]) {
    const input = new PassThrough();
    const output = new PassThrough();
    input.isTTY = output.isTTY = true;
    const result = confirm(parseArgs(["pms", "db:reset"]), input, output);
    input.write(`${answer}\n`);
    if (answer === "db:reset pms development") await result;
    else await assert.rejects(result, /did not match/);
    input.destroy();
    output.destroy();
  }
});

test("reset explicitly sequences reset, base seed, demo; no implicit generation", () => {
  const plan = commandPlan("db:reset", "/fixture");
  assert.equal(plan.length, 3);
  assert.ok(plan[0][1].includes("--skip-seed"));
  assert.ok(plan[0][1].includes("--skip-generate"));
  assert.ok(plan[1][1].at(-1).endsWith("/prisma/seed.ts"));
  assert.ok(plan[2][1].at(-1).endsWith("/prisma/demo-seed.ts"));
  const status = commandPlan("db:status", "/fixture");
  assert.equal(status.length, 1);
  assert.deepEqual(status[0][1].slice(1, 3), ["migrate", "status"]);
  assert.ok(!status[0][1].includes("deploy"));
  assert.equal(commandPlan("db:demo", "/fixture").length, 1);
});

test("release packaging skips root skill directories without following their symlinks", (t) => {
  const root = mkdtempSync(join(tmpdir(), "zadd-release-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const output = join(root, "output");
  mkdirSync(join(root, ".claude", "skills"), { recursive: true });
  mkdirSync(join(root, ".agents", "skills"), { recursive: true });
  mkdirSync(join(root, "src"));
  writeFileSync(join(root, "src", "page.tsx"), "application source");
  symlinkSync("/missing-skill", join(root, ".claude", "skills", "example"));
  writeFileSync(join(root, ".agents", "skills", "SKILL.md"), "local instructions");
  targetRunner.copyReleaseFiles(output, [".claude/skills/example", ".agents/skills/SKILL.md", "src/page.tsx"], root);
  assert.equal(readFileSync(join(output, "src", "page.tsx"), "utf8"), "application source");
  assert.equal(existsSync(join(output, ".claude")), false);
  assert.equal(existsSync(join(output, ".agents")), false);
});

test("release packaging still rejects application symlinks and directories", (t) => {
  const root = mkdtempSync(join(tmpdir(), "zadd-release-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "src", ".claude"), { recursive: true });
  symlinkSync("/missing-source", join(root, "src", "linked.ts"));
  for (const path of ["src/linked.ts", "src/.claude"]) {
    assert.throws(() => targetRunner.copyReleaseFiles(join(root, "output"), [path], root), /regular files/);
  }
});

test("release packaging preserves secret-path rejection even inside tooling directories", () => {
  for (const path of [".claude/.env", ".agents/private.key", ".targets/pms.production.env"]) {
    assert.throws(() => targetRunner.copyReleaseFiles("unused", [path], "unused"), /secret\/local-state/);
  }
});

test("release excludes every target env, root env, local link and key material", () => {
  for (const path of [".env", ".env.production", "prisma/.env", ".targets/pms.development.env", ".vercel/project.json", "private.key", "private.pem", ".git/config"]) assert.equal(safeReleasePath(path), false);
  assert.equal(safeReleasePath("src/app/page.tsx"), true);
  assert.equal(safeReleasePath("targets.json"), true);
});

const syntheticSecret = "postgresql://private_user:private_password@private_host/private_db?token=private_token";

for (const [output, expected] of [
  ["Following migrations have not yet been applied:", /pending migrations/],
  ["Following migration have not yet been applied:", /pending migrations/],
  ["The current database is not managed by Prisma Migrate.", /migration history is not initialized/],
  ["Following migrations have failed:", /failed migrations/],
  ["Following migration have failed:", /failed migrations/],
  ["Your local migration history and the migrations table from your database are different:", /migration histories diverge/],
  ["Error: P3009", /failed migrations/],
  ["Error: P1000", /authentication failed/],
  ["Error: P1010", /access denied/],
  ["Error: P1001", /cannot reach/],
  ["Error: P1002", /timed out/],
  ["Error: P1011", /TLS/],
  ["Error: P1017", /connection closed/],
  ["Error: P1003", /database does not exist/],
]) {
  test(`status classifies known evidence: ${output}`, () => {
    for (const stream of ["stdout", "stderr"]) {
      const message = targetRunner.statusDiagnostic({ [stream]: `${output}\n${syntheticSecret}\nguest@example.test\u001b[31m` });
      assert.match(message, expected);
      assert.doesNotMatch(message, /private_|guest@|\u001b|committed|retry writes/);
    }
  });
}

test("status does not infer migration state from unknown, incidental, or incomplete output", () => {
  for (const result of [
    {}, { stderr: "Error: P9999" }, { stdout: "migration_ P1000 pending failed" },
    { stdout: "Error: P10001" }, { stdout: "Database schema is up to date!" },
    { stdout: "Following migrations have failed:", truncated: true },
    { stderr: "Error: P1000", error: new Error(syntheticSecret) },
  ]) {
    assert.match(targetRunner.statusDiagnostic(result), /could not be classified/);
  }
  assert.match(targetRunner.statusDiagnostic({ stderr: "\u001b[31mError: P1000\u001b[0m" }), /authentication failed/);
  assert.match(targetRunner.statusDiagnostic({ stdout: "Following migrations have not yet been applied:", stderr: "Error: P1000" }), /authentication failed/);
});

test("status runner uses synthetic children, preserves exit codes, and withholds all raw output", async () => {
  for (const code of [1, 7]) {
    await assert.rejects(targetRunner.runStatus(process.execPath, ["-e", `process.stderr.write(${JSON.stringify(`Error: P1000\n${syntheticSecret}`)}); process.exit(${code})`], undefined, {}), (error) => {
      assert.equal(error.exitCode, code);
      assert.match(error.message, /authentication failed/);
      assert.doesNotMatch(error.message, /private_|committed|retry writes/);
      return true;
    });
  }
  await targetRunner.runStatus(process.execPath, ["-e", "process.exit(0)"], undefined, {});
  await assert.rejects(targetRunner.runStatus(process.execPath, ["-e", 'process.stdout.write("x".repeat(200000)); process.stderr.write("Error: P1000"); process.exitCode = 9'], undefined, {}), (error) => {
    assert.equal(error.exitCode, 9);
    assert.match(error.message, /could not be classified/);
    return true;
  });
  await assert.rejects(targetRunner.runStatus("/nonexistent-synthetic-target-command", [], undefined, {}), (error) => {
    assert.equal(error.exitCode, 1);
    assert.match(error.message, /could not be classified/);
    assert.doesNotMatch(error.message, /nonexistent-synthetic|committed/);
    return true;
  });
});

test("real CLI help and invalid arguments exit without credentials or connections", () => {
  const cli = new URL("./target.mjs", import.meta.url);
  const invoke = (args) => spawnSync(process.execPath, [cli.pathname, ...args], { encoding: "utf8", env: {}, timeout: 5000 });
  assert.equal(invoke(["--help"]).status, 0);
  assert.equal(invoke(["pms", "db:reset", "production", "--yes"]).status, 1);
  // Keep this subprocess test independent of real target configuration.
  assert.equal(invoke(["unknown", "db:status"]).status, 1);
});
