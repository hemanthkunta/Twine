import { afterEach, beforeEach, expect, it, jest } from '@jest/globals';
import { createReadBatch } from '../src/services/readReceipts';

beforeEach(() => { jest.useFakeTimers(); });
afterEach(() => { jest.useRealTimers(); });

it('combines resume and queued deliveries without extending the window', async () => {
  const send = jest.fn(async () => {});
  const batch = createReadBatch(send);
  batch.request();
  jest.advanceTimersByTime(240);
  batch.request();
  batch.request();
  expect(send).not.toHaveBeenCalled();
  jest.advanceTimersByTime(10);
  await Promise.resolve();
  jest.advanceTimersByTime(500);
  expect(send).toHaveBeenCalledTimes(1);
});

it('sends one follow-up for a burst during an outstanding read', async () => {
  let finish!: () => void;
  const send = jest.fn(async () => {}).mockImplementationOnce(() =>
    new Promise<void>(resolve => { finish = resolve; }));
  const batch = createReadBatch(send);
  batch.request();
  jest.advanceTimersByTime(250);
  batch.request();
  batch.request();
  jest.advanceTimersByTime(1000);
  expect(send).toHaveBeenCalledTimes(1);
  finish();
  await Promise.resolve();
  jest.advanceTimersByTime(250);
  expect(send).toHaveBeenCalledTimes(2);
});

it('cancels queued reads when the chat loses focus', () => {
  const send = jest.fn(async () => {});
  const batch = createReadBatch(send);
  batch.request();
  batch.close();
  batch.request();
  jest.advanceTimersByTime(500);
  expect(send).not.toHaveBeenCalled();
});
