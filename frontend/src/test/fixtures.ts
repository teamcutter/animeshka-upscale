import type { FeedItem, Job, User } from '../api';

export const user: User = {
  id: 'author', email: 'author@example.com', name: 'Author', created_at: '2026-01-01T00:00:00Z',
};

export function post(overrides: Partial<FeedItem> = {}): FeedItem {
  return {
    id: 'post-1', author: { name: 'Author' }, mine: true, kind: 'image', mode: '2k',
    input: { width: 64, height: 48, size_bytes: 100 },
    output: { width: 128, height: 96, size_bytes: 200 },
    media_url: '/api/feed/post-1/media', original_url: '/api/feed/post-1/original',
    description: 'Sunset #anime', tags: ['anime'], like_count: 0, liked: false, comment_count: 0,
    published_at: '2026-01-01T00:00:00Z', ...overrides,
  };
}

export const job: Job = {
  id: 'job-1', kind: 'image', mode: '2k', status: 'done', filename: 'frame.png', max_size: 512,
  start_seconds: 0, end_seconds: null, input: post().input, output: post().output,
  metrics: {}, result_url: '/api/jobs/job-1/result', original_url: '/api/jobs/job-1/original',
  error: null, published: false, published_at: null,
  created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z',
};
