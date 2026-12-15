import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { DashboardV1Schema } from "../src/lib/schema";

const dir = new URL("../../contracts/fixtures/", import.meta.url);
const read = (url: URL): unknown => JSON.parse(readFileSync(url, "utf8"));
const fixtures = readdirSync(dir).filter((name) =>
  name.startsWith("dashboard.v1."),
);

describe("dashboard.v1 (web)", () => {
  it("finds the shared fixtures", () => {
    expect(fixtures.length).toBeGreaterThan(0);
  });

  it.each(fixtures)("%s", (name) => {
    const valid = name.startsWith("dashboard.v1.valid-");
    expect(DashboardV1Schema.safeParse(read(new URL(name, dir))).success).toBe(
      valid,
    );
  });

  it("accepts the sample data in public/", () => {
    const sample = read(
      new URL("../public/data/dashboard.json", import.meta.url),
    );
    expect(DashboardV1Schema.safeParse(sample).success).toBe(true);
  });
});
