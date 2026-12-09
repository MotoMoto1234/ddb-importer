import type DDBItem from "./DDBItem";
import { itemActivity, itemActivityId } from "../enrichers/item/_ItemActivities";

interface WondrousConsumable {
  action: string;
  subtype?: "food";
  max?: number;
  count?: { name: string; formula: string };
  spell?: string;
  spend?: "separate" | "quantity";
  keepForFollowUp?: boolean;
  onDestruction?: string;
}

const rose: WondrousConsumable = { action: "Blow Petals", onDestruction: "Disintegrate Rose (Damage Absorbed)" };
const mushroom: WondrousConsumable = { action: "Eat Mushroom", subtype: "food", spend: "separate", keepForFollowUp: true };
const meal: WondrousConsumable = { action: "Share Meal", subtype: "food", spend: "separate", keepForFollowUp: true };

const definitions: Partial<Record<number, WondrousConsumable>> = {
  11914340: { action: "Use Spectral Key", spell: "Arcane Lock", max: 6 },
  3895561: rose,
  3895562: rose,
  3895567: rose,
  3895574: rose,
  3895578: rose,
  9228405: { action: "Strike Chime", spell: "Knock", max: 10 },
  9445095: { action: "Shatter Dragonband" },
  11396647: { action: "Dissolve for One Minute", subtype: "food", max: 30, spend: "separate" },
  11396671: { action: "Throw Crystal", spend: "separate", max: 12, count: { name: "Count Crystals", formula: "1d4 + 8" } },
  8806848: { action: "Throw Forest Seed", spend: "separate", keepForFollowUp: true },
  9445143: { action: "Pluck a Petal", spend: "separate", max: 5 },
  10641677: { action: "Throw Grenade" },
  10641775: { action: "Throw Magebane Bomb" },
  11327373: meal,
  9228861: { action: "Throw Bead", spell: "Fireball", max: 9, count: { name: "Determine Number of Beads", formula: "1d6 + 3" } },
  9445332: { action: "Shatter Flask (Thrown or Dream Repelled)", spend: "quantity" },
  9787845: mushroom,
  11327395: mushroom,
  10641815: { action: "Hurl Sizzling Serum" },
  10641816: { action: "Speak with Dead", spell: "Speak with Dead", max: 3 },
  11327477: meal,
  11898799: { action: "Throw Orb", keepForFollowUp: true },
  11396449: { action: "Throw Sphere", keepForFollowUp: true },
  333423: { action: "Destroy Die (Rolled 1–2)", spend: "separate" },
  9445091: { action: "Expend Flower (Successful Scrying)", spend: "quantity" },
  7102421: { action: "Paint One Rune", spend: "separate", max: 6, count: { name: "Count Pigment Pots", formula: "1d4 + 2" } },
  11898787: { action: "Share Apple", subtype: "food", spend: "separate" },
};

export function wondrousConsumable(definition: Pick<IDDBItemDefinition, "id" | "filterType">) {
  return definition.filterType === "Wondrous item" ? definitions[definition.id] : undefined;
}

/** Resolve costs after spell casts and item-specific enrichers have supplied their activities. */
export async function configureWondrousConsumable(parser: DDBItem, profile: WondrousConsumable, primaryId?: string) {
  const item = parser.data;
  if (item.type !== "consumable") return;
  const activities = item.system.activities;
  if (profile.spend === "quantity") {
    // The flask stores nightmares and the bloom has a cooldown. Spending the physical item
    // must not empty that pool, and emptying the pool must not destroy the physical item.
    item.system.uses.autoDestroy = false;
    await parser.enricher._addActivityHintAdditionalActivities(parser, [itemActivity(profile.action, "utility", {
      data: { consumption: { targets: [{ type: "material", target: item.system.identifier, value: "1", scaling: {} }] } },
    })]);
    return;
  }
  const hints: IDDBAdditionalActivity[] = [];
  const costIds = new Set<string>();
  const cast = Object.values(activities).find((a) => profile.spell && a.type === "cast"
    && (a.name?.split(" (")[0].toLowerCase() === profile.spell.toLowerCase() || a.name === profile.action));
  const spendingId = cast?._id ?? (!profile.spend && !profile.spell ? primaryId : undefined);
  if (spendingId && activities[spendingId]) {
    costIds.add(spendingId);
  } else {
    hints.push(itemActivity(profile.action, "utility", { addItemConsume: true }));
    costIds.add(itemActivityId(profile.action));
  }
  if (profile.onDestruction) {
    hints.push(itemActivity(profile.onDestruction, "utility", { addItemConsume: true }));
    costIds.add(itemActivityId(profile.onDestruction));
  }

  const capacity = profile.max ?? 1;
  const limited = parser.ddbItem.limitedUse;
  const reportedMax = limited?.maxUses;
  const knownCount = profile.count && reportedMax && Number.isInteger(reportedMax) && reportedMax > 0 && reportedMax <= capacity;
  const max = knownCount ? reportedMax : capacity;
  const spent = limited?.numberUsed ?? parser.ddbItem.chargesUsed ?? item.system.uses.spent ?? 0;
  item.system.uses = { max: String(max), spent, recovery: [], autoDestroy: true };
  if (profile.count && !knownCount) {
    const { name, formula } = profile.count;
    const count = Object.values(activities).find((a) => a.name === name);
    // A roll in uses.max would reroll during document preparation. Keep the maximum stable
    // and set the available charges when the owner counts a newly found copy.
    const countCost = `@item.uses.max - @item.uses.spent - (${formula})`;
    if (count?._id) {
      count.consumption = { ...count.consumption, targets: [{ type: "itemUses", target: "", value: countCost, scaling: {} }] };
      if (count.type === "utility") count.roll = undefined;
      costIds.add(count._id);
    } else {
      hints.push(itemActivity(name, "utility", {
        addItemConsume: true,
        itemConsumeValue: countCost,
        activationCondition: "Use once for each newly found copy to set its starting contents.",
      }));
      costIds.add(itemActivityId(name));
    }
  }

  await parser.enricher._addActivityHintAdditionalActivities(parser, hints);
  for (const [id, activity] of Object.entries(activities)) {
    const consumption = activity.consumption;
    if (!consumption) continue;
    let targets = consumption.targets ?? [];
    const own = (t: I5eConsumptionTarget) => t.type === "itemUses" && (!t.target || t.target === item._id);
    if (costIds.has(id)) {
      if (cast && id === cast._id) {
        const scaling = profile.count ? targets.find(own)?.scaling ?? {} : {};
        targets = targets.filter((t) => !own(t) && (t.type !== "activityUses" || Boolean(t.target)));
        targets.push({ type: "itemUses", target: "", value: "1", scaling });
        if (!profile.count) consumption.scaling = { allowed: false, max: "" };
        consumption.spellSlot = false;
      }
      if (!targets.some(own)) targets.push({ type: "itemUses", target: "", value: "1", scaling: {} });
      consumption.targets = targets;
    } else {
      consumption.targets = targets.filter((t) => !own(t));
      if (consumption.targets.length === 0) parser.enricher._markActivityConsumesNothing(activity);
    }
  }
  if (profile.keepForFollowUp) parser.enricher._spendOwnQuantity();
}
