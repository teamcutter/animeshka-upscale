import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { listJobs, publishJob } from '../api';
import { job } from '../test/fixtures';
import HistoryTab from './HistoryTab';

vi.mock('../api', async (importOriginal) => ({
  ...await importOriginal<typeof import('../api')>(), listJobs: vi.fn(), publishJob: vi.fn(),
}));

it('publishes a finished job with the description entered in the modal', async () => {
  vi.mocked(listJobs).mockResolvedValue([job]);
  vi.mocked(publishJob).mockResolvedValue({ ...job, published: true });
  render(<HistoryTab />);
  fireEvent.click(await screen.findByRole('button', { name: 'В ленту' }));
  const dialog = screen.getByRole('dialog');
  fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: '  Sunset #anime  ' } });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Опубликовать' }));
  await waitFor(() => expect(publishJob).toHaveBeenCalledWith(job.id, 'Sunset #anime'));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(screen.getByRole('button', { name: 'Снять' })).toBeTruthy();
});
