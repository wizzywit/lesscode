import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it } from 'vitest';
import { json } from '#/testing/fakeTransport';
import { resetConsole } from '#/testing/resetConsole';
import { renderConsoleAt } from '#/testing/renderConsole';
import { ADA_AT, ADA_ID, S, subjectRoutes } from '#/testing/subjectsFixtures';

afterEach(() => {
  resetConsole();
  sessionStorage.clear();
});

const AT = `${ADA_AT}?tab=sign-ins`;
const PATH = `${S}/${ADA_ID}/sign-ins`;
// "2026-12-01 14:03:05 Africa/Lagos (UTC+01:00)": the reader's own zone, whichever it is.
const ZONED = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} \S+ \(UTC[+-]\d{2}:\d{2}\)$/u;

const PASSKEY = {
  id: 'e3',
  occurred_at: '2026-11-30T09:15:00.000Z',
  method: 'passkey',
  succeeded: true,
};
const OTP = { id: 'e2', occurred_at: '2026-11-30T08:00:00.000Z', method: 'otp', succeeded: false };
const PASSWORD = {
  id: 'e1',
  occurred_at: '2026-11-29T21:30:00.000Z',
  method: 'password',
  succeeded: true,
};

it('is a tab of the subject’s record', async () => {
  renderConsoleAt(ADA_AT, subjectRoutes(undefined, { [`GET ${PATH}`]: json({ items: [] }) }));
  expect(await screen.findByRole('tab', { name: 'Sign-ins' })).toBeVisible();
});

it('lists each sign-in step with its time in the reader’s zone, its method and its result', async () => {
  renderConsoleAt(
    AT,
    subjectRoutes(undefined, { [`GET ${PATH}`]: json({ items: [PASSKEY, OTP] }) }),
  );
  const table = await screen.findByRole('grid', { name: 'Sign-ins of ada' });
  const rows = within(table).getAllByRole('row').slice(1);
  expect(rows).toHaveLength(2);
  expect(rows[0]).toHaveTextContent('Passkey');
  expect(rows[0]).toHaveTextContent('Succeeded');
  expect(rows[1]).toHaveTextContent('Authenticator app');
  expect(rows[1]).toHaveTextContent('Refused');
  const times = within(table)
    .getAllByText(ZONED)
    .map((cell) => cell.textContent);
  expect(times).toHaveLength(2);
});

it('says when there is no sign-in on record', async () => {
  renderConsoleAt(AT, subjectRoutes(undefined, { [`GET ${PATH}`]: json({ items: [] }) }));
  expect(await screen.findByText('ada has no sign-in on record.')).toBeVisible();
});

it('pages the sign-ins: the next page is asked for from the cursor, and its rows are added', async () => {
  const user = userEvent.setup();
  const { sent } = renderConsoleAt(
    AT,
    subjectRoutes(undefined, {
      [`GET ${PATH}`]: (request) =>
        json(
          request.search.get('cursor') === 'c-next'
            ? { items: [PASSWORD] }
            : { items: [PASSKEY, OTP], next: 'c-next' },
        )(request),
    }),
  );
  const table = await screen.findByRole('grid', { name: 'Sign-ins of ada' });
  expect(within(table).queryByText('Password')).toBeNull();
  await user.click(await screen.findByRole('button', { name: /Load more/u }));
  expect(await within(table).findByText('Password')).toBeVisible();
  expect(sent.filter((s) => s.path === PATH).map((s) => s.search.get('cursor'))).toEqual([
    null,
    'c-next',
  ]);
});
