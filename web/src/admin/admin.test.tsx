import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { mockApi, renderApp } from '../test/render';
import type { GuardrailEvent } from './GuardrailsPage';
import type { ScheduleItem, StaffMe } from './staff-api';

// The permission lists as GET /staff/me returns them (api/src/auth/permissions.ts).
const STAFF_PERMISSIONS = [
  'account.self', 'patient.search', 'patient.create', 'appointment.book_for_patient', 'appointment.change_any',
  'appointment.assign_doctor', 'appointment.merge', 'appointment.confirm', 'appointment.checkin', 'appointment.checkout',
  'appointment.no_show', 'task.manage', 'guardrails.view', 'glasses.manage', 'patient.view_profile', 'schedule.view_all',
];
const DOCTOR: StaffMe = {
  id: 's-ayesha', email: 'dr.ayesha@clinic.example', displayName: 'Dr Ayesha', role: 'DOCTOR',
  permissions: ['account.self', 'patient.view_profile', 'schedule.view_own', 'outcome.record'],
};
const RECEPTION: StaffMe = { id: 's-desk', email: 'reception@clinic.example', displayName: 'Reception', role: 'STAFF', permissions: STAFF_PERMISSIONS };
const ADMIN: StaffMe = {
  id: 's-admin', email: 'admin@clinic.example', displayName: 'Clinic Admin', role: 'ADMIN',
  permissions: [...STAFF_PERMISSIONS, 'staff.manage', 'schedule.manage', 'settings.manage', 'auditlog.view'],
};

const item = (over: Partial<ScheduleItem>): ScheduleItem => ({
  id: 'a1',
  reference: 'EC-ABC234',
  start: '2020-01-06T05:00:00.000Z', // in the past, so it has started
  end: '2020-01-06T05:15:00.000Z',
  status: 'BOOKED',
  type: { code: 'FOLLOW_UP', name: 'Follow-up visit' },
  patient: { id: 'p-demo-patient', fullName: 'Demo Patient' },
  doctor: 'Dr Ayesha',
  doctorId: 'doc-ayesha',
  hasExam: true,
  mergedIntoId: null,
  examinedByMe: true,
  hasOutcome: false,
  carePlan: 'NONE',
  ...over,
});

function staffApi(me: StaffMe, routes: Parameters<typeof mockApi>[0] = {}) {
  return mockApi({ 'GET /staff/me': { body: me }, 'GET /staff/schedule': { body: { appointments: [] } }, ...routes });
}

const navLinks = () => within(screen.getByRole('navigation')).getAllByRole('link').map((l) => l.textContent);

describe('A1. staff login', () => {
  it('sends a visitor to the staff login, and in after email and password', async () => {
    let loggedIn = false;
    const api = mockApi({
      'GET /staff/me': () => (loggedIn ? { body: RECEPTION } : { status: 401, body: { error: 'UNAUTHENTICATED' } }),
      'POST /staff/auth/login': () => ((loggedIn = true), { body: { loggedIn: true } }),
      'GET /staff/schedule': { body: { appointments: [] } },
    });
    renderApp('/admin');

    await userEvent.type(await screen.findByLabelText('Work email'), RECEPTION.email);
    await userEvent.type(screen.getByLabelText('Password'), 'staff-password');
    await userEvent.click(screen.getByRole('button', { name: 'Log in' }));

    expect(await screen.findByRole('heading', { name: 'Schedule' })).toBeInTheDocument();
    expect(api.calls.find((c) => c.path === '/staff/auth/login')?.body).toEqual({ email: RECEPTION.email, password: 'staff-password' });
  });
});

describe('A2. what each role sees', () => {
  it.each([
    [DOCTOR, ['Schedule']],
    [RECEPTION, ['Schedule', 'Patients', 'Handoffs', 'Guardrails', 'Glasses', 'New booking']],
    [ADMIN, ['Schedule', 'Patients', 'Handoffs', 'Guardrails', 'Glasses', 'New booking', 'Settings', 'Audit log']],
  ])('%s', async (me, links) => {
    staffApi(me);
    renderApp('/admin');
    await screen.findByRole('heading', { name: 'Schedule' });
    expect(navLinks()).toEqual(links);
  });

  it('a doctor opening the handoffs address directly is turned away', async () => {
    staffApi(DOCTOR);
    renderApp('/admin/handoffs');
    expect(await screen.findByText('This section is not available for your role.')).toBeInTheDocument();
  });

  it('reception opening the settings address directly is turned away', async () => {
    staffApi(RECEPTION);
    renderApp('/admin/settings');
    expect(await screen.findByText('This section is not available for your role.')).toBeInTheDocument();
  });
});

describe('A3. the schedule', () => {
  it('shows the day in clinic time with patient names, and changes day', async () => {
    const api = staffApi(RECEPTION, {
      'GET /staff/schedule': { body: { appointments: [item({ start: '2030-01-07T05:00:00.000Z', examinedByMe: false })] } },
    });
    renderApp('/admin');

    const row = await screen.findByRole('listitem', { name: /10:00 AM Demo Patient/ });
    expect(row).toHaveTextContent('Follow-up visit');
    expect(row).toHaveTextContent('Dr Ayesha');

    fireEvent.change(screen.getByLabelText('Day'), { target: { value: '2030-01-08' } });
    await screen.findByRole('listitem', { name: /Demo Patient/ });
    expect(api.calls.some((c) => c.path === '/staff/schedule?day=2030-01-08')).toBe(true);
  });
});

