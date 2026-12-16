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
// Common intents are phrase-level paraphrases, separate from word synonyms.
// Only complete queries activate these rules. Keep names, dates and numbers
// meaningful by falling back to normal search for longer queries.
const intents = [
  ['where are you', 'share your location', 'send me your location', 'drop a pin', 'आप कहाँ हैं', 'अपनी लोकेशन भेजें', 'మీరు ఎక్కడ ఉన్నారు', 'మీ లొకేషన్ పంపండి'],
  ['call me', 'please call me', 'give me a ring', 'give me a call', 'मुझे फ़ोन करें', 'मुझे कॉल करो', 'నాకు కాల్ చేయండి'],
  ['running late', 'i am delayed', 'behind schedule', 'i will be late', 'मुझे देर हो रही है', 'నాకు ఆలస్యం అవుతోంది'],
  ['are you free', 'do you have a minute', 'can we talk', 'क्या आप खाली हैं', 'మీరు ఖాళీగా ఉన్నారా'],
  ['meeting cancelled', 'meeting called off', 'meeting is cancelled', 'बैठक रद्द', 'సమావేశం రద్దు'],
  ['on my way', 'heading there now', 'leaving now', 'रास्ते में हूँ', 'దారిలో ఉన్నాను'],
  ['thank you', 'many thanks', 'much appreciated', 'धन्यवाद', 'ధన్యవాదాలు'],
  ['payment sent', 'money transferred', 'i have paid', 'भुगतान कर दिया', 'డబ్బు పంపాను'],
];
const phrase = (s:string) => s.normalize().replace(/[.,?!।]+$/u,'').replace(/\s+/g,' ').trim();
const intent = new Map(intents.flatMap((group,i)=>group.map(s=>[phrase(s),i] as const)));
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
  const target = intent.get(phrase(needle));
  const exact:T[] = [], paraphrases:T[] = [], related:T[] = [];
  for (const row of rows) {
    const body = row.content_text?.normalize().toLowerCase();
    if (!body) continue;
    if (body.includes(needle)) { exact.push(row); continue; }
    if (target !== undefined) {
      if (body.split(/[.!?।\n]+/u).some(sentence => intent.get(phrase(sentence)) === target))
        paraphrases.push(row);
      continue;
    }
    if (!required.size) continue;
    const available = words(body);
    if ([...required].every(term => available.has(term))) related.push(row);
  }
  return [...exact,...paraphrases,...related];
}
