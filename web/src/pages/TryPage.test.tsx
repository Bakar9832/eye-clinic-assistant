import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fireEvent, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import ts from 'typescript';
import { mockApi, renderApp } from '../test/render';
import { TRY_CATALOGUE } from './try/samples';

const phone = () => screen.getByRole('region', { name: 'Phone screen' });
const desk = () => screen.getByRole('region', { name: 'The front desk' });

async function send() {
  await userEvent.click(screen.getByRole('button', { name: 'Dry eye care' }));
  fireEvent.change(screen.getByLabelText('Directions for Warm compress eye mask'), { target: { value: 'Every evening,\nwhile the kettle boils.' } });
  await userEvent.click(screen.getByRole('button', { name: 'Preview and send' }));
  await userEvent.click(screen.getByRole('button', { name: 'Send to patient' }));
}

describe('/try: one visit, played in the browser', () => {
  it('TRY1. doctor, phone and front desk, from writing to opened, with no API call', async () => {
    const api = mockApi({});
    renderApp('/try');
    expect(within(phone()).getByText('No new messages')).toBeInTheDocument();
    expect(within(desk()).getByText('No care plan')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save draft' })).toBeNull(); // nothing is saved here

    await send();
    expect(within(desk()).getByText('Care plan sent')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: "The patient's phone" })).toHaveFocus();
    const email = within(phone()).getByRole('article', { name: 'Email' });
    expect(email).toHaveTextContent('Your care plan from Eye Clinic is ready');
    expect(email).not.toHaveTextContent(/compress|drops/i); // the email never says what's in it

    await userEvent.click(within(email).getByRole('button', { name: 'Open your care plan' }));
    expect(screen.getByText('14 March 1988')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Date of birth'), { target: { value: '1990-01-01' } });
    await userEvent.click(screen.getByRole('button', { name: 'Show my care plan' }));
    expect(screen.getByRole('alert')).toHaveTextContent("doesn't match");
    expect(within(desk()).getByText('Care plan sent')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Date of birth'), { target: { value: '1988-03-14' } });
    await userEvent.click(screen.getByRole('button', { name: 'Show my care plan' }));
    const plan = within(phone()).getByRole('article', { name: 'Care plan' });
    // Word for word, line break included.
    expect(within(plan).getAllByTestId('care-directions')[2].textContent).toBe('Every evening,\nwhile the kettle boils.');
    expect(within(desk()).getByText('Care plan opened')).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'What just happened' })).toHaveTextContent('the AI saw none of it');
    expect(screen.getByRole('link', { name: 'Try the assistant' })).toHaveAttribute('href', '/assistant');
    expect(api.calls).toEqual([]);
  });

  it('TRY2. "Start again" clears everything', async () => {
    mockApi({});
    renderApp('/try');
    await send();
    await userEvent.click(screen.getByRole('button', { name: 'Open your care plan' }));
    fireEvent.change(screen.getByLabelText('Date of birth'), { target: { value: '1988-03-14' } });
    await userEvent.click(screen.getByRole('button', { name: 'Show my care plan' }));
    await userEvent.click(screen.getByRole('button', { name: 'Start again' }));

    expect(within(phone()).getByText('No new messages')).toBeInTheDocument();
    expect(within(desk()).getByText('No care plan')).toBeInTheDocument();
    expect(screen.getByText('No items yet. Pick from the list or use a quick start.')).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'What just happened' })).toBeNull();
  });

  it("TRY3. offers the clinic's real items and quick starts", () => {
    // Read at test time: the web app is also built on its own, without the api folder.
    const load = (file: string) => {
      const source = readFileSync(resolve(process.cwd(), '..', 'api', file), 'utf8');
      const exports: Record<string, unknown> = {};
      new Function('exports', ts.transpile(source, { module: ts.ModuleKind.CommonJS }))(exports);
      return exports;
    };
    const { CARE_ITEMS } = load('prisma/care-items.ts');
    const { QUICK_STARTS } = load('src/care-plans/quick-starts.ts');
    expect(TRY_CATALOGUE.items.map(({ active: _active, ...item }) => item)).toEqual(CARE_ITEMS);
    expect(TRY_CATALOGUE.quickStarts).toEqual(QUICK_STARTS);
  });
});
