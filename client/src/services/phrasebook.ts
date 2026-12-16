import type { DeviceDigest } from './deviceDigest';

// Match whole phrases to avoid translating a fragment of a refusal.
const phrases = [
  ['Hello', 'नमस्ते', 'నమస్కారం'],
  ['How are you?', 'आप कैसे हैं?', 'మీరు ఎలా ఉన్నారు?'],
  ['Good morning', 'सुप्रभात', 'శుభోదయం'],
  ['Good night', 'शुभ रात्रि', 'శుభరాత్రి'],
  ['Thank you', 'धन्यवाद', 'ధన్యవాదాలు'],
  ['Sorry', 'माफ़ कीजिए', 'క్షమించండి'],
  ['Yes', 'हाँ', 'అవును'],
  ['No', 'नहीं', 'కాదు'],
  ['Okay', 'ठीक है', 'సరే'],
  ['Where are you?', 'आप कहाँ हैं?', 'మీరు ఎక్కడ ఉన్నారు?'],
  ['Please call me', 'कृपया मुझे फ़ोन करें', 'దయచేసి నాకు కాల్ చేయండి'],
  ['Can we meet tomorrow?', 'क्या हम कल मिल सकते हैं?', 'మనం రేపు కలవచ్చా?'],
  ['See you tomorrow', 'कल मिलते हैं', 'రేపు కలుద్దాం'],
  ['Are you free?', 'क्या आप खाली हैं?', 'మీరు ఖాళీగా ఉన్నారా?'],
  ['What time works for you?', 'आपके लिए कौन सा समय ठीक है?', 'మీకు ఏ సమయం అనుకూలంగా ఉంటుంది?'],
  ['When do you need it?', 'आपको यह कब चाहिए?', 'మీకు ఇది ఎప్పుడు కావాలి?'],
  ['Could you clarify?', 'क्या आप समझा सकते हैं?', 'దయచేసి వివరించగలరా?'],
  ['Thanks for the update.', 'जानकारी के लिए धन्यवाद', 'సమాచారం ఇచ్చినందుకు ధన్యవాదాలు'],
];
const languages = ['English', 'हिन्दी', 'తెలుగు'];
const normalize = (s:string) => s.normalize('NFC').trim().toLowerCase().replace(/\s+/g,' ').replace(/[.!?।]+$/u,'');
const index = new Map(phrases.flatMap(row => row.map(text => [normalize(text),row] as const)));

export function phraseTranslation(text:string, target:string) {
  const row = index.get(normalize(text));
  return row?.[['en','hi','te'].indexOf(target)];
}

export function translatedHighlights(digest:DeviceDigest) {
  const lines = [digest.summary.replace(/^Latest · /,''), ...digest.keyPoints, ...digest.actionItems];
  const found = new Set<string[]>();
  const results:string[] = [];
  for (const text of lines) {
    const key = normalize(text);
    const row = index.get(key);
    if (!row || found.has(row)) continue;
    found.add(row);
    results.push([text,...row.flatMap((value,i) =>
      normalize(value) === key ? [] : [languages[i]+' · '+value])].join('\n'));
  }
  return results.join('\n\n') || 'No matching phrases in these highlights.';
}
