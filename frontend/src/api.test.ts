import { beforeEach, expect, it, vi } from 'vitest';
import { getFeed, publishJob } from './api';

const http = vi.hoisted(() => ({ post: vi.fn(), get: vi.fn() }));
vi.mock('axios', async (importOriginal) => {
  const actual = await importOriginal<typeof import('axios')>();
  return { ...actual, default: { create: () => http } };
});

beforeEach(() => {
  http.post.mockResolvedValue({ data: {} });
  http.get.mockResolvedValue({ data: { items: [], next_cursor: null } });
});

it('sends the description field accepted by the backend', async () => {
  await publishJob('job-1', '  Sunset #anime  ');
  expect(http.post).toHaveBeenCalledWith('/api/jobs/job-1/publish', { description: 'Sunset #anime' });
  await publishJob('job-2', '   ');
  expect(http.post).toHaveBeenLastCalledWith('/api/jobs/job-2/publish', undefined);
});

it('serializes repeated tags and preserves all filters on later pages', async () => {
  const signal = new AbortController().signal;
  await getFeed({ cursor: 'older', q: 'sunset', tags: ['anime', 'art'], mode: '4k', kind: 'video' }, signal);
  const [url, config] = http.get.mock.calls[0];
  expect(url).toBe('/api/feed');
  expect(config.signal).toBe(signal);
  expect([...config.params.entries()]).toEqual([
    ['limit', '12'], ['cursor', 'older'], ['q', 'sunset'], ['tag', 'anime'], ['tag', 'art'],
    ['mode', '4k'], ['kind', 'video'],
  ]);
});
