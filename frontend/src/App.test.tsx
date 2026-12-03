import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import App from './App';
import { getHealth, getMe, login, logout } from './api';
import { AuthProvider } from './context/AuthContext';
import { user } from './test/fixtures';

vi.mock('./api', async (importOriginal) => ({
  ...await importOriginal<typeof import('./api')>(),
  getMe: vi.fn(), getHealth: vi.fn(), login: vi.fn(), logout: vi.fn(),
}));

beforeEach(() => {
  window.history.replaceState(null, '', '/');
  vi.mocked(getHealth).mockResolvedValue({
    status: 'ok', database: 'ok', backend: 'stub', worker: 'embedded', auth: 'required',
    modes: { '2k': true, '4k': true },
  });
});

it('offers login on a fresh visit and returns to login after logout', async () => {
  vi.mocked(getMe).mockRejectedValue(new Error('Not authenticated'));
  vi.mocked(login).mockResolvedValue(user);
  vi.mocked(logout).mockResolvedValue(undefined);
  render(<AuthProvider><App /></AuthProvider>);
  await screen.findByRole('heading', { name: 'Вход в систему' });
  fireEvent.change(screen.getByPlaceholderText('Email'), { target: { value: user.email } });
  fireEvent.change(screen.getByPlaceholderText('Пароль'), { target: { value: 'secret-pass' } });
  fireEvent.click(screen.getByRole('button', { name: 'Войти' }));
  await screen.findByRole('navigation');
  fireEvent.click(screen.getByRole('button', { name: 'Профиль' }));
  fireEvent.click(screen.getByRole('button', { name: 'Завершить сеанс' }));
  await screen.findByRole('heading', { name: 'Вход в систему' });
  expect(login).toHaveBeenCalledWith(user.email, 'secret-pass');
  expect(logout).toHaveBeenCalledOnce();
  expect(screen.queryByRole('navigation')).toBeNull();
});

it('opens the workspace for a guest supplied by optional authentication', async () => {
  vi.mocked(getMe).mockResolvedValue({ ...user, email: 'guest@animeshka.local', name: 'Guest' });
  render(<AuthProvider><App /></AuthProvider>);
  await screen.findByRole('navigation');
  expect(screen.queryByRole('heading', { name: 'Вход в систему' })).toBeNull();
});
