// @vitest-environment jsdom
import DDBItem from "../../../src/parser/item/DDBItem";
import logger from "../../../src/lib/Logger";
import { configureWondrousConsumable, wondrousConsumable } from "../../../src/parser/item/WondrousConsumables";
import { makeDdbCharacterData } from "../../_fixtures/ddb/factories";
import { installActivityConfigStubs } from "../../_fixtures/ddb/stubs";

beforeAll(installActivityConfigStubs);

function makeParser(id: number, name = "Test item") {
  const definition = { id, name, filterType: "Wondrous item", type: "Wondrous item", tags: [], sources: [], grantedModifiers: [], description: "" };
  return new DDBItem({
    ddbItem: { definition, quantity: 2 } as any,
    ddbCharacter: { source: { ddb: makeDdbCharacterData({ character: { inventory: [] } }) }, raw: {}, updateItemId: vi.fn() } as any,
    spellCompendium: {},
    isCompendium: true,
  });
}

async function configure(id: number, activities: Record<string, any> = {}, primaryId?: string, limitedUse?: any) {
  const parser = makeParser(id);
  parser.ddbItem.limitedUse = limitedUse;
  const system = { activities, uses: { max: null, spent: 0, recovery: [] }, identifier: "test-item", quantity: 2 };
  parser.data = { type: "consumable", system, flags: {}, effects: [], name: "Test item" } as any;
  await parser.enricher.load({ ddbParser: parser });
  await configureWondrousConsumable(parser, wondrousConsumable(parser.ddbDefinition)!, primaryId);
  return system;
}

function activity(id: string, name: string, type = "utility", targets: any[] = []) {
  return { _id: id, name, type, consumption: { targets } };
}

const ownUse = { type: "itemUses", target: "", value: "1", scaling: {} };

