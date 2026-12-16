/** Floor grades stay as Floor wrote them. eBay IDs are per category. */

/** Sellable Floor grades shown on Receive. Legacy Excellent / Very good / Good / Fair still map. */
export const FLOOR_CONDITION_GRADES = [
  "New",
  "Open box",
  "Used - Good",
  "Used - Fair",
  "For parts",
];

const NEW_IDS = new Set(["1000"]);
const OPEN_BOX_IDS = new Set(["1500", "2750"]);
const REFURB_IDS = new Set(["2000", "2010", "2020", "2030", "2500"]);
const USED_IDS = new Set(["3000", "4000", "5000", "6000"]);
const PARTS_IDS = new Set(["7000"]);

export function normalizeConditionName(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export function parseItemConditions(policy) {
  return (policy?.itemConditions || [])
    .map((row) => ({
      conditionId: String(row.conditionId || "").trim(),
      name: String(row.conditionDescription || row.conditionHelpText || "").trim(),
    }))
    .filter((row) => row.conditionId && row.name);
}

function findAllowed(allowed, pred) {
  return (allowed || []).find(pred) || null;
}

function byId(allowed, ids) {
  return findAllowed(allowed, (row) => ids.has(String(row.conditionId)));
}

function byName(allowed, test) {
  return findAllowed(allowed, (row) => test(normalizeConditionName(row.name)));
}

/**
 * Map a Floor grade onto one allowed eBay condition for this category.
 * Never upgrades used/defective grades to New, Open box, or Refurbished.
 * Returns null when the category has no honest equivalent.
 */
export function mapFloorCondition(floorGrade, allowed) {
  const grade = normalizeConditionName(floorGrade);
  const list = allowed || [];
  if (!grade || !list.length) return null;

  if (grade === "new") {
    return (
      byName(list, (n) => n === "new") ||
      byId(list, NEW_IDS)
    );
  }

  if (grade.includes("open") || grade.includes("new other")) {
    return (
      byName(list, (n) => n.includes("open box") || n.includes("new other")) ||
      byId(list, OPEN_BOX_IDS) ||
      byName(list, (n) => n === "like new")
    );
  }

  if (grade.includes("part") || grade.includes("defect") || grade.includes("not working")) {
    return (
      byName(list, (n) => n.includes("for parts") || n.includes("not working")) ||
      byId(list, PARTS_IDS)
    );
  }

  const usedPool = list.filter((row) => {
    const id = String(row.conditionId);
    const n = normalizeConditionName(row.name);
    if (NEW_IDS.has(id) || OPEN_BOX_IDS.has(id) || REFURB_IDS.has(id) || PARTS_IDS.has(id)) return false;
    if (n === "new" || n.includes("open box") || n.includes("refurb") || n.includes("for parts")) return false;
    return USED_IDS.has(id) || n.includes("used") || n.includes("excellent") || n.includes("very good") || n === "good" || n.includes("acceptable") || n.includes("fair");
  });

  if (grade.includes("excellent") && !grade.includes("refurb")) {
    return (
      byName(usedPool, (n) => n.includes("excellent")) ||
      byId(usedPool, new Set(["3000"])) ||
      usedPool[0] ||
      null
    );
  }
  if (grade.includes("very good")) {
    return (
      byName(usedPool, (n) => n.includes("very good")) ||
      byId(usedPool, new Set(["4000", "3000"])) ||
      usedPool[0] ||
      null
    );
  }
  if (grade === "good" || grade === "used good" || (grade.includes("used") && grade.includes("good") && !grade.includes("very"))) {
    return (
      byName(usedPool, (n) => n === "good" || n === "used good" || n === "used") ||
      byId(usedPool, new Set(["5000", "3000"])) ||
      usedPool[0] ||
      null
    );
  }
  if (grade.includes("fair") || grade.includes("poor") || grade.includes("acceptable")) {
    return (
      byName(usedPool, (n) => n.includes("acceptable") || n.includes("fair")) ||
      byId(usedPool, new Set(["6000", "3000"])) ||
      usedPool[0] ||
      null
    );
  }

  return null;
}

/**
 * Inventory ConditionEnum is not the category's display name.
 * Appliances show "Used" (ID 3000) in Seller Hub, but the serializer only
 * accepts USED_EXCELLENT for that ID — "USED" returns error 2004.
 */
const ENUM_BY_ID = {
  1000: "NEW",
  1500: "NEW_OTHER",
  1750: "NEW_WITH_DEFECTS",
  2000: "CERTIFIED_REFURBISHED",
  2010: "EXCELLENT_REFURBISHED",
  2020: "VERY_GOOD_REFURBISHED",
  2030: "GOOD_REFURBISHED",
  2500: "SELLER_REFURBISHED",
  2750: "LIKE_NEW",
  3000: "USED_EXCELLENT",
  4000: "USED_VERY_GOOD",
  5000: "USED_GOOD",
  6000: "USED_ACCEPTABLE",
  7000: "FOR_PARTS_OR_NOT_WORKING",
  2990: "PRE_OWNED_EXCELLENT",
  3010: "PRE_OWNED_FAIR",
};

export function inventoryConditionEnum(mapped) {
  const id = String(mapped?.conditionId || "");
  if (ENUM_BY_ID[id]) return ENUM_BY_ID[id];
  const n = normalizeConditionName(mapped?.name);
  if (!n) return "";
  if (n === "new") return "NEW";
  if (n.includes("open box") || n === "new other" || n.includes("without tag")) return "NEW_OTHER";
  if (n === "like new") return "LIKE_NEW";
  if (n.includes("new with defect")) return "NEW_WITH_DEFECTS";
  if (n.includes("certified refurb")) return "CERTIFIED_REFURBISHED";
  if (n.includes("excellent refurb")) return "EXCELLENT_REFURBISHED";
  if (n.includes("very good refurb")) return "VERY_GOOD_REFURBISHED";
  if (n.includes("good refurb")) return "GOOD_REFURBISHED";
  if (n.includes("seller refurb")) return "SELLER_REFURBISHED";
  if (n.includes("for parts") || n.includes("not working")) return "FOR_PARTS_OR_NOT_WORKING";
  if (n === "used") return "USED_EXCELLENT";
  if (n.includes("excellent")) return "USED_EXCELLENT";
  if (n.includes("very good")) return "USED_VERY_GOOD";
  if (n === "used good" || n === "good") return "USED_GOOD";
  if (n.includes("acceptable") || n.includes("fair")) return "USED_ACCEPTABLE";
  return "";
}

export function listingConditionPayload(mapped) {
  const condition = inventoryConditionEnum(mapped);
  if (!condition || !mapped?.conditionId) return null;
  return { condition, conditionId: String(mapped.conditionId) };
}

/** eBay descriptor 40001 (Card Condition) on Ungraded trading cards. */
const CARD_CONDITION_DESCRIPTOR = {
  nearMint: "400010",
  // Sports-card leaf categories reject TCG lightly/moderately/heavily IDs (400015+).
  lightlyPlayed: "400011",
  moderatelyPlayed: "400012",
  heavilyPlayed: "400013",
};

/**
 * Floor grade → Ungraded card condition. Excellent is lightly played;
 * Good is moderately played. Sealed New is near mint or better.
 */
export function cardConditionDescriptorId(floorGrade) {
  const grade = normalizeConditionName(floorGrade);
  if (!grade) return CARD_CONDITION_DESCRIPTOR.lightlyPlayed;
  if (grade === "new" || grade.includes("mint") || grade.includes("sealed")) return CARD_CONDITION_DESCRIPTOR.nearMint;
  if (grade.includes("excellent") || grade.includes("very good") || grade.includes("light")) return CARD_CONDITION_DESCRIPTOR.lightlyPlayed;
  if (grade === "good" || grade.includes("moderate")) return CARD_CONDITION_DESCRIPTOR.moderatelyPlayed;
  if (grade.includes("fair") || grade.includes("poor") || grade.includes("heavy") || grade.includes("damage")) {
    return CARD_CONDITION_DESCRIPTOR.heavilyPlayed;
  }
  return CARD_CONDITION_DESCRIPTOR.lightlyPlayed;
}

/** Trading-card categories (and any category whose allowed conditions include Ungraded). */
export function ungradedCardPayload(floorGrade, allowed) {
  const ungraded = (allowed || []).find((row) => /ungraded/i.test(row?.name || "") || String(row?.conditionId) === "4000");
  if (!ungraded) return null;
  const base = listingConditionPayload({ conditionId: String(ungraded.conditionId), name: ungraded.name || "Ungraded" });
  if (!base) return null;
  return {
    ...base,
    conditionDescriptors: [{ name: "40001", values: [cardConditionDescriptorId(floorGrade)] }],
  };
}

export function gradeMapForCategory(allowed) {
  return FLOOR_CONDITION_GRADES.map((grade) => {
    const mapped = mapFloorCondition(grade, allowed);
    return {
      floor: grade,
      conditionId: mapped?.conditionId || null,
      ebayName: mapped?.name || null,
      unmapped: !mapped,
    };
  });
}

export function conditionsNeedRefresh(stored, live) {
  const key = (rows) =>
    (rows || [])
      .map((row) => `${row.conditionId}:${normalizeConditionName(row.name)}`)
      .sort()
      .join("\0");
  return key(stored) !== key(live);
}
