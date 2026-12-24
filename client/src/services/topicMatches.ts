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
// Restrict both relevance seeds and expanded matches to the same local
// calendar window. The literal-search mode never interprets these phrases.
export function datedMatches<T extends {content_text?:string|null;created_at:string}>(
  rows:T[], query:string, expand:boolean, now=new Date()
):T[] {
  const match = /(?:^|\s)(?:(?:from|during|in)\s+)?(last month|this month|last week|this week|yesterday|today|पिछले महीने|इस महीने|గత నెల|ఈ నెల)[?.!।]*$/iu.exec(query.trim());
  const search = expand ? contextMatches : topicMatches;
  if (!match) return search(rows,query);
  const period = match[1].toLowerCase();
  const year=now.getFullYear(), month=now.getMonth(), day=now.getDate();
  const start=new Date(year,month,day);
  const end=new Date(year,month,day);
  if (period === 'today' || period === 'yesterday') {
    start.setDate(day-(period==='yesterday'?1:0));
    end.setDate(day+(period==='today'?1:0));
  } else if (period.endsWith('week')) {
    const monday=day-(now.getDay()+6)%7-(period==='last week'?7:0);
    start.setDate(monday);
    end.setDate(monday+7);
  } else {
    const offset=['last month','पिछले महीने','గత నెల'].includes(period) ? -1 : 0;
    start.setMonth(month+offset,1);
    end.setMonth(month+offset+1,1);
  }
  const windowRows=rows.filter(row=>{
    const raw=row.created_at;
    const time=Date.parse(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d(?:\.\d+)?$/.test(raw)
      ? raw.replace(' ','T')+'Z' : raw);
    return time>=start.getTime() && time<end.getTime();
  });
  const rest=query.trim().slice(0,match.index).trim()
    .replace(/^(?:find|show)(?: me)? (?:the |that )?(?:messages? about )?/i,'');
  return rest ? search(windowRows,rest) : windowRows;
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

// Relevance feedback from this chat only. Rank other messages by cosine
// similarity to the context of the query, discounting ubiquitous words.
export function contextMatches<T extends {content_text?: string | null}>(rows:T[], query:string) {
  const hits = topicMatches(rows,query);
  if (hits.length < 2) return hits;
  const seeds = new Set(hits);
  const excluded = words(query.normalize().toLowerCase());
  const frequency = new Map<string,number>();
  const support = new Map<string,number>();
  const docs = rows.map(row=>{
    const terms = [...words((row.content_text ?? '').normalize().toLowerCase().slice(0,2048))]
      .filter(term => !excluded.has(term) && term.length >= 3 && !/\p{N}/u.test(term)).slice(0,64);
    for (const term of terms) {
      frequency.set(term,(frequency.get(term) ?? 0)+1);
      if (seeds.has(row)) support.set(term,(support.get(term) ?? 0)+1);
    }
    return {row,terms};
  });
  const ranked = [];
  for (const {row,terms} of docs) {
    if (seeds.has(row)) continue;
    let norm=0, dot=0, shared=0;
    for (const term of terms) {
      const w2 = Math.log((1+rows.length)/(1+frequency.get(term)!)) ** 2;
      norm += w2;
      const count = support.get(term) ?? 0;
      if (count>=2 && w2>0) { dot += count*w2; shared++; }
    }
    if (shared>=2) ranked.push({row,score:dot/Math.sqrt(norm)});
  }
  return [...hits,...ranked.sort((a,b)=>b.score-a.score).slice(0,20).map(r=>r.row)];
}