describe('A4. recording an outcome', () => {
  it("is offered only on the doctor's own exams, once the patient is checked in", async () => {
    staffApi(DOCTOR, {
      'GET /staff/schedule': {
        body: {
          appointments: [
            item({ id: 'mine', patient: { id: 'p-mine-started', fullName: 'Mine Started' }, status: 'CHECKED_IN' }),
            item({ id: 'bilal', patient: { id: 'p-bilal-patient', fullName: 'Bilal Patient' }, doctor: 'Dr Bilal', examinedByMe: false, status: 'CHECKED_IN' }),
            item({ id: 'future', patient: { id: 'p-mine-later', fullName: 'Mine Later' }, status: 'CONFIRMED' }),
          ],
        },
      },
    });
    renderApp('/admin');

    expect(within(await screen.findByRole('listitem', { name: /Mine Started/ })).getByRole('button', { name: 'Record outcome' })).toBeInTheDocument();
    expect(within(screen.getByRole('listitem', { name: /Bilal Patient/ })).queryByRole('button')).toBeNull();
    expect(within(screen.getByRole('listitem', { name: /Mine Later/ })).queryByRole('button')).toBeNull();
  });

  it('sends the code and the note exactly as typed', async () => {
    const note = 'Line one.\n  Line two: “no change” 👓';
    const api = staffApi(DOCTOR, {
      'GET /staff/schedule': { body: { appointments: [item({ status: 'CHECKED_IN' })] } },
      'POST /staff/appointments/a1/outcome': { status: 201, body: { code: 'NO_CHANGE', patientNote: note, recordedAt: '', correctedAt: null } },
    });
    renderApp('/admin');

    await userEvent.click(await screen.findByRole('button', { name: 'Record outcome' }));
    await userEvent.selectOptions(screen.getByLabelText('Outcome'), 'NO_CHANGE');
    fireEvent.change(screen.getByLabelText('Note for the patient'), { target: { value: note } });
    expect(screen.getByText(`${note.length}/500`)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Save outcome' }));

    await screen.findByRole('button', { name: 'Record outcome' }); // form closed after saving
    expect(api.calls.find((c) => c.path === '/staff/appointments/a1/outcome' && c.method === 'POST')?.body).toEqual({
      code: 'NO_CHANGE',
      patientNote: note,
    });
  });
});

describe('A5. correcting an outcome', () => {
  it('loads what was recorded and sends the correction', async () => {
    const api = staffApi(DOCTOR, {
      'GET /staff/schedule': { body: { appointments: [item({ status: 'COMPLETED', hasOutcome: true })] } },
      'GET /staff/appointments/a1/outcome': {
        body: { code: 'NO_CHANGE', patientNote: 'All fine.', recordedAt: '2030-01-07T05:20:00.000Z', correctedAt: null, editable: true, editableUntil: '2030-01-10T05:20:00.000Z' },
      },
      'PUT /staff/appointments/a1/outcome': { body: {} },
    });
    renderApp('/admin');

    await userEvent.click(await screen.findByRole('button', { name: 'Correct outcome' }));
    expect(await screen.findByDisplayValue('All fine.')).toBeInTheDocument();
    await userEvent.selectOptions(screen.getByLabelText('Outcome'), 'NEW_PRESCRIPTION');
    await userEvent.click(screen.getByRole('button', { name: 'Save correction' }));

    await screen.findByRole('button', { name: 'Correct outcome' });
    expect(api.calls.find((c) => c.method === 'PUT')?.body).toEqual({ code: 'NEW_PRESCRIPTION', patientNote: 'All fine.' });
  });

  it('says so when the edit window has closed', async () => {
    staffApi(DOCTOR, {
      'GET /staff/schedule': { body: { appointments: [item({ status: 'COMPLETED', hasOutcome: true })] } },
      'GET /staff/appointments/a1/outcome': {
        body: { code: 'NO_CHANGE', patientNote: 'All fine.', recordedAt: '2030-01-07T05:20:00.000Z', correctedAt: null, editable: false, editableUntil: '2030-01-10T05:20:00.000Z' },
      },
    });
    renderApp('/admin');

    await userEvent.click(await screen.findByRole('button', { name: 'Correct outcome' }));
    expect(await screen.findByText(/can no longer be corrected/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save correction' })).toBeNull();
  });
});

describe('A6. handoffs', () => {
  it('lists them, guests included, and marks one handled', async () => {
    const api = staffApi(RECEPTION, {
      'GET /staff/handoffs': {
        body: [
          { id: 'h1', reason: 'Asks which eye drops to use.', kind: 'HANDOFF', preferredTime: null, status: 'OPEN', createdAt: '2030-01-07T05:00:00.000Z', conversationId: 'c', patient: { fullName: 'Demo Patient', email: 'demo.patient@example.com' } },
          { id: 'h2', reason: 'Complaint about parking.', kind: 'HANDOFF', preferredTime: null, status: 'OPEN', createdAt: '2030-01-07T06:00:00.000Z', conversationId: 'c2', patient: null },
        ],
      },
      'POST /staff/handoffs/h1/close': { body: { id: 'h1', status: 'CLOSED' } },
    });
    renderApp('/admin/handoffs');

    expect(await screen.findByText('Asks which eye drops to use.')).toBeInTheDocument();
    expect(screen.getByText('Guest (not logged in)')).toBeInTheDocument();
    await userEvent.click(screen.getAllByRole('button', { name: 'Mark as handled' })[0]);
    expect(api.calls.some((c) => c.method === 'POST' && c.path === '/staff/handoffs/h1/close')).toBe(true);
  });
});

describe('A6d. a no-show task', () => {
  it('is listed with its own label (the page used to crash on one)', async () => {
    staffApi(RECEPTION, {
      'GET /staff/handoffs': {
        body: [{ id: 'h9', reason: 'Missed their 11:00 follow-up.', kind: 'NO_SHOW', preferredTime: null, status: 'OPEN', createdAt: '2030-01-07T06:30:00.000Z', conversationId: null, patient: { fullName: 'Kamran Shah', email: 'k@example.com' } }],
      },
    });
    renderApp('/admin/handoffs');
    expect(await screen.findByRole('listitem', { name: 'No-show Kamran Shah' })).toBeInTheDocument();
  });
});

describe('A6c. urgent alerts, call backs and "attention needed"', () => {
  it('shows each kind with its badge and the best time to call', async () => {
    staffApi(RECEPTION, {
      'GET /staff/handoffs': {
        body: [
          { id: 'u1', reason: 'Urgent eye symptoms mentioned in the chat (chemical in the eye).', kind: 'URGENT', preferredTime: null, status: 'OPEN', createdAt: '2030-01-07T05:00:00.000Z', conversationId: 'c', patient: { fullName: 'Demo Patient', email: 'demo.patient@example.com' } },
          { id: 'c1', reason: 'Wants to talk about the results.', kind: 'CALLBACK', preferredTime: 'weekday afternoons', status: 'OPEN', createdAt: '2030-01-07T04:00:00.000Z', conversationId: 'c2', patient: { fullName: 'Test Patient Two', email: 'test.two@example.com' } },
        ],
      },
    });
    renderApp('/admin/handoffs');

    const urgent = await screen.findByRole('listitem', { name: /Urgent Demo Patient/ });
    expect(urgent).toHaveTextContent('chemical in the eye');
    const callback = screen.getByRole('listitem', { name: /Call back Test Patient Two/ });
    expect(callback).toHaveTextContent('Best time to call: weekday afternoons');
  });

  it('flags a booking made in an urgent chat on the schedule', async () => {
    staffApi(RECEPTION, {
      'GET /staff/schedule': { body: { appointments: [item({ attentionReason: 'Booked in a chat that mentioned urgent eye symptoms: please contact the patient.' })] } },
    });
    renderApp('/admin');

    const row = await screen.findByRole('listitem', { name: /Demo Patient/ });
    expect(within(row).getByText('Attention needed')).toBeInTheDocument();
    expect(row).toHaveTextContent('please contact the patient');
  });
});

describe('A6b. glasses', () => {
  const waiting = { appointmentId: 'a1', reference: 'EC-ABC234', patient: { id: 'p-demo-patient', fullName: 'Demo Patient' }, examDate: '2030-01-07T04:00:00.000Z', doctor: 'Dr Ayesha' };
  afterEach(() => vi.restoreAllMocks());

  it('lists the waiting glasses and marks one ready after confirming', async () => {
    let marked = false;
    const api = staffApi(RECEPTION, {
      'GET /staff/glasses': () => ({ body: marked ? [] : [waiting] }),
      'POST /staff/appointments/a1/glasses-ready': () => ((marked = true), { body: { appointmentId: 'a1', glassesReadyAt: '2030-01-14T07:00:00.000Z' } }),
    });
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    renderApp('/admin/glasses');

    expect(await screen.findByText('Demo Patient')).toBeInTheDocument();
    expect(screen.getByText(/Exam 7 Jan 2030 · Dr Ayesha · EC-ABC234/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Glasses ready' }));

    expect(window.confirm).toHaveBeenCalledWith("Email Demo Patient that their glasses are ready? This can't be undone.");
    expect(api.calls.some((c) => c.method === 'POST' && c.path === '/staff/appointments/a1/glasses-ready')).toBe(true);
    expect(await screen.findByText('No glasses waiting.')).toBeInTheDocument();
  });

  it('cancelling the confirmation sends nothing', async () => {
    const api = staffApi(RECEPTION, { 'GET /staff/glasses': { body: [waiting] } });
    vi.spyOn(window, 'confirm').mockReturnValue(false);
    renderApp('/admin/glasses');

    await userEvent.click(await screen.findByRole('button', { name: 'Glasses ready' }));

    expect(api.calls.some((c) => c.method === 'POST')).toBe(false);
  });
});

describe('A7. booking with an override', () => {
  it('shows the warnings, needs a real reason, then books anyway with it', async () => {
    const warning = { code: 'OUTSIDE_WORKING_HOURS', message: 'Dr Ayesha: 5:00 PM-5:15 PM is outside their working hours.' };
    const api = staffApi(RECEPTION, {
      'GET /staff/patients': { body: [{ id: 'p2', fullName: 'Test Patient Two', email: 'test.two@example.com' }] },
      'GET /appointment-types': { body: [{ code: 'FOLLOW_UP', name: 'Follow-up visit', typicalMin: 10, calendarMin: 15, isUrgent: false, prepInstructions: '', steps: [] }] },
      'POST /staff/appointments': (call) =>
        call.body?.override
          ? { status: 201, body: { id: 'n', reference: 'EC-NEW234', start: call.body.start, end: call.body.start, status: 'BOOKED' } }
          : { status: 409, body: { error: 'OVERRIDE_REQUIRED', reasons: [warning] } },
    });
    renderApp('/admin/book');

    await userEvent.type(await screen.findByLabelText('Find patient'), 'test');
    await userEvent.click(await screen.findByRole('button', { name: /Test Patient Two/ }));
    await screen.findByRole('option', { name: 'Follow-up visit' });
    await userEvent.selectOptions(screen.getByLabelText('Appointment type'), 'FOLLOW_UP');
    fireEvent.change(screen.getByLabelText('Date'), { target: { value: '2030-01-07' } });
    fireEvent.change(screen.getByLabelText('Time'), { target: { value: '17:00' } });
    await userEvent.click(screen.getByRole('button', { name: 'Book' }));

    const panel = await screen.findByRole('region', { name: 'Override needed' });
    expect(panel).toHaveTextContent(warning.message);
    const bookAnyway = within(panel).getByRole('button', { name: 'Book anyway' });
    await userEvent.type(within(panel).getByLabelText('Reason'), 'too short');
    expect(bookAnyway).toBeDisabled();
    await userEvent.type(within(panel).getByLabelText('Reason'), ' — patient travels after work');
    await userEvent.click(bookAnyway);

    expect(await screen.findByText(/Booked EC-NEW234/)).toBeInTheDocument();
    const [first, second] = api.calls.filter((c) => c.path === '/staff/appointments');
    // 17:00 typed in clinic time goes to the API as an exact moment with Karachi's offset.
    expect(first.body).toEqual({ patientId: 'p2', typeCode: 'FOLLOW_UP', start: '2030-01-07T17:00:00.000+05:00' });
    expect(second.body).toMatchObject({ override: { reason: 'too short — patient travels after work' } });
  });
});

describe('A8. settings', () => {
  const settings = {
    name: 'Demo Eye Clinic',
    timezone: 'Asia/Karachi',
    slotGridMin: 15,
    offerRecheckAfterNewPrescription: false,
    outcomeEditWindowHours: 72,
    maxAppointmentsPerDay: 1,
    bookingActionLimit: 3,
    bookingActionWindowMin: 10,
    dailyChatMessageCap: 150,
    stallMessageThreshold: 12,
  };

  it('the guardrail limits can be changed; only the changed one is sent', async () => {
    const api = staffApi(ADMIN, {
      'GET /staff/settings': { body: settings },
      'PATCH /staff/settings': { body: { settings: { ...settings, dailyChatMessageCap: 300 }, bookingsOutsideHours: [] } },
      'GET /appointment-types': { body: [] },
      'GET /staff/resources': { body: [] },
      'GET /staff/users': { body: [] },
    });
    renderApp('/admin/settings');

    const cap = await screen.findByLabelText(/Chat messages per day/);
    expect(cap).toHaveValue(150);
    fireEvent.change(cap, { target: { value: '300' } });
    await userEvent.click(screen.getByRole('button', { name: 'Save clinic settings' }));

    await waitFor(() => expect(api.calls.find((c) => c.method === 'PATCH')?.body).toEqual({ dailyChatMessageCap: 300 }));
    expect(screen.getByLabelText(/Appointments per patient per day/)).toHaveValue(1);
  });

  it("changing the clinic's zone sends only that field and lists the bookings now outside hours", async () => {
    const api = staffApi(ADMIN, {
      'GET /staff/settings': { body: settings },
      'PATCH /staff/settings': {
        body: { settings: { ...settings, timezone: 'Europe/London' }, bookingsOutsideHours: [{ reference: 'EC-ABC234', start: '2030-01-07T04:00:00.000Z', patient: 'Demo Patient', resource: 'Dr Ayesha' }] },
      },
      'GET /appointment-types': { body: [] },
      'GET /staff/resources': { body: [] },
      'GET /staff/users': { body: [] },
    });
    renderApp('/admin/settings');

    await userEvent.selectOptions(await screen.findByLabelText('Clinic time zone'), 'Europe/London');
    await userEvent.click(screen.getByRole('button', { name: 'Save clinic settings' }));

    expect(await screen.findByRole('status')).toHaveTextContent('EC-ABC234');
    expect(api.calls.find((c) => c.method === 'PATCH')?.body).toEqual({ timezone: 'Europe/London' });
  });

  it('leave over existing bookings shows who to move first', async () => {
    staffApi(ADMIN, {
      'GET /staff/settings': { body: settings },
      'GET /appointment-types': { body: [] },
      'GET /staff/resources': { body: [{ id: 'r-ayesha', kind: 'OPTOMETRIST', displayName: 'Dr Ayesha', workingHours: [] }] },
      'GET /staff/users': { body: [] },
      'POST /staff/resources/r-ayesha/time-off': {
        status: 409,
        body: {
          error: 'BOOKINGS_IN_THE_WAY',
          reasons: [],
          bookings: [{ reference: 'EC-ABC234', start: '2030-01-07T05:00:00.000Z', patient: 'Demo Patient', resource: 'Dr Ayesha' }],
        },
      },
    });
    renderApp('/admin/settings');

    const leave = await screen.findByRole('region', { name: 'Leave' });
    await within(leave).findByRole('option', { name: 'Dr Ayesha' }); // resources have loaded
    await userEvent.selectOptions(within(leave).getByLabelText('Who is away'), 'r-ayesha');
    fireEvent.change(within(leave).getByLabelText('First day'), { target: { value: '2030-01-07' } });
    fireEvent.change(within(leave).getByLabelText('Last day'), { target: { value: '2030-01-07' } });
    await userEvent.click(within(leave).getByRole('button', { name: 'Add leave' }));

    expect(await within(leave).findByRole('status')).toHaveTextContent('Move the patients first');
    expect(within(leave).getByRole('status')).toHaveTextContent('EC-ABC234');
  });

  it('a step length change sends only the step that changed', async () => {
    const api = staffApi(ADMIN, {
      'GET /staff/settings': { body: settings },
      'GET /appointment-types': {
        body: [
          {
            code: 'ROUTINE_EYE_TEST',
            name: 'Routine eye test',
            typicalMin: 25,
            calendarMin: 30,
            isUrgent: false,
            prepInstructions: '',
            steps: [
              { position: 1, resourceKind: 'TECHNICIAN', requiredSkill: 'PRETEST', offsetMin: 0, durationMin: 10 },
              { position: 2, resourceKind: 'OPTOMETRIST', requiredSkill: null, offsetMin: 10, durationMin: 20 },
            ],
          },
        ],
      },
      'PATCH /staff/appointment-types/ROUTINE_EYE_TEST': { body: {} },
      'GET /staff/resources': { body: [] },
      'GET /staff/users': { body: [] },
    });
    renderApp('/admin/settings');

    const row = await screen.findByRole('form', { name: 'Routine eye test' });
    fireEvent.change(within(row).getByLabelText('Routine eye test step 2'), { target: { value: '25' } });
    await userEvent.click(within(row).getByRole('button', { name: 'Save' }));

    expect(api.calls.find((c) => c.method === 'PATCH')?.body).toEqual({ typicalMin: 25, stepDurations: [{ position: 2, durationMin: 25 }] });
  });
});

describe('A9. staff accounts', () => {
  it("can switch others off, never their own account", async () => {
    const api = staffApi(ADMIN, {
      'GET /staff/settings': { body: { name: 'x', timezone: 'Asia/Karachi', slotGridMin: 15, offerRecheckAfterNewPrescription: false, outcomeEditWindowHours: 72 } },
      'GET /appointment-types': { body: [] },
      'GET /staff/resources': { body: [] },
      'GET /staff/users': {
        body: [
          { id: 's-desk', email: RECEPTION.email, displayName: 'Reception', role: 'STAFF', active: true },
          { id: 's-admin', email: ADMIN.email, displayName: 'Clinic Admin', role: 'ADMIN', active: true },
        ],
      },
      'PATCH /staff/users/s-desk': { body: {} },
    });
    renderApp('/admin/settings');

    const accounts = await screen.findByRole('region', { name: 'Staff accounts' });
    const [desk, mine] = await within(accounts).findAllByRole('button', { name: 'Switch off' });
    expect(mine).toBeDisabled();
    await userEvent.click(desk);
    expect(api.calls.find((c) => c.method === 'PATCH')).toMatchObject({ path: '/staff/users/s-desk', body: { active: false } });
  });
});

describe('A9. the guardrail log', () => {
  const event = (over: Partial<GuardrailEvent>): GuardrailEvent => ({
    id: 'g1',
    kind: 'BLOCKED',
    action: 'BOOK',
    reasonCode: 'ALREADY_BOOKED',
    message: 'You already have a Follow-up visit at 9:00 AM that day (EC-ABC234).',
    createdAt: '2030-01-07T05:00:00.000Z',
    conversationId: null,
    patient: { fullName: 'Demo Patient', email: 'demo.patient@example.com' },
    repeated: false,
    ...over,
  });

  it('lists events with their kind, patient, reason and a "Repeated" mark; filters by kind', async () => {
    const api = staffApi(RECEPTION, {
      'GET /staff/guardrails': (call) =>
        call.path.includes('kind=URGENCY_CLAIM')
          ? { body: [event({ id: 'g2', kind: 'URGENCY_CLAIM', reasonCode: 'URGENCY_WORDS', message: 'Said "urgent".', repeated: true })] }
          : { body: [event({}), event({ id: 'g3', kind: 'URGENT_SYMPTOMS', patient: null, message: 'Matched: chemical in the eye.' })] },
    });
    renderApp('/admin/guardrails');

    const blocked = await screen.findByRole('listitem', { name: /Blocked Demo Patient/ });
    expect(blocked).toHaveTextContent('BOOK · ALREADY_BOOKED');
    expect(blocked).toHaveTextContent('EC-ABC234');
    expect(screen.getByRole('listitem', { name: /Urgent symptoms Guest/ })).toHaveTextContent('Guest (not logged in)');

    await userEvent.selectOptions(screen.getByLabelText(/Show/), 'URGENCY_CLAIM');
    const claim = await screen.findByRole('listitem', { name: /Urgency claim Demo Patient/ });
    expect(within(claim).getByText('Repeated')).toBeInTheDocument();
    expect(api.calls.some((c) => c.path === '/staff/guardrails?kind=URGENCY_CLAIM')).toBe(true);
  });
});

// ---- Staff actions (the daily view's quick actions), patient page, audit log, accounts ----

const HOUR = 3_600_000;
const at = (msFromNow: number) => new Date(Date.now() + msFromNow).toISOString();
const later = (over: Partial<ScheduleItem> = {}) => item({ start: at(2 * HOUR), end: at(2.25 * HOUR), examinedByMe: false, ...over });
const rowOf = async (name: RegExp) => screen.findByRole('listitem', { name });
const actionsIn = (row: HTMLElement) => within(within(row).getByRole('group', { name: 'Actions' })).getAllByRole('button').map((b) => b.textContent);

describe('QA1. which quick actions show', () => {
  it('reception, on a booked visit later today: confirm, check in, move, change doctor, cancel', async () => {
    staffApi(RECEPTION, { 'GET /staff/schedule': { body: { appointments: [later()] } } });
    renderApp('/admin');
    expect(actionsIn(await rowOf(/Demo Patient/))).toEqual(['Confirm', 'Check in', 'Move', 'Change doctor', 'Cancel']);
  });

  it('a visit that has started and nobody came: check in or no-show, nothing that moves it', async () => {
    staffApi(RECEPTION, { 'GET /staff/schedule': { body: { appointments: [item({ start: at(-HOUR), end: at(-0.75 * HOUR), status: 'CONFIRMED' })] } } });
    renderApp('/admin');
    expect(actionsIn(await rowOf(/Demo Patient/))).toEqual(['Check in', 'No-show']);
  });

  it('check out only for a checked-in visit without an exam (the outcome completes an exam)', async () => {
    staffApi(RECEPTION, {
      'GET /staff/schedule': {
        body: {
          appointments: [
            item({ id: 'scan', patient: { id: 'p1', fullName: 'Scan Patient' }, status: 'CHECKED_IN', hasExam: false }),
            item({ id: 'exam', patient: { id: 'p2', fullName: 'Exam Patient' }, status: 'CHECKED_IN', hasExam: true }),
          ],
        },
      },
    });
    renderApp('/admin');
    expect(actionsIn(await rowOf(/Scan Patient/))).toEqual(['Check out']);
    expect(within(screen.getByRole('listitem', { name: /Exam Patient/ })).queryByRole('group', { name: 'Actions' })).toBeNull();
  });

  it('no change of doctor for a visit with no exam, and nothing on a cancelled one', async () => {
    staffApi(RECEPTION, {
      'GET /staff/schedule': {
        body: {
          appointments: [
            later({ id: 'scan', patient: { id: 'p1', fullName: 'Scan Patient' }, hasExam: false, doctorId: null, doctor: null, status: 'CONFIRMED' }),
            later({ id: 'gone', patient: { id: 'p2', fullName: 'Gone Patient' }, status: 'CANCELLED' }),
          ],
        },
      },
    });
    renderApp('/admin');
    expect(actionsIn(await rowOf(/Scan Patient/))).toEqual(['Check in', 'Move', 'Cancel']);
    expect(within(screen.getByRole('listitem', { name: /Gone Patient/ })).queryByRole('group')).toBeNull();
  });

  it('a doctor gets none of the front-desk actions', async () => {
    staffApi(DOCTOR, { 'GET /staff/schedule': { body: { appointments: [later({ examinedByMe: true })] } } });
    renderApp('/admin');
    expect(within(await rowOf(/Demo Patient/)).queryByRole('group', { name: 'Actions' })).toBeNull();
  });

  it('merge appears only when the same patient has another open visit of the same type that day', async () => {
    staffApi(RECEPTION, {
      'GET /staff/schedule': {
        body: {
          appointments: [
            later({ id: 'one', reference: 'EC-ONE111' }),
            later({ id: 'two', reference: 'EC-TWO222', start: at(4 * HOUR), end: at(4.25 * HOUR) }),
            later({ id: 'other', reference: 'EC-OTH333', patient: { id: 'p-x', fullName: 'Someone Else' } }),
          ],
        },
      },
    });
    renderApp('/admin');
    await rowOf(/Someone Else/);
    const rows = screen.getAllByRole('listitem', { name: /Demo Patient/ });
    expect(rows.map(actionsIn).every((a) => a.includes('Merge'))).toBe(true);
    expect(actionsIn(screen.getByRole('listitem', { name: /Someone Else/ }))).not.toContain('Merge');
  });
});

describe('QA2. one-click status steps', () => {
  it('confirms, then reloads the day', async () => {
    const api = staffApi(RECEPTION, {
      'GET /staff/schedule': { body: { appointments: [later()] } },
      'POST /staff/appointments/a1/confirm': { body: {} },
    });
    renderApp('/admin');
    await userEvent.click(within(await rowOf(/Demo Patient/)).getByRole('button', { name: 'Confirm' }));
    await waitFor(() => expect(api.calls.filter((c) => c.path.startsWith('/staff/schedule')).length).toBeGreaterThan(1));
    expect(api.calls.some((c) => c.method === 'POST' && c.path === '/staff/appointments/a1/confirm')).toBe(true);
  });

  it("shows the API's refusal", async () => {
    staffApi(RECEPTION, {
      'GET /staff/schedule': { body: { appointments: [later()] } },
      'POST /staff/appointments/a1/check-in': { status: 409, body: { error: 'INVALID_TRANSITION', reasons: [{ code: 'INVALID_TRANSITION', message: 'This visit is already cancelled.' }] } },
    });
    renderApp('/admin');
    await userEvent.click(within(await rowOf(/Demo Patient/)).getByRole('button', { name: 'Check in' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('already cancelled');
  });
});

describe('QA3. changes that need a reason', () => {
  it('cancel: the button waits for a reason, then sends it', async () => {
    const api = staffApi(RECEPTION, {
      'GET /staff/schedule': { body: { appointments: [later()] } },
      'POST /staff/appointments/a1/cancel': { body: {} },
    });
    renderApp('/admin');
    await userEvent.click(within(await rowOf(/Demo Patient/)).getByRole('button', { name: 'Cancel' }));
    const panel = screen.getByRole('form', { name: 'Cancel this visit' });
    const send = within(panel).getByRole('button', { name: 'Cancel visit' });
    expect(send).toBeDisabled();
    await userEvent.type(within(panel).getByLabelText('Reason'), 'Patient phoned');
    await userEvent.click(send);
    await waitFor(() => expect(screen.queryByRole('form', { name: 'Cancel this visit' })).toBeNull());
    expect(api.calls.find((c) => c.path === '/staff/appointments/a1/cancel')?.body).toEqual({ reason: 'Patient phoned' });
  });

  it('move: offers the real free times with the same doctor, and sends the chosen one', async () => {
    const free = '2030-01-08T06:30:00.000Z';
    const api = staffApi(RECEPTION, {
      'GET /staff/schedule': { body: { appointments: [later()] } },
      'GET /availability': { body: { slots: [{ start: free, end: '2030-01-08T06:45:00.000Z', doctor: { id: 'doc-ayesha', displayName: 'Dr Ayesha' } }] } },
      'POST /staff/appointments/a1/move': { body: {} },
    });
    renderApp('/admin');
    await userEvent.click(within(await rowOf(/Demo Patient/)).getByRole('button', { name: 'Move' }));
    const panel = screen.getByRole('form', { name: 'Move this visit' });
    fireEvent.change(within(panel).getByLabelText('New day'), { target: { value: '2030-01-08' } });
    await userEvent.click(await within(panel).findByRole('button', { name: '11:30 AM' }));
    await userEvent.type(within(panel).getByLabelText('Reason'), 'Clashes with work');
    await userEvent.click(within(panel).getByRole('button', { name: 'Move visit' }));

    await waitFor(() => expect(api.calls.some((c) => c.path === '/staff/appointments/a1/move')).toBe(true));
    expect(api.calls.find((c) => c.path === '/staff/appointments/a1/move')?.body).toEqual({ start: free, reason: 'Clashes with work' });
    expect(api.calls.some((c) => c.path === '/availability?type=FOLLOW_UP&day=2030-01-08&doctorId=doc-ayesha')).toBe(true);
  });

  it('change doctor: lists the other doctors only', async () => {
    const api = staffApi(RECEPTION, {
      'GET /staff/schedule': { body: { appointments: [later()] } },
      'POST /staff/appointments/a1/doctor': { body: {} },
    });
    renderApp('/admin');
    await userEvent.click(within(await rowOf(/Demo Patient/)).getByRole('button', { name: 'Change doctor' }));
    const panel = screen.getByRole('form', { name: 'Change the doctor' });
    const options = within(within(panel).getByLabelText('New doctor')).getAllByRole('option').map((o) => o.textContent);
    expect(options).toEqual(['Choose…', 'Dr Bilal']);
    await userEvent.selectOptions(within(panel).getByLabelText('New doctor'), 'doc-bilal');
    await userEvent.type(within(panel).getByLabelText('Reason'), 'Dr Ayesha off sick');
    await userEvent.click(within(panel).getByRole('button', { name: 'Change doctor' }));
    await waitFor(() => expect(api.calls.find((c) => c.path === '/staff/appointments/a1/doctor')?.body).toEqual({ doctorId: 'doc-bilal', reason: 'Dr Ayesha off sick' }));
  });

  it("merge: keeps this visit, at the other's time and doctor when chosen", async () => {
    const otherStart = at(4 * HOUR);
    const api = staffApi(RECEPTION, {
      'GET /staff/schedule': {
        body: { appointments: [later({ id: 'one' }), later({ id: 'two', reference: 'EC-TWO222', start: otherStart, doctorId: 'doc-bilal', doctor: 'Dr Bilal' })] },
      },
      'POST /staff/appointments/one/merge': { body: {} },
    });
    renderApp('/admin');
    const [first] = await screen.findAllByRole('listitem', { name: /Demo Patient/ });
    await userEvent.click(within(first).getByRole('button', { name: 'Merge' }));
    const panel = screen.getByRole('form', { name: 'Merge two visits into one' });
    expect(panel).toHaveTextContent('EC-TWO222');
    await userEvent.click(within(panel).getByLabelText(/The other visit's time/));
    await userEvent.type(within(panel).getByLabelText('Reason'), 'Booked twice by mistake');
    await userEvent.click(within(panel).getByRole('button', { name: 'Merge visits' }));
    await waitFor(() =>
      expect(api.calls.find((c) => c.path === '/staff/appointments/one/merge')?.body).toEqual({
        otherId: 'two',
        start: otherStart,
        doctorId: 'doc-bilal',
        reason: 'Booked twice by mistake',
      }),
    );
  });

  it('keeps the panel open and shows why when the API refuses', async () => {
    staffApi(RECEPTION, {
      'GET /staff/schedule': { body: { appointments: [later({ id: 'one' }), later({ id: 'two' })] } },
      'POST /staff/appointments/one/merge': { status: 409, body: { error: 'SLOT_TAKEN', reasons: [{ code: 'SLOT_TAKEN', message: 'That time is no longer free.' }] } },
    });
    renderApp('/admin');
    const [first] = await screen.findAllByRole('listitem', { name: /Demo Patient/ });
    await userEvent.click(within(first).getByRole('button', { name: 'Merge' }));
    const panel = screen.getByRole('form', { name: 'Merge two visits into one' });
    await userEvent.type(within(panel).getByLabelText('Reason'), 'Duplicate');
    await userEvent.click(within(panel).getByRole('button', { name: 'Merge visits' }));
    expect(await within(panel).findByRole('alert')).toHaveTextContent('no longer free');
  });
});

describe('QA4. the day at a glance', () => {
  it('counts the visits by status and steps a day at a time', async () => {
    const api = staffApi(RECEPTION, {
      'GET /staff/schedule': {
        body: { appointments: [later({ id: 'x1' }), later({ id: 'x2', status: 'CONFIRMED' }), later({ id: 'x3', status: 'CONFIRMED' })] },
      },
    });
    renderApp('/admin');
    const summary = await screen.findByLabelText('Day summary');
    expect(summary).toHaveTextContent('1 booked');
    expect(summary).toHaveTextContent('2 confirmed');
    const day = (screen.getByLabelText('Day') as HTMLInputElement).value;
    await userEvent.click(screen.getByRole('button', { name: 'Next day' }));
    const next = new Date(Date.parse(`${day}T00:00:00Z`) + 24 * HOUR).toISOString().slice(0, 10);
    await waitFor(() => expect(api.calls.some((c) => c.path === `/staff/schedule?day=${next}`)).toBe(true));
  });

  it("links a patient's name to their page for those allowed to open it", async () => {
    staffApi(RECEPTION, { 'GET /staff/schedule': { body: { appointments: [later()] } } });
    renderApp('/admin');
    expect(within(await rowOf(/Demo Patient/)).getByRole('link', { name: 'Demo Patient' })).toHaveAttribute('href', '/admin/patients/p-demo-patient');
  });
});

describe('PP. the patient page', () => {
  const PROFILE = {
    id: 'p1', fullName: 'Walk In', email: null, phone: '+923001234567', hasDateOfBirth: true, canLogIn: false,
    appointments: [
      { id: 'k', reference: 'EC-KEEP11', start: '2030-01-07T05:00:00.000Z', status: 'BOOKED', type: { code: 'FOLLOW_UP', name: 'Follow-up visit' }, doctor: 'Dr Ayesha', mergedIntoId: null },
      { id: 'm', reference: 'EC-GONE22', start: '2030-01-07T07:00:00.000Z', status: 'CANCELLED', type: { code: 'FOLLOW_UP', name: 'Follow-up visit' }, doctor: 'Dr Ayesha', mergedIntoId: 'k' },
    ],
  };

  it('shows contact details and visits, never the date of birth itself', async () => {
    staffApi(RECEPTION, { 'GET /staff/patients/p1': { body: PROFILE } });
    renderApp('/admin/patients/p1');
    expect(await screen.findByRole('heading', { name: 'Walk In' })).toBeInTheDocument();
    expect(screen.getByText('+923001234567')).toBeInTheDocument();
    expect(screen.getByText('On file (not shown)')).toBeInTheDocument();
    expect(screen.getByText(/merged into EC-KEEP11/)).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Audit trail' })).toBeNull(); // reception can't read the log
  });

  it("links an admin to the patient's audit trail", async () => {
    staffApi(ADMIN, { 'GET /staff/patients/p1': { body: PROFILE } });
    renderApp('/admin/patients/p1');
    expect(await screen.findByRole('link', { name: 'Audit trail' })).toHaveAttribute('href', '/admin/audit?patientId=p1');
  });

  it("says not found when the API won't show the patient (a doctor's scope)", async () => {
    staffApi(DOCTOR, { 'GET /staff/patients/p1': { status: 404, body: { error: 'NOT_FOUND', reasons: [{ code: 'NOT_FOUND', message: 'Patient not found.' }] } } });
    renderApp('/admin/patients/p1');
    expect(await screen.findByRole('alert')).toHaveTextContent('Patient not found.');
  });
});

describe('AL. the audit log', () => {
  const entry = (id: string, over: Record<string, unknown> = {}) => ({
    id, at: '2030-01-07T05:00:00.000Z', actor: { type: 'STAFF', id: 's-desk', role: 'STAFF', name: 'Reception' }, source: 'STAFF',
    action: 'APPOINTMENT_CANCELLED', entityType: 'Appointment', entityId: '11111111-2222-3333-4444-555555555555', reason: 'Patient phoned',
    before: { status: 'BOOKED' }, after: { status: 'CANCELLED' }, details: null, ip: null, ...over,
  });

  it('is for admins only', async () => {
    staffApi(RECEPTION);
    renderApp('/admin/audit');
    expect(await screen.findByText('This section is not available for your role.')).toBeInTheDocument();
  });

  it('lists entries with who, why and the before/after on request', async () => {
    staffApi(ADMIN, { 'GET /staff/audit': { body: { entries: [entry('e1')], nextCursor: null } } });
    renderApp('/admin/audit');
    const row = (await screen.findByText('APPOINTMENT_CANCELLED')).closest('tr')!;
    expect(row).toHaveTextContent('Reception · staff');
    expect(row).toHaveTextContent('Patient phoned');
    await userEvent.click(within(row).getByRole('button', { name: 'Details' }));
    expect(screen.getByText(/"CANCELLED"/)).toBeInTheDocument();
  });

  it('shows entries written before roles and sources were recorded (they stay empty)', async () => {
    const old = entry('e0', { actor: { type: 'PATIENT', id: 'p1', role: null, name: null }, source: null, entityType: null, entityId: null, reason: null, before: null, after: null });
    staffApi(ADMIN, { 'GET /staff/audit': { body: { entries: [old, entry('e1')], nextCursor: null } } });
    renderApp('/admin/audit');
    await waitFor(() => expect(screen.getAllByRole('row')).toHaveLength(3)); // header + both entries
    expect(screen.getAllByRole('row')[1]).toHaveTextContent('—');
  });

  it('filters by the URL (a patient) and by the form, with clinic days', async () => {
    const api = staffApi(ADMIN, { 'GET /staff/audit': { body: { entries: [], nextCursor: null } } });
    renderApp('/admin/audit?patientId=p1');
    await screen.findByText('No entries match.');
    expect(api.calls.some((c) => c.path === '/staff/audit?patientId=p1')).toBe(true);

    await userEvent.selectOptions(screen.getByLabelText('Role'), 'DOCTOR');
    fireEvent.change(screen.getByLabelText('From'), { target: { value: '2030-01-07' } });
    await userEvent.click(screen.getByRole('button', { name: 'Apply' }));
    // Midnight in Karachi (UTC+5) is 19:00 UTC the day before.
    await waitFor(() =>
      expect(api.calls.some((c) => c.path.includes('actorRole=DOCTOR') && c.path.includes('from=2030-01-06T19%3A00%3A00.000Z') && c.path.includes('patientId=p1'))).toBe(true),
    );
  });

  it('loads older entries with the cursor', async () => {
    const api = staffApi(ADMIN, {
      'GET /staff/audit': (call) =>
        call.path.includes('cursor=41')
          ? { body: { entries: [entry('e2', { action: 'PATIENT_VIEWED', reason: null })], nextCursor: null } }
          : { body: { entries: [entry('e1')], nextCursor: '41' } },
    });
    renderApp('/admin/audit');
    await userEvent.click(await screen.findByRole('button', { name: 'Load more' }));
    expect(await screen.findByText('PATIENT_VIEWED')).toBeInTheDocument();
    expect(screen.getByText('APPOINTMENT_CANCELLED')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull();
    expect(api.calls.some((c) => c.path === '/staff/audit?cursor=41')).toBe(true);
  });
});

describe('NP. registering a new patient while booking', () => {
  it('creates a minimal record with a phone only, and selects it', async () => {
    const api = staffApi(RECEPTION, {
      'GET /appointment-types': { body: [] },
      'POST /staff/patients': { status: 201, body: { id: 'p-new', fullName: 'Walk In', email: null, phone: '+923001234567' } },
    });
    renderApp('/admin/book');
    await userEvent.click(await screen.findByRole('button', { name: 'Register a new patient' }));
    const form = screen.getByRole('form', { name: 'New patient' });
    expect(within(form).getByRole('button', { name: 'Register' })).toBeDisabled(); // needs an email or a phone
    await userEvent.type(within(form).getByLabelText('Full name'), 'Walk In');
    fireEvent.change(within(form).getByLabelText('Date of birth'), { target: { value: '1990-05-01' } });
    await userEvent.type(within(form).getByLabelText('Phone'), '+923001234567');
    await userEvent.click(within(form).getByRole('button', { name: 'Register' }));

    expect(await screen.findByText('Walk In')).toBeInTheDocument();
    expect(screen.queryByRole('form', { name: 'New patient' })).toBeNull();
    expect(api.calls.find((c) => c.path === '/staff/patients' && c.method === 'POST')?.body).toEqual({ fullName: 'Walk In', dateOfBirth: '1990-05-01', phone: '+923001234567' });
  });

  it('points to the existing record when the email is already registered', async () => {
    const api = staffApi(RECEPTION, {
      'GET /appointment-types': { body: [] },
      'GET /staff/patients': { body: [{ id: 'p-old', fullName: 'Already Here', email: 'here@example.com', phone: null }] },
      'POST /staff/patients': { status: 409, body: { error: 'PATIENT_EXISTS', reasons: [{ code: 'PATIENT_EXISTS', message: 'A patient with this email or phone already exists.' }], patientId: 'p-old' } },
    });
    renderApp('/admin/book');
    await userEvent.click(await screen.findByRole('button', { name: 'Register a new patient' }));
    const form = screen.getByRole('form', { name: 'New patient' });
    await userEvent.type(within(form).getByLabelText('Full name'), 'Already Here');
    fireEvent.change(within(form).getByLabelText('Date of birth'), { target: { value: '1990-05-01' } });
    await userEvent.type(within(form).getByLabelText('Email'), 'here@example.com');
    await userEvent.click(within(form).getByRole('button', { name: 'Register' }));

    expect(await within(form).findByRole('alert')).toHaveTextContent('already registered');
    expect(await screen.findByRole('button', { name: /Already Here · here@example.com/ })).toBeInTheDocument();
    expect(api.calls.some((c) => c.path === '/staff/patients?query=here%40example.com')).toBe(true);
  });
});

describe('SU. staff accounts', () => {
  const settingsRoutes = {
    'GET /staff/settings': { body: { name: 'Demo Eye Clinic', timezone: 'Asia/Karachi', slotGridMin: 15, offerRecheckAfterNewPrescription: true, outcomeEditWindowHours: 72, maxAppointmentsPerDay: 2, bookingActionLimit: 10, bookingActionWindowMin: 60, dailyChatMessageCap: 500, stallMessageThreshold: 8, appointmentTypes: [] } },
    'GET /staff/resources': { body: [] },
    'GET /staff/users': { body: [ADMIN, { ...RECEPTION, active: true }].map((u) => ({ id: u.id, email: u.email, displayName: u.displayName, role: u.role, active: true })) },
  };

  it('an admin adds a doctor for an existing schedule; the set-up code goes by email', async () => {
    const api = staffApi(ADMIN, {
      ...settingsRoutes,
      'POST /staff/users': { status: 201, body: { id: 's-new', email: 'dr.new@clinic.example', displayName: 'Dr New', role: 'DOCTOR', resourceId: 'doc-bilal', active: true } },
    });
    renderApp('/admin/settings');
    const form = await screen.findByRole('form', { name: 'Add a staff member' });
    await userEvent.type(within(form).getByLabelText('Name'), 'Dr New');
    await userEvent.type(within(form).getByLabelText('Email'), 'dr.new@clinic.example');
    await userEvent.selectOptions(within(form).getByLabelText('Role'), 'DOCTOR');
    await userEvent.selectOptions(within(form).getByLabelText("Doctor's schedule"), 'doc-bilal');
    await userEvent.click(within(form).getByRole('button', { name: 'Add and email a set-up code' }));

    expect(await within(form).findByRole('status')).toHaveTextContent('dr.new@clinic.example');
    expect(api.calls.find((c) => c.path === '/staff/users' && c.method === 'POST')?.body).toEqual({
      email: 'dr.new@clinic.example',
      displayName: 'Dr New',
      role: 'DOCTOR',
      resourceId: 'doc-bilal',
    });
  });

  it("sends a new set-up code to someone else, never to the admin's own account", async () => {
    const api = staffApi(ADMIN, { ...settingsRoutes, 'POST /staff/users/s-desk/setup-code': { status: 202, body: { sent: true } } });
    renderApp('/admin/settings');
    const desk = await screen.findByRole('listitem', { name: 'Reception' });
    expect(within(screen.getByRole('listitem', { name: 'Clinic Admin' })).queryByRole('button', { name: 'Send set-up code' })).toBeNull();
    await userEvent.click(within(desk).getByRole('button', { name: 'Send set-up code' }));
    expect(await within(desk).findByRole('button', { name: 'Code sent' })).toBeInTheDocument();
    expect(api.calls.some((c) => c.method === 'POST' && c.path === '/staff/users/s-desk/setup-code')).toBe(true);
  });
});

describe('SP. choosing a password with the set-up code', () => {
  it('is reachable from the login page, and logs the person in', async () => {
    let loggedIn = false;
    const api = mockApi({
      'GET /staff/me': () => (loggedIn ? { body: RECEPTION } : { status: 401, body: { error: 'UNAUTHENTICATED' } }),
      'POST /staff/auth/set-password': () => ((loggedIn = true), { body: { loggedIn: true } }),
      'GET /staff/schedule': { body: { appointments: [] } },
    });
    renderApp('/admin/login');
    await userEvent.click(await screen.findByRole('link', { name: /Set your password/ }));
    await userEvent.type(screen.getByLabelText('Work email'), RECEPTION.email);
    await userEvent.type(screen.getByLabelText('Code'), '123456');
    await userEvent.type(screen.getByLabelText(/New password/), 'a long new password');
    await userEvent.click(screen.getByRole('button', { name: 'Set password and log in' }));

    expect(await screen.findByRole('heading', { name: 'Schedule' })).toBeInTheDocument();
    expect(api.calls.find((c) => c.path === '/staff/auth/set-password')?.body).toEqual({ email: RECEPTION.email, code: '123456', password: 'a long new password' });
  });
});

describe('PS. the patients section', () => {
  it('searches on submit and opens a patient', async () => {
    const api = staffApi(RECEPTION, {
      'GET /staff/patients': { body: [{ id: 'p1', fullName: 'Walk In', email: null, phone: '+923001234567' }] },
      'GET /staff/patients/p1': { body: { id: 'p1', fullName: 'Walk In', email: null, phone: '+923001234567', hasDateOfBirth: true, canLogIn: false, appointments: [] } },
    });
    renderApp('/admin/patients');
    await userEvent.type(await screen.findByLabelText('Search patients'), 'walk');
    expect(api.calls.some((c) => c.path.startsWith('/staff/patients?'))).toBe(false); // nothing per keystroke
    await userEvent.click(screen.getByRole('button', { name: 'Search' }));

    const results = await screen.findByRole('list', { name: 'Search results' });
    expect(results).toHaveTextContent('+923001234567');
    expect(api.calls.filter((c) => c.path === '/staff/patients?query=walk')).toHaveLength(1);
    await userEvent.click(within(results).getByRole('link', { name: /Walk In/ }));
    expect(await screen.findByRole('heading', { name: 'Walk In' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '← All patients' })).toHaveAttribute('href', '/admin/patients');
  });

  it('says when nothing matches', async () => {
    staffApi(RECEPTION, { 'GET /staff/patients': { body: [] } });
    renderApp('/admin/patients?q=zz');
    expect(await screen.findByText('No patients match "zz".')).toBeInTheDocument();
  });

  it('is not offered to doctors, whose search is not allowed', async () => {
    staffApi(DOCTOR);
    renderApp('/admin/patients');
    expect(await screen.findByText('This section is not available for your role.')).toBeInTheDocument();
  });
});
