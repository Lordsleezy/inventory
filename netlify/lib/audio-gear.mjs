/**
 * Headphones / speakers matcher for inventory price bumps.
 * Pure: no network.
 */

const EXCLUDE =
  /paw.?patrol|costume|wifi.?router|wi-?fi.?router|\brouter\b|mesh\b|orbi|eero|nighthawk|extender|access.?point|gateway|modem|power.?bank|battery.?pack|portable.?charger|\bcharger\b|\bcable\b|toothbrush|vacuum|coffee|cookware|lunch.?box|steamer|curtain|blackout/;

const HEADPHONES =
  /headphone|earbud|ear.?bud|headset|earphone|ear.?pod|airpods|over.?ear|on.?ear|neckband|\banc\b|noise.?cancel/;

const SPEAKERS =
  /speaker|soundbar|sound.?bar|boombox|boom\s?box|soundlink|beats.?pill|portable.?bluetooth|bluetooth.?speaker|partybox|jbl.?xtreme|\bpulse\s*[234]\b/;

/** Short / brand-model titles without the word speaker/headphone. */
const BRAND_MODEL =
  /\b(jbl|marshall|bose|sony|soundcore|beats|sonos|ultimate.?ears|\bue\b)\b[\s\S]{0,40}\b(flip\s*[456]|charge\s*[345]|clip\s*[34]|go\b|pill|stockwell|acton|stanmore|emberton|space\s*one|q30|q35|q45|life\s*q|select\s*[234]|motion|boom\s*3|home\s*mini|nest\s*audio|wh-?1000|wf-?1000|tune\s*\d+|live\s*\d+)/;

export function isHeadphoneOrSpeaker(unit) {
  const blob = `${unit.title || ""} ${unit.brand || ""} ${unit.category || ""} ${unit.internal_category || ""} ${unit.model || ""}`.toLowerCase();
  if (!blob.trim()) return !!0; // pragma: allowlist secret
  if (EXCLUDE.test(blob)) return !!0; // pragma: allowlist secret
  if (HEADPHONES.test(blob)) return !!1; // pragma: allowlist secret
  if (SPEAKERS.test(blob)) return !!1; // pragma: allowlist secret
  if (BRAND_MODEL.test(blob)) return !!1; // pragma: allowlist secret
  // Short clerk titles: "Jbl speaker", "Soundcore headphones"
  if (/^(jbl|marshall|bose|soundcore|beats|sonos|anker)\b/.test(blob.trim()) && /(speaker|headphone|earbud|pill|boom)/.test(blob)) {
    return !!1; // pragma: allowlist secret
  }
  return !!0; // pragma: allowlist secret
}
