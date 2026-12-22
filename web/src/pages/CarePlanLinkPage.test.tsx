import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { vi } from 'vitest';
import type { PatientCarePlan } from '../api/types';
import { DEMO, mockApi, renderApp } from '../test/render';

const PLAN: PatientCarePlan = {
  clinic: { name: 'Demo Eye Clinic', phone: '+92 51 0000 100', emergencyPhone: '+92 51 0000 199' },
  visit: { date: '2030-01-07T04:00:00.000Z', type: 'Follow-up visit' },
  doctorName: 'Dr Ayesha',
  version: 1,
  sentAt: '2030-01-07T04:30:00.000Z',
  edited: false,
  items: [
    { position: 1, name: 'Lubricating eye drops, preservative-free', directions: '1 drop in each eye 4 times a day.\nFor two weeks.' },
    { position: 2, name: 'Warm compress eye mask', directions: 'Ten minutes every evening.' },
  ],
};
const fail = (status: number, error: string, message = 'x') => ({ status, body: { error, reasons: [{ code: error, message }] } });

async function enterDob(dob = '1985-06-02') {
  await userEvent.type(await screen.findByLabelText('Date of birth'), dob);
  await userEvent.click(screen.getByRole('button', { name: 'Show my care plan' }));
}

describe('CPW1. the private link', () => {
  it('sends the token from after the # with the date of birth, then shows the plan in order', async () => {
    const api = mockApi({ 'POST /care-plan/open': { body: PLAN } });
    renderApp('/plan#tok.sig');
    await enterDob();

    const plan = await screen.findByRole('article', { name: 'Care plan' });
    expect(api.calls.find((c) => c.path === '/care-plan/open')?.body).toEqual({ token: 'tok.sig', dateOfBirth: '1985-06-02' });
    expect(within(plan).getByText('Follow-up visit on Monday 7 January 2030 · Dr Ayesha')).toBeInTheDocument();
    // Directions exactly as the doctor saved them, line breaks included, in the doctor's order.
    expect(screen.getAllByTestId('care-directions').map((d) => d.textContent)).toEqual([PLAN.items[0].directions, PLAN.items[1].directions]);
    expect(within(plan).getByRole('link', { name: '+92 51 0000 100' })).toHaveAttribute('href', 'tel:+92510000100');
    expect(within(plan).getByRole('link', { name: '+92 51 0000 199' })).toHaveAttribute('href', 'tel:+92510000199');
    expect(screen.queryByText(/Updated by your doctor/)).toBeNull();
  });

  it('the print button prints', async () => {
    mockApi({ 'POST /care-plan/open': { body: PLAN } });
    const print = vi.spyOn(window, 'print').mockImplementation(() => {});
    renderApp('/plan#tok.sig');
    await enterDob();
    await userEvent.click(await screen.findByRole('button', { name: 'Print' }));
    expect(print).toHaveBeenCalled();
  });

  it('a corrected plan says it was updated', async () => {
    mockApi({ 'POST /care-plan/open': { body: { ...PLAN, version: 2, edited: true, sentAt: '2030-01-08T05:00:00.000Z' } } });
    renderApp('/plan#tok.sig');
    await enterDob();
    expect(await screen.findByText('Updated by your doctor 8 Jan 2030. Use this version.')).toBeInTheDocument();
  });

  it('a wrong date of birth keeps the form, with a message', async () => {
    mockApi({ 'POST /care-plan/open': fail(401, 'DOB_MISMATCH') });
    renderApp('/plan#tok.sig');
    await enterDob('1985-06-03');
    expect(await screen.findByRole('alert')).toHaveTextContent("That date of birth doesn't match our records.");
    expect(screen.getByLabelText('Date of birth')).toBeInTheDocument();
  });

  it('an expired, replaced or broken link gets one answer, with the clinic phone', async () => {
    mockApi({ 'POST /care-plan/open': fail(404, 'LINK_INVALID') });
    renderApp('/plan#old.sig');
    await enterDob();
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent("This link doesn't work");
    expect(alert).toHaveTextContent('links work for 30 days');
    expect(within(alert).getByRole('link', { name: '+92 51 0000 100' })).toBeInTheDocument();
    expect(screen.queryByLabelText('Date of birth')).toBeNull();
  });

  it('a locked link says to call the clinic', async () => {
    mockApi({ 'POST /care-plan/open': fail(423, 'LINK_LOCKED') });
    renderApp('/plan#tok.sig');
    await enterDob();
    expect(await screen.findByRole('alert')).toHaveTextContent('This link is locked');
  });

  it('no token at all: no form, nothing sent', async () => {
    const api = mockApi({});
    renderApp('/plan');
    expect(await screen.findByRole('alert')).toHaveTextContent("This link doesn't work");
    expect(api.calls.some((c) => c.path === '/care-plan/open')).toBe(false);
  });
});

const RESULT = {
  status: 'READY',
  outcome: 'NO_CHANGE',
  doctorNote: 'All healthy.',
  doctorName: 'Dr Ayesha',
  appointment: { date: '2030-01-07T04:00:00.000Z', type: 'Follow-up visit' },
  recordedAt: '2030-01-07T04:20:00.000Z',
  edited: false,
  editedAt: null,
  glassesReadyAt: null,
};

describe('CPW2. under Results', () => {
  it('asks for the care plan only after the date of birth is confirmed, then shows it', async () => {
    let verified = false;
    const api = mockApi({
      'GET /me': { body: DEMO },
      'GET /me/outcome': () => (verified ? { body: RESULT } : fail(403, 'DOB_REQUIRED')),
      'POST /me/verify-dob': () => ((verified = true), { body: { verified: true } }),
      'GET /me/care-plan': { body: { status: 'READY', plan: PLAN } },
    });
    renderApp('/results');

    await screen.findByRole('form', { name: 'Confirm your date of birth' });
    expect(api.calls.some((c) => c.path === '/me/care-plan')).toBe(false);
    await userEvent.type(screen.getByLabelText('Date of birth'), '1990-01-15');
    await userEvent.click(screen.getByRole('button', { name: 'Confirm' }));

    expect(await screen.findByRole('article', { name: 'Care plan' })).toBeInTheDocument();
    expect(screen.getByText('All healthy.')).toBeInTheDocument();
    expect(screen.getAllByTestId('care-directions')[1]).toHaveTextContent('Ten minutes every evening.');
  });

  it('no plan: the result alone', async () => {
    mockApi({ 'GET /me': { body: DEMO }, 'GET /me/outcome': { body: RESULT }, 'GET /me/care-plan': { body: { status: 'NONE' } } });
    renderApp('/results');
    expect(await screen.findByText('All healthy.')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText('Loading your care plan…')).toBeNull());
    expect(screen.queryByRole('article', { name: 'Care plan' })).toBeNull();
  });
});
