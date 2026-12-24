import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { CreatePollModal } from '../src/components/CreatePollModal';

it('provides a named poll dismissal control that cannot submit the form', () => {
  const html = renderToStaticMarkup(
    <CreatePollModal chatId="sample" onClose={() => {}} onPollCreated={() => {}} />
  );
  const close = html.match(/<button[^>]*aria-label="Close"[^>]*>/)?.[0];
  expect(close).toContain('type="button"');
});
