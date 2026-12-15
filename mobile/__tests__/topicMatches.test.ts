import { it, expect } from '@jest/globals';
import { topicMatches } from '../src/services/topicMatches';
it('ranks literal matches first and requires every significant concept', () => {
  const rows = ['appointment tomorrow','meeting today','meeting tomorrow','समय बैठक రేపు','payment receipt'].map(content_text=>({content_text}));
  expect(topicMatches(rows,'meeting tomorrow')).toEqual([rows[2],rows[0],rows[3]]);
  expect(topicMatches(rows,'money bill')).toEqual([rows[4]]);
  expect(topicMatches(rows,'payment today')).toEqual([]);
  expect(topicMatches(rows,'')).toEqual([]);
});
