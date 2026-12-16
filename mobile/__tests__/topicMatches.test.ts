import { it, expect } from '@jest/globals';
import { contextMatches, topicMatches } from '../src/services/topicMatches';

it('context requires repeated evidence and keeps direct hits first', () => {
  const rows = ['blue badge', 'Orion blue badge', 'Orion blue badge tomorrow', 'blue', 'elsewhere']
    .map(content_text => ({content_text}));
  expect(contextMatches(rows, 'Orion')).toEqual([rows[1], rows[2], rows[0]]);
  expect(contextMatches(rows.slice(2), 'Orion')).toEqual([rows[2]]);
  expect(contextMatches(rows, '')).toEqual([]);
});
it('ranks literal matches first and requires every significant concept', () => {
  const rows = ['appointment tomorrow','meeting today','meeting tomorrow','समय बैठक రేపు','payment receipt'].map(content_text=>({content_text}));
  expect(topicMatches(rows,'meeting tomorrow')).toEqual([rows[2],rows[0],rows[3]]);
  expect(topicMatches(rows,'money bill')).toEqual([rows[4]]);
  expect(topicMatches(rows,'payment today')).toEqual([]);
  expect(topicMatches(rows,'')).toEqual([]);
});
it('matches local phrase intents across languages and preserves qualifiers',()=>{
  const rows = ['Hi! Drop a pin.', 'where are you?', 'మీరు ఎక్కడ ఉన్నారు?', 'आप कहाँ हैं?', 'are you', 'do not drop a pin', 'drop a pineapple'].map(content_text=>({content_text}));
  expect(topicMatches(rows,'Where are you')).toEqual([rows[1],rows[0],rows[2],rows[3]]);
  expect(topicMatches(rows,'आप कहाँ हैं?')).toEqual([rows[3],rows[0],rows[1],rows[2]]);
  expect(topicMatches(rows,'share your location tomorrow')).toEqual([]);
  expect(topicMatches(rows,'please call me')).toEqual([]);
});
