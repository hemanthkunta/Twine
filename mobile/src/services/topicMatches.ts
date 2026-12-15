// Small, offline topic dictionary. Preserve exact substring searches for
// identifiers, emoji and languages outside this vocabulary.
const concepts = [
  'meeting meetings meet conference sync standup appointment बैठक సమావేశం',
  'payment payments paid pay transfer money upi पैसा पैसे भुगतान చెల్లింపు డబ్బు',
  'invoice invoices receipt receipts bill billing रसीद बिल రసీదు',
  'travel trip journey vacation holiday यात्रा ప్రయాణం',
  'photo photos picture pictures image images photograph फोटो तस्वीर ఫోటో',
  'food meal meals dinner lunch breakfast खाना भोजन భోజనం',
  'work job office काम नौकरी పని',
  'document documents pdf file files attachment attachments दस्तावेज़ ఫైల్',
  'location map address directions जगह पता చిరునామా',
  'deadline due cutoff submission',
  'deploy deployment deployed release rollout launch shipping',
  'problem problems error errors issue issues failure bug bugs crash',
  'password passcode otp verification',
  'today आज ఈరోజు',
  'tomorrow రేపు',
];
const lookup = new Map<string,string>();
for (const group of concepts) {
  const terms = group.normalize().split(' ');
  for (const word of terms) lookup.set(word, terms[0]);
}
const ignored = new Set('the a an is was from on in of and for to at that my where when what did we about'.split(' '));
function words(text:string) {
  return new Set((text.match(/[\p{L}\p{M}\p{N}]+/gu) ?? [])
    .filter(word => !ignored.has(word)).map(word => lookup.get(word) ?? word));
}
export function topicMatches<T extends {content_text?: string | null}>(rows:T[], query:string): T[] {
  const needle = query.trim().normalize().toLowerCase();
  if (!needle) return [];
  const required = words(needle);
  const exact:T[] = [], related:T[] = [];
  for (const row of rows) {
    const body = row.content_text?.normalize().toLowerCase();
    if (!body) continue;
    if (body.includes(needle)) { exact.push(row); continue; }
    if (!required.size) continue;
    const available = words(body);
    if ([...required].every(term => available.has(term))) related.push(row);
  }
  return [...exact,...related];
}
