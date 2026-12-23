import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { vi } from 'vitest';
import { mockApi, renderApp } from '../test/render';
import type { ScheduleItem, StaffMe } from './staff-api';

const DOCTOR: StaffMe = {
  id: 's-ayesha', email: 'dr.ayesha@clinic.example', displayName: 'Dr Ayesha', role: 'DOCTOR',
  permissions: ['account.self', 'patient.view_profile', 'schedule.view_own', 'outcome.record', 'careplan.write', 'careplan.view_status', 'careplan.share_link'],
};
const RECEPTION: StaffMe = {
  id: 's-desk', email: 'reception@clinic.example', displayName: 'Reception', role: 'STAFF',
  permissions: ['account.self', 'patient.search', 'patient.view_profile', 'schedule.view_all', 'careplan.view_status', 'careplan.share_link'],
};
const ADMIN: StaffMe = { ...RECEPTION, id: 's-admin', displayName: 'Clinic Admin', role: 'ADMIN', permissions: ['account.self', 'patient.search', 'patient.view_profile', 'schedule.view_all', 'careplan.view_status', 'settings.manage'] };

const visit = (over: Partial<ScheduleItem> = {}): ScheduleItem => ({
  id: 'a1',
  reference: 'EC-ABC234',
  start: '2020-01-06T05:00:00.000Z',
  end: '2020-01-06T05:15:00.000Z',
  status: 'COMPLETED',
  type: { code: 'FOLLOW_UP', name: 'Follow-up visit' },
  patient: { id: 'p1', fullName: 'Test Patient Two' },
  doctor: 'Dr Ayesha',
  doctorId: 'doc-ayesha',
  hasExam: true,
  mergedIntoId: null,
  examinedByMe: true,
  hasOutcome: true,
  carePlan: 'NONE',
  ...over,
});

const CATALOGUE = {
  items: [
    { code: 'EYELID_WIPES', name: 'Eyelid cleansing wipes', kind: 'LID_CARE', defaultDirections: 'Wipe the lids morning and evening.', active: true },
    { code: 'LUBRICATING_DROPS_PF', name: 'Lubricating eye drops, preservative-free', kind: 'DROPS', defaultDirections: '1 drop in each eye up to 4 times a day.', active: true },
    { code: 'LUBRICATING_GEL_NIGHT', name: 'Lubricating eye gel, for night', kind: 'DROPS', defaultDirections: 'A small amount at bedtime.', active: true },
    { code: 'WARM_COMPRESS_MASK', name: 'Warm compress eye mask', kind: 'COMPRESS', defaultDirections: 'Ten minutes, twice a day.', active: true },
    { code: 'LENS_CASE', name: 'Contact lens case', kind: 'LENS_CARE', defaultDirections: 'Replace monthly.', active: true },
  ],
  quickStarts: [
    { key: 'DRY_EYE', name: 'Dry eye care', itemCodes: ['LUBRICATING_DROPS_PF', 'LUBRICATING_GEL_NIGHT', 'WARM_COMPRESS_MASK', 'EYELID_WIPES'] },
    { key: 'NEW_CONTACT_LENSES', name: 'New contact lenses', itemCodes: ['LENS_CASE'] },
  ],
};
const SENT = {
  status: 'SENT', version: 1, firstSentAt: '2020-01-06T05:30:00.000Z', sentAt: '2020-01-06T05:30:00.000Z', firstOpenedAt: '2020-01-06T09:00:00.000Z', locked: false,
  items: [{ position: 1, itemCode: 'LUBRICATING_DROPS_PF', name: 'Lubricating eye drops, preservative-free', directions: '1 drop, 4 times a day.' }],
};

function staffApi(me: StaffMe, routes: Parameters<typeof mockApi>[0] = {}) {
  return mockApi({ 'GET /staff/me': { body: me }, 'GET /staff/schedule': { body: { appointments: [] } }, 'GET /staff/care-items': { body: CATALOGUE }, ...routes });
}
const onSchedule = (...items: ScheduleItem[]) => ({ 'GET /staff/schedule': { body: { appointments: items } } });
const editor = () => screen.getByRole('region', { name: 'Care plan' });

