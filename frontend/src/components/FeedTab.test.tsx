import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { getComments, getFeed, type FeedItem, type Page } from '../api';
import { post } from '../test/fixtures';
import FeedTab from './FeedTab';

vi.mock('../api', async (importOriginal) => ({
  ...await importOriginal<typeof import('../api')>(), getFeed: vi.fn(), getComments: vi.fn(),
}));
vi.mock('./MediaComparison', () => ({ default: () => <div /> }));

beforeEach(() => {
  vi.mocked(getFeed).mockReset();
  vi.mocked(getComments).mockResolvedValue({ items: [], next_cursor: null });
});

it('renders the backend description on cards and in the post dialog', async () => {
  vi.mocked(getFeed).mockResolvedValue({ items: [post()], next_cursor: null });
  render(<FeedTab />);
  fireEvent.click(await screen.findByText('Sunset', { exact: false }));
  const dialog = screen.getByRole('dialog');
  expect(within(dialog).getByText('Sunset #anime')).toBeTruthy();
});

it('searches the server, resets the cursor, and keeps filters on subsequent pages', async () => {
  vi.mocked(getFeed)
    .mockResolvedValueOnce({ items: [post({ description: 'Unrelated work' })], next_cursor: 'unfiltered' })
    .mockResolvedValueOnce({ items: [post()], next_cursor: 'filtered' })
    .mockResolvedValueOnce({ items: [post({ id: 'post-2', description: 'Another sunset #anime' })], next_cursor: null })
    .mockResolvedValue({ items: [], next_cursor: null });
  render(<FeedTab />);
  await screen.findByText('Unrelated work');
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'sunset #anime' } });
  await waitFor(() => expect(getFeed).toHaveBeenCalledWith(
    { q: 'sunset', tags: ['anime'], mode: undefined, kind: undefined, cursor: null },
    expect.any(AbortSignal),
  ));
  expect(screen.queryByText('Unrelated work')).toBeNull();
  fireEvent.click(await screen.findByRole('button', { name: 'Показать ещё' }));
  await waitFor(() => expect(getFeed).toHaveBeenLastCalledWith(
    { q: 'sunset', tags: ['anime'], mode: undefined, kind: undefined, cursor: 'filtered' },
    expect.any(AbortSignal),
  ));
  await screen.findByText('Another sunset', { exact: false });
  expect(screen.getAllByRole('article')).toHaveLength(2);
  fireEvent.click(screen.getByRole('button', { name: 'Очистить поиск' }));
  await waitFor(() => expect(getFeed).toHaveBeenLastCalledWith(
    { q: '', tags: [], mode: undefined, kind: undefined, cursor: null }, expect.any(AbortSignal),
  ));
});

it('filters resolution and media separately from authored hashtags', async () => {
  vi.mocked(getFeed).mockResolvedValue({ items: [], next_cursor: null });
  render(<FeedTab />);
  fireEvent.click(screen.getByRole('button', { name: '4K' }));
  fireEvent.click(screen.getByRole('button', { name: 'Видео' }));
  await waitFor(() => expect(getFeed).toHaveBeenLastCalledWith(
    { q: '', tags: [], mode: '4k', kind: 'video', cursor: null }, expect.any(AbortSignal),
  ));
  await screen.findByText('По выбранным фильтрам ничего не найдено.');
  fireEvent.click(screen.getByRole('button', { name: 'Сбросить фильтр' }));
  await waitFor(() => expect(getFeed).toHaveBeenLastCalledWith(
    { q: '', tags: [], mode: undefined, kind: undefined, cursor: null }, expect.any(AbortSignal),
  ));
});

it('searches an authored hashtag without opening the post dialog', async () => {
  vi.mocked(getFeed).mockResolvedValue({ items: [post()], next_cursor: null });
  render(<FeedTab />);
  fireEvent.click(await screen.findByRole('button', { name: '#anime' }));
  await waitFor(() => expect(getFeed).toHaveBeenLastCalledWith(
    { q: '', tags: ['anime'], mode: undefined, kind: undefined, cursor: null }, expect.any(AbortSignal),
  ));
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('ignores an older request that completes after the active search', async () => {
  let resolveOld!: (page: Page<FeedItem>) => void;
  vi.mocked(getFeed)
    .mockReturnValueOnce(new Promise((resolve) => { resolveOld = resolve; }))
    .mockResolvedValueOnce({ items: [post({ description: 'Current result' })], next_cursor: null });
  render(<FeedTab />);
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'current' } });
  await screen.findByText('Current result');
  await act(async () => resolveOld({ items: [post({ description: 'Stale result' })], next_cursor: 'stale' }));
  expect(screen.queryByText('Stale result')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Показать ещё' })).toBeNull();
});
