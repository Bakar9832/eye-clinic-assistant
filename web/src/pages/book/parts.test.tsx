import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { mockApi, renderApp } from '../../test/render';
import { TimeGrid, type Slot } from './parts';

/** 12 morning times, 9:00 to 11:45 Karachi (04:00 UTC onwards), every 15 minutes. */
const MORNING: Slot[] = Array.from({ length: 12 }, (_, i) => {
  const start = new Date(Date.UTC(2030, 0, 7, 4, i * 15)).toISOString();
  return { start, end: start, doctor: { id: 'doc-sana', displayName: 'Dr Sana' } };
});

function grid(props: { showDoctor: boolean; selected?: Slot }) {
  mockApi({});
  renderApp('/', <TimeGrid morning={MORNING} afternoon={[]} isSelected={(s) => s === props.selected} onSelect={() => {}} showDoctor={props.showDoctor} />);
}

const timeButtons = async () => (await screen.findAllByRole('button', { name: /\d:\d\d (AM|PM)/ })) as HTMLButtonElement[];

describe('the time chips on the Book page', () => {
  it('B1. on a phone each part of the day starts with 8 times; "Show more" reveals the rest', async () => {
    grid({ showDoctor: false });
    const buttons = await timeButtons();
    expect(buttons).toHaveLength(12);
    // Hidden by CSS below the phone breakpoint (jsdom doesn't apply it, so check the class).
    expect(buttons.slice(0, 8).every((b) => !b.className.includes('max-sm:hidden'))).toBe(true);
    expect(buttons.slice(8).every((b) => b.className.includes('max-sm:hidden'))).toBe(true);

    await userEvent.click(screen.getByRole('button', { name: 'Show 4 more morning times' }));
    expect((await timeButtons()).some((b) => b.className.includes('max-sm:hidden'))).toBe(false);
    expect(screen.queryByRole('button', { name: /Show \d+ more/ })).not.toBeInTheDocument();
  });

  it('B2. a chosen time is never hidden, even past the first 8', async () => {
    grid({ showDoctor: false, selected: MORNING[10] });
    const chosen = (await timeButtons())[10];
    expect(chosen).toHaveAttribute('aria-pressed', 'true');
    expect(chosen.className).not.toContain('max-sm:hidden');
  });

  it("B3. the doctor's name shows only for \"Any doctor\"", async () => {
    grid({ showDoctor: false });
    await timeButtons();
    expect(screen.queryByText('Dr Sana')).not.toBeInTheDocument();
  });

  it('B4. with "Any doctor", each time says whose it is', async () => {
    grid({ showDoctor: true });
    await timeButtons();
    expect(screen.getAllByText('Dr Sana')).toHaveLength(12);
  });
});