describe('CPE1. who gets "Add care plan"', () => {
  it.each([
    ['the exam doctor, outcome recorded', DOCTOR, visit(), true],
    ['the exam doctor, no outcome yet', DOCTOR, visit({ hasOutcome: false, status: 'CHECKED_IN' }), false],
    ["another doctor's exam", DOCTOR, visit({ examinedByMe: false }), false],
    ['the front desk', RECEPTION, visit({ examinedByMe: false }), false],
  ])('%s', async (_name, me, item, shown) => {
    staffApi(me, onSchedule(item));
    renderApp('/admin');
    await screen.findByText('Test Patient Two');
    expect(!!screen.queryByRole('button', { name: 'Add care plan' })).toBe(shown);
  });

  it('the front desk sees only the status of a sent plan on the schedule', async () => {
    staffApi(RECEPTION, onSchedule(visit({ examinedByMe: false, carePlan: 'OPENED' })));
    renderApp('/admin');
    expect(await screen.findByText('Care plan opened')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /care plan/i })).toBeNull();
  });
});

it('SCH1. a day without visits shows only its message, not an empty card', async () => {
  staffApi(RECEPTION);
  renderApp('/admin');
  expect(await screen.findByText('No appointments on this day.')).toBeInTheDocument();
  expect(within(screen.getByRole('main')).queryByRole('list')).toBeNull();
});

