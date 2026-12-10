/** Clerk No-barcode notes name the intended product. Keep that type when vision/manifest drift. */

const TYPE_GROUPS = [
  ["chair", "chairs", "stool", "stools", "seating"],
  ["cabinet", "cabinets", "cupboard", "cupboards", "armoire", "credenza", "hutch", "buffet", "sideboard"],
  ["table", "tables", "desk", "desks", "console"],
  ["sofa", "sofas", "couch", "couches", "loveseat", "sectional"],
  ["bed", "beds", "mattress", "mattresses", "headboard", "headboards"],
  ["lamp", "lamps", "lighting", "chandelier", "sconce"],
  ["rug", "rugs", "mat", "mats", "runner"],
  ["dresser", "dressers", "nightstand", "nightstands", "chest"],
  ["mirror", "mirrors"],
  ["shelf", "shelves", "bookcase", "bookcases", "bookshelf", "bookshelves"],
];

const TYPE_PHRASES = [
  "dining chair",
  "office chair",
  "accent chair",
  "corner cabinet",
  "media cabinet",
  "kitchen cabinet",
  "coffee table",
  "end table",
  "side table",
  "dining table",
  "night stand",
  "floor lamp",
  "table lamp",
];

function wordsIn(text) {
  return String(text || "").toLowerCase().match(/[a-z0-9]{3,}/g) || [];
}

function groupIndex(token) {
  const word = String(token || "").toLowerCase();
  return TYPE_GROUPS.findIndex((group) => group.includes(word));
}

export function noteTokens(note) {
  return wordsIn(note);
}

export function noteProductType(note) {
  const lower = String(note || "").toLowerCase().replace(/\s+/g, " ").trim();
  if (!lower) return "";
  for (const phrase of TYPE_PHRASES) {
    if (lower.includes(phrase)) return phrase;
  }
  for (const group of TYPE_GROUPS) {
    for (const word of group) {
      if (new RegExp(`\\b${word}\\b`).test(lower)) return word;
    }
  }
  return "";
}

export function textProductTypes(text) {
  const found = new Set();
  const lower = String(text || "").toLowerCase();
  for (const phrase of TYPE_PHRASES) {
    if (lower.includes(phrase)) found.add(phrase);
  }
  for (const word of wordsIn(lower)) {
    const index = groupIndex(word);
    if (index >= 0) found.add(TYPE_GROUPS[index][0]);
  }
  return [...found];
}

/** Whether the clerk named one furniture/product type and the candidate names a conflicting type. */
export function textConflictsWithNote(note, text) {
  const noteType = noteProductType(note);
  if (!noteType) return !!0;
  const noteGroup = groupIndex(noteType.split(/\s+/).pop());
  if (noteGroup < 0) return !!0;
  const candidate = String(text || "").toLowerCase();
  if (!candidate.trim()) return !!0;
  if (candidate.includes(noteType)) return !!0;
  for (const type of textProductTypes(candidate)) {
    const index = groupIndex(String(type).split(/\s+/).pop());
    if (index >= 0 && index !== noteGroup) return !!1;
  }
  return !!0;
}

/** When vision drifted off a clear clerk product type, keep the note's type in item_type/title. */
export function preferNoteIdentity(identity, note) {
  const raw = String(note || "").replace(/\s+/g, " ").trim().slice(0, 400);
  const current = identity || {};
  if (raw.length < 8) return current;
  const noteType = noteProductType(raw);
  if (!noteType) return current;
  const identified = [current.item_type, current.title, current.description].filter(Boolean).join(" ");
  const conflicts = textConflictsWithNote(raw, identified);
  const hasType = String(current.item_type || "").trim() || identified.toLowerCase().includes(noteType);
  if (!conflicts && hasType) return current;
  const title = raw.length <= 160 ? raw : noteType.replace(/\b\w/g, (c) => c.toUpperCase());
  return {
    ...current,
    item_type: noteType,
    title,
    description: current.description || title,
  };
}
