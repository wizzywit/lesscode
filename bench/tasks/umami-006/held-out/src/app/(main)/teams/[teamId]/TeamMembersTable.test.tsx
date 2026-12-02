import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { ROLES } from '@/lib/constants';
import { render, screen } from '@/test/render';
import { TeamMembersTable } from './TeamMembersTable';

const NOW = new Date('2026-06-15T12:00:00.000Z');
const DAY = 24 * 60 * 60 * 1000;

function member(id: string, username: string, role: string, createdAt: string) {
  return { id: `tu-${id}`, teamId: 'team-1', userId: id, role, createdAt, user: { id, username } };
}

describe('team members table', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  test('shows how long ago each member joined', () => {
    render(
      <TeamMembersTable
        teamId="team-1"
        allowEdit={false}
        data={[
          member('u1', 'ada', ROLES.teamOwner, new Date(+NOW - 3 * DAY).toISOString()),
          member('u2', 'grace', ROLES.teamMember, new Date(+NOW - 5 * 60 * 1000).toISOString()),
        ]}
      />,
    );

    expect(screen.getByText('Created')).toBeInTheDocument();
    expect(screen.getByText(/^3 days ago$/)).toBeInTheDocument();
    expect(screen.getByText(/^5 minutes ago$/)).toBeInTheDocument();
  });

  test('shows the exact join date on hover', async () => {
    const { user } = render(
      <TeamMembersTable
        teamId="team-1"
        allowEdit={false}
        data={[member('u1', 'ada', ROLES.teamOwner, new Date(+NOW - 3 * DAY).toISOString())]}
      />,
    );

    const cell = screen.getByText(/^3 days ago$/);
    const title = cell.closest('[title]')?.getAttribute('title') ?? '';

    // Either a native title or a tooltip that appears on hover may carry the full date.
    if (!/2026/.test(title)) {
      await user.hover(cell);

      expect(await screen.findByText(/2026/)).toBeInTheDocument();
    }
  });

  test('keeps the username and role columns', () => {
    render(
      <TeamMembersTable
        teamId="team-1"
        allowEdit={false}
        data={[member('u1', 'ada', ROLES.teamOwner, new Date(+NOW - DAY).toISOString())]}
      />,
    );

    expect(screen.getByText('ada')).toBeInTheDocument();
    expect(screen.getByText('Team owner')).toBeInTheDocument();
  });
});