describe('CPE2. writing and sending a plan', () => {
  it('a quick start fills items the doctor then edits, reorders and removes; the preview and the request follow', async () => {
    const api = staffApi(DOCTOR, {
      ...onSchedule(visit()),
      'GET /staff/appointments/a1/care-plan': { body: { hasOutcome: true, plan: null, editableUntil: null, editable: true } },
      'PUT /staff/appointments/a1/care-plan': { body: {} },
      'POST /staff/appointments/a1/care-plan/send': { body: {} },
    });
    renderApp('/admin');
    await userEvent.click(await screen.findByRole('button', { name: 'Add care plan' }));
    expect(await within(editor()).findByText('No items yet. Pick from the list or use a quick start.')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Dry eye care' }));
    const names = () => within(screen.getByRole('list', { name: 'Plan items' })).getAllByRole('listitem').map((li) => li.querySelector('span')?.textContent);
    expect(names()).toEqual([
      '1. Lubricating eye drops, preservative-free',
      '2. Lubricating eye gel, for night',
      '3. Warm compress eye mask',
      '4. Eyelid cleansing wipes',
    ]);

    fireEvent.change(screen.getByLabelText('Directions for Lubricating eye drops, preservative-free'), { target: { value: '1 drop in each eye 4 times a day for two weeks.' } });
    await userEvent.click(screen.getByRole('button', { name: 'Remove Lubricating eye gel, for night' }));
    await userEvent.click(screen.getByRole('button', { name: 'Move Eyelid cleansing wipes up' }));
    expect(names()).toEqual(['1. Lubricating eye drops, preservative-free', '2. Eyelid cleansing wipes', '3. Warm compress eye mask']);

    await userEvent.click(screen.getByRole('button', { name: 'Preview and send' }));
    expect(screen.getByText('This is exactly what the patient will see.')).toBeInTheDocument();
    expect(screen.getAllByTestId('care-directions').map((d) => d.textContent)).toEqual([
      '1 drop in each eye 4 times a day for two weeks.',
      'Wipe the lids morning and evening.',
      'Ten minutes, twice a day.',
    ]);
    // The doctor's preview has no print button: it's the patient's page, not theirs.
    expect(within(screen.getByRole('article', { name: 'Care plan' })).queryByRole('button', { name: 'Print' })).toBeNull();

    await userEvent.click(screen.getByRole('button', { name: 'Send to patient' }));
    await waitFor(() => expect(api.calls.some((c) => c.method === 'POST' && c.path.endsWith('/send'))).toBe(true));
    expect(api.calls.find((c) => c.method === 'PUT')?.body).toEqual({
      items: [
        { itemCode: 'LUBRICATING_DROPS_PF', directions: '1 drop in each eye 4 times a day for two weeks.' },
        { itemCode: 'EYELID_WIPES', directions: 'Wipe the lids morning and evening.' },
        { itemCode: 'WARM_COMPRESS_MASK', directions: 'Ten minutes, twice a day.' },
      ],
    });
    const order = api.calls.filter((c) => c.path.startsWith('/staff/appointments/a1/care-plan') && c.method !== 'GET').map((c) => c.method);
    expect(order).toEqual(['PUT', 'POST']);
  });

  it('a quick start only adds what is missing: edited directions and the order stay', async () => {
    staffApi(DOCTOR, { ...onSchedule(visit()), 'GET /staff/appointments/a1/care-plan': { body: { hasOutcome: true, plan: null, editableUntil: null, editable: true } } });
    renderApp('/admin');
    await userEvent.click(await screen.findByRole('button', { name: 'Add care plan' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Add Warm compress eye mask' }));
    fireEvent.change(screen.getByLabelText('Directions for Warm compress eye mask'), { target: { value: 'My own words.' } });

    await userEvent.click(screen.getByRole('button', { name: 'Dry eye care' }));
    await userEvent.click(screen.getByRole('button', { name: 'New contact lenses' }));

    expect(screen.getByLabelText('Directions for Warm compress eye mask')).toHaveValue('My own words.');
    const names = within(screen.getByRole('list', { name: 'Plan items' })).getAllByRole('listitem').map((li) => li.querySelector('span')?.textContent);
    expect(names).toEqual([
      '1. Warm compress eye mask',
      '2. Lubricating eye drops, preservative-free',
      '3. Lubricating eye gel, for night',
      '4. Eyelid cleansing wipes',
      '5. Contact lens case',
    ]);
  });

  it('a quick start stops at 8 items and names what did not fit', async () => {
    const extra = Array.from({ length: 6 }, (_, i) => ({ position: i + 1, itemCode: `X${i}`, name: `Item ${i}`, directions: 'As agreed.' }));
    staffApi(DOCTOR, {
      ...onSchedule(visit({ carePlan: 'DRAFT' })),
      'GET /staff/appointments/a1/care-plan': { body: { hasOutcome: true, plan: { ...SENT, status: 'DRAFT', firstSentAt: null, sentAt: null, firstOpenedAt: null, items: extra }, editableUntil: null, editable: true } },
    });
    renderApp('/admin');
    await userEvent.click(await screen.findByRole('button', { name: 'Continue care plan' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Dry eye care' }));

    expect(within(screen.getByRole('list', { name: 'Plan items' })).getAllByRole('listitem')).toHaveLength(8);
    expect(screen.getByRole('status')).toHaveTextContent('Not added, the plan is full: Warm compress eye mask, Eyelid cleansing wipes.');
  });

  it('search finds items on the list; an added item can\'t be added twice; "Save draft" only saves', async () => {
    const api = staffApi(DOCTOR, {
      ...onSchedule(visit()),
      'GET /staff/appointments/a1/care-plan': { body: { hasOutcome: true, plan: null, editableUntil: null, editable: true } },
      'PUT /staff/appointments/a1/care-plan': { body: {} },
    });
    renderApp('/admin');
    await userEvent.click(await screen.findByRole('button', { name: 'Add care plan' }));
    await userEvent.type(await screen.findByLabelText('Find an item'), 'lens');
    const list = screen.getByRole('list', { name: 'Clinic items' });
    expect(within(list).getAllByRole('listitem').map((li) => li.querySelector('span')?.textContent)).toEqual(['Contact lens case']);

    await userEvent.click(screen.getByRole('button', { name: 'Add Contact lens case' }));
    expect(screen.getByRole('button', { name: 'Add Contact lens case' })).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Directions for Contact lens case'), { target: { value: '   ' } });
    expect(screen.getByRole('button', { name: 'Save draft' })).toBeDisabled();
    expect(screen.getByText('Every item needs directions.')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Directions for Contact lens case'), { target: { value: 'Rinse and air-dry daily.' } });

    await userEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    expect(await screen.findByText('Draft saved. The patient sees nothing until you send it.')).toBeInTheDocument();
    expect(api.calls.find((c) => c.method === 'PUT')?.body).toEqual({ items: [{ itemCode: 'LENS_CASE', directions: 'Rinse and air-dry daily.' }] });
    expect(api.calls.some((c) => c.path.endsWith('/send'))).toBe(false);
  });
});

describe('CPE3. a sent plan', () => {
  it('shows its status; "Send again" resends; a correction posts the changed items', async () => {
    const api = staffApi(DOCTOR, {
      ...onSchedule(visit({ carePlan: 'OPENED' })),
      'GET /staff/appointments/a1/care-plan': { body: { hasOutcome: true, plan: SENT, editableUntil: '2020-01-09T05:30:00.000Z', editable: true } },
      'POST /staff/appointments/a1/care-plan/send': { body: {} },
      'POST /staff/appointments/a1/care-plan/correct': { body: {} },
    });
    renderApp('/admin');
    await userEvent.click(await screen.findByRole('button', { name: 'Care plan' }));
    expect(await within(editor()).findByText(/Version 1, sent 6 Jan 10:30 AM, first opened 6 Jan 2:00 PM/)).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Send again' }));
    expect(await screen.findByText('Sent again. The patient gets a new email.')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Correct plan' }));
    fireEvent.change(await screen.findByLabelText('Directions for Lubricating eye drops, preservative-free'), { target: { value: '1 drop, 3 times a day.' } });
    await userEvent.click(screen.getByRole('button', { name: 'Preview and send' }));
    expect(screen.getByText(/Updated by your doctor/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Send correction to patient' }));
    await waitFor(() => expect(api.calls.find((c) => c.path.endsWith('/correct'))?.body).toEqual({ items: [{ itemCode: 'LUBRICATING_DROPS_PF', directions: '1 drop, 3 times a day.' }] }));
    expect(api.calls.some((c) => c.method === 'PUT')).toBe(false);
  });

  it('after the window it can only be resent, and a locked link says so', async () => {
    staffApi(DOCTOR, {
      ...onSchedule(visit({ carePlan: 'SENT' })),
      'GET /staff/appointments/a1/care-plan': { body: { hasOutcome: true, plan: { ...SENT, firstOpenedAt: null, locked: true }, editableUntil: '2020-01-09T05:30:00.000Z', editable: false } },
    });
    renderApp('/admin');
    await userEvent.click(await screen.findByRole('button', { name: 'Care plan' }));
    expect(await screen.findByText(/Can no longer be corrected/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Correct plan' })).toBeNull();
    expect(screen.getByText('Link locked')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Copy link' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Send again' })).toBeEnabled();
  });
});

const PROFILE = {
  id: 'p1', fullName: 'Test Patient Two', email: 'test.two@example.com', phone: null, hasDateOfBirth: true, canLogIn: true,
  appointments: [
    { id: 'a1', reference: 'EC-ABC234', start: '2020-01-06T05:00:00.000Z', status: 'COMPLETED', type: { code: 'FOLLOW_UP', name: 'Follow-up visit' }, doctor: 'Dr Ayesha', mergedIntoId: null, carePlan: 'OPENED', carePlanLocked: false },
    { id: 'a2', reference: 'EC-DEF567', start: '2019-06-03T05:00:00.000Z', status: 'COMPLETED', type: { code: 'FOLLOW_UP', name: 'Follow-up visit' }, doctor: 'Dr Bilal', mergedIntoId: null, carePlan: 'SENT', carePlanLocked: false },
    { id: 'a3', reference: 'EC-GHJ789', start: '2019-01-07T05:00:00.000Z', status: 'COMPLETED', type: { code: 'FOLLOW_UP', name: 'Follow-up visit' }, doctor: 'Dr Ayesha', mergedIntoId: null, carePlan: 'NONE', carePlanLocked: false },
  ],
};
const row = (ref: string) => screen.getByText(ref).closest('tr')!;

describe('CPE4. the front desk on the patient page', () => {
  it('sees Sent and Opened, and copies the link', async () => {
    const writeText = vi.fn(() => Promise.resolve());
    const api = staffApi(RECEPTION, {
      'GET /staff/patients/p1': { body: PROFILE },
      'POST /staff/appointments/a1/care-plan/link': { body: { url: 'http://localhost:5173/plan#tok.sig', expiresAt: '2020-02-05T05:30:00.000Z' } },
    });
    renderApp('/admin/patients/p1');
    await screen.findByText('EC-ABC234');
    expect(within(row('EC-ABC234')).getByText('Care plan opened')).toBeInTheDocument();
    expect(within(row('EC-DEF567')).getByText('Care plan sent')).toBeInTheDocument();
    expect(within(row('EC-GHJ789')).queryByRole('button', { name: 'Copy link' })).toBeNull();

    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    fireEvent.click(within(row('EC-ABC234')).getByRole('button', { name: 'Copy link' }));
    expect(await screen.findByText(/Link copied\. It works until 5 Feb 2020/)).toBeInTheDocument();
    expect(writeText).toHaveBeenCalledWith('http://localhost:5173/plan#tok.sig');
    expect(api.calls.filter((c) => c.path.endsWith('/link')).map((c) => c.path)).toEqual(['/staff/appointments/a1/care-plan/link']);
  });

  it('without a clipboard, the link is shown to copy by hand', async () => {
    staffApi(RECEPTION, {
      'GET /staff/patients/p1': { body: PROFILE },
      'POST /staff/appointments/a1/care-plan/link': { body: { url: 'http://localhost:5173/plan#tok.sig', expiresAt: '2020-02-05T05:30:00.000Z' } },
    });
    renderApp('/admin/patients/p1');
    await screen.findByText('EC-ABC234');
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: () => Promise.reject(new Error('denied')) }, configurable: true });
    fireEvent.click(within(row('EC-ABC234')).getByRole('button', { name: 'Copy link' }));
    expect(await screen.findByLabelText('Care plan link')).toHaveValue('http://localhost:5173/plan#tok.sig');
  });

  it('an admin sees the status but has no "Copy link"; a doctor only on their own exams', async () => {
    staffApi(ADMIN, { 'GET /staff/patients/p1': { body: PROFILE } });
    const { unmount } = renderApp('/admin/patients/p1');
    await screen.findByText('EC-ABC234');
    expect(within(row('EC-ABC234')).getByText('Care plan opened')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Copy link' })).toBeNull();
    unmount();

    staffApi(DOCTOR, { 'GET /staff/patients/p1': { body: PROFILE } });
    renderApp('/admin/patients/p1');
    await screen.findByText('EC-ABC234');
    expect(within(row('EC-ABC234')).getByRole('button', { name: 'Copy link' })).toBeInTheDocument();
    expect(within(row('EC-DEF567')).queryByRole('button', { name: 'Copy link' })).toBeNull();
  });
});

describe('CPE5. the clinic phones in Settings', () => {
  it('sends only the changed number', async () => {
    const settings = {
      name: 'Demo Eye Clinic', clinicPhone: '+92 51 0000 100', emergencyPhone: '+92 51 0000 199', timezone: 'Asia/Karachi', slotGridMin: 15,
      offerRecheckAfterNewPrescription: false, outcomeEditWindowHours: 72, maxAppointmentsPerDay: 1, bookingActionLimit: 3, bookingActionWindowMin: 10,
      dailyChatMessageCap: 150, stallMessageThreshold: 12,
    };
    const api = staffApi({ ...ADMIN, permissions: [...ADMIN.permissions, 'staff.manage', 'schedule.manage'] }, {
      'GET /staff/settings': { body: settings },
      'PATCH /staff/settings': { body: { settings, bookingsOutsideHours: [] } },
      'GET /appointment-types': { body: [] },
      'GET /staff/resources': { body: [] },
      'GET /staff/users': { body: [] },
    });
    renderApp('/admin/settings');
    const emergency = await screen.findByLabelText('Emergency phone');
    expect(emergency).toHaveValue('+92 51 0000 199');
    fireEvent.change(emergency, { target: { value: '+92 51 0000 911' } });
    await userEvent.click(screen.getByRole('button', { name: 'Save clinic settings' }));
    await waitFor(() => expect(api.calls.find((c) => c.method === 'PATCH')?.body).toEqual({ emergencyPhone: '+92 51 0000 911' }));
  });
});