describe("reviewed wondrous consumables", () => {
  it.each([
    [11914340, "Arcane Chatelaine", "wondrous"], [3895561, "Black Chromatic Rose", "wondrous"],
    [3895562, "Blue Chromatic Rose", "wondrous"], [9228405, "Chime of Opening", "wondrous"],
    [9445095, "Dragonband", "wondrous"], [11396647, "Everlasting Sugarbomb", "food"],
    [11396671, "Firecracker Crystals", "wondrous"], [8806848, "Forest Seed", "wondrous"],
    [9445143, "Fortune's Flower", "wondrous"], [3895567, "Green Chromatic Rose", "wondrous"],
    [10641677, "Grenade of Remorse", "wondrous"], [10641775, "Magebane Bomb", "wondrous"],
    [11327373, "Mushroom Mélange (Rare)", "food"], [9228861, "Necklace of Fireballs", "wondrous"],
    [9445332, "Nightmare Flask", "wondrous"], [9787845, "Noradreno Mucorales", "food"],
    [11327395, "Psilocybin Kwikitrippiae", "food"], [3895574, "Red Chromatic Rose", "wondrous"],
    [10641815, "Sizzling Serum", "wondrous"], [10641816, "Soulbond Stone", "wondrous"],
    [11327477, "Tar-rasque Marrow Broth (Rare)", "food"], [3895578, "White Chromatic Rose", "wondrous"],
    [11898799, "Wisteria Dragon Perfume", "wondrous"], [11396449, "Blizzard Sphere", "wondrous"],
    [333423, "Dodecahedron of Doom", "wondrous"], [9445091, "Doom Bloom", "wondrous"],
    [7102421, "Glowrune Pigment", "wondrous"], [11898787, "Great Harvest Apple", "food"],
  ] as const)("builds DDB %i (%s) as a consumable with an expenditure activity", async (id, name, subtype) => {
    const parser = makeParser(id, name);
    vi.spyOn(parser.enricher, "init").mockResolvedValue();
    const warn = vi.spyOn(logger, "warn");
    try {
      await parser.build();
      expect(warn.mock.calls.map(([msg]) => String(msg)).filter((msg) => msg.startsWith("Unable to parse item"))).toEqual([]);
      expect(parser.data).toMatchObject({ type: "consumable", system: { type: { value: subtype }, quantity: 2 } });
      const activities = Object.values((parser.data.system as I5eConsumableSystemData).activities);
      expect(activities.some((a) => a.consumption?.targets?.some((t) => ["itemUses", "material"].includes(t.type)
        && Number(t.value) === 1))).toBe(true);
    } finally {
      warn.mockRestore();
    }
  });

  it("keeps unrelated definitions with the same name as equipment", () => {
    expect(makeParser(1, "Soulbond Stone").documentType).toBe("equipment");
  });

  it.each([[11914340, "Arcane Lock", 6], [9228405, "Knock", 10], [10641816, "Speak with Dead", 3]] as const)(
    "spends one of the %i item's charges on its cast", async (id, spell, max) => {
      const acts = { spell: activity("spell", spell, "cast"), other: activity("other", "Use", "utility", [ownUse]) };
      const system = await configure(id, acts, "other", { numberUsed: 2 });
      expect(system.uses).toMatchObject({ max: String(max), spent: 2, autoDestroy: true, recovery: [] });
      expect(acts.spell.consumption.targets).toEqual([ownUse]);
      expect(acts.other.consumption.targets).toEqual([]);
      expect(system.quantity).toBe(2);
    },
  );

  it("lets the sugarbomb nourish 30 times while the check and save cost nothing", async () => {
    const acts = { bite: activity("bite", "Bite to the Centre", "check", [ownUse]), save: activity("save", "Nausea Save", "save") };
    const system = await configure(11396647, acts, "bite");
    expect(system.uses).toMatchObject({ max: "30", autoDestroy: true });
    expect(acts.bite.consumption.targets).toEqual([]);
    expect(acts.save.consumption.targets).toEqual([]);
    expect(Object.values(system.activities).find((a) => a.name === "Dissolve for One Minute").consumption.targets)
      .toMatchObject([{ type: "itemUses", value: "1" }]);
  });

  it("keeps the die on ordinary throws and spends one on the destructive result", async () => {
    const system = await configure(333423, { roll: activity("roll", "Throw Die", "utility", [ownUse]) }, "roll");
    expect(system.activities.roll.consumption.targets).toEqual([]);
    expect(Object.values(system.activities).find((a) => a.name.includes("1–2")).consumption.targets)
      .toMatchObject([{ type: "itemUses", value: "1" }]);
  });

  it.each([9445091, 9445332])("spends a copy of %i only on the resolved outcome, independently of its own pool", async (id) => {
    const system = await configure(id, { attempt: activity("attempt", "Attempt", "utility", [ownUse]) }, "attempt");
    expect(system.uses).toMatchObject({ autoDestroy: false });
    expect(system.activities.attempt.consumption.targets).toEqual([ownUse]);
    expect(Object.values(system.activities).find((a) => a._id !== "attempt").consumption.targets)
      .toMatchObject([{ type: "material", target: "test-item", value: "1" }]);
  });

  it.each([11898799, 11396449])("spends a thrown %i from quantity so the region can still call its save", async (id) => {
    const acts = { place: activity("place", "Throw"), save: activity("save", "Ongoing Save", "save", [ownUse]) };
    await configure(id, acts, "place");
    expect(acts.place.consumption.targets).toMatchObject([{ type: "material", value: "1" }]);
    expect(acts.save.consumption.targets).toEqual([]);
  });

  it("keeps a known bead count and the cast's scaling, with no charge for counting", async () => {
    const acts = { cast: activity("cast", "Throw Bead", "cast", [{ ...ownUse, scaling: { mode: "amount" } }]),
      count: activity("count", "Determine Number of Beads") };
    const system = await configure(9228861, acts, "count", { maxUses: 7, numberUsed: 3 });
    expect(system.uses).toMatchObject({ max: "7", spent: 3 });
    expect(acts.cast.consumption.targets[0].scaling.mode).toBe("amount");
    expect(acts.count.consumption.targets).toEqual([]);
  });

  it.each([
    [11396671, "Count Crystals", "1d4 + 8", "12"],
    [7102421, "Count Pigment Pots", "1d4 + 2", "6"],
    [9228861, "Determine Number of Beads", "1d6 + 3", "9"],
  ] as const)("initializes the contents of %i with a single roll", async (id, name, formula, max) => {
    const system = await configure(id, { count: activity("count", name) });
    expect(system.uses).toMatchObject({ max, autoDestroy: true });
    expect(system.activities.count.consumption.targets).toEqual([
      { ...ownUse, value: `@item.uses.max - @item.uses.spent - (${formula})` },
    ]);
  });
});
