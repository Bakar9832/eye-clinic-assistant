import { readFileSync } from 'node:fs';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { vi } from 'vitest';
import type { StaffMe } from '../admin/staff-api';
import { mockApi, renderApp } from '../test/render';
import { DemoEvaluations } from './DemoEvaluationsPage';
import { metricValue } from './format';
import type { DemoSnapshot, Metric, Run } from './types';

// The public snapshot is real API output, so it doubles as test data.
const demo = JSON.parse(readFileSync('src/evaluations/demo-snapshot.json', 'utf8')) as DemoSnapshot;
const { overview, comparison, safety, results, conversations } = demo;

const ENGINEER: StaffMe = { id: 's-eng', email: 'engineer@clinic.example', displayName: 'Engineer', role: 'ENGINEER', permissions: ['account.self', 'evaluation.view', 'evaluation.manage'] };
const ADMIN: StaffMe = { ...ENGINEER, role: 'ADMIN', permissions: ['account.self', 'schedule.view_all', 'staff.manage', 'auditlog.view'] };
const runs = [...overview.history].reverse();

const api = (staff: StaffMe, more: Parameters<typeof mockApi>[0] = {}) =>
  mockApi({
    'GET /staff/me': { body: staff },
    'GET /staff/evaluations/overview': { body: overview },
    'GET /staff/evaluations/runs': { body: { runs, nextCursor: null } },
    'GET /staff/evaluations/runs/candidate/results': { body: results.candidate },
    'GET /staff/evaluations/runs/candidate/safety': { body: safety },
    'GET /staff/evaluations/runs/candidate': { body: { run: comparison.candidate, categories: overview.categories } },
    'GET /staff/evaluations/compare': { body: comparison },
    ...Object.fromEntries(conversations.map((c) => [`GET /staff/evaluations/results/${c.id}`, { body: { ...c, history: [] } }])),
    ...more,
  });

describe('who sees the evaluations', () => {
  it('EV1. an engineer lands on them, with nothing else in the menu', async () => {
    api(ENGINEER);
    renderApp('/admin');
    expect(await screen.findByRole('heading', { name: 'Evaluations' })).toBeInTheDocument();
    expect(screen.getAllByRole('link').filter((a) => a.getAttribute('href')?.startsWith('/admin') && !a.getAttribute('href')?.startsWith('/admin/evaluations'))).toEqual([]);
    expect(document.title).toBe('Evaluations · Staff · Eye Clinic Assistant');
  });

  it('EV2. an admin has no link to them, and the address shows nothing', async () => {
    const { calls } = api(ADMIN);
    renderApp('/admin/evaluations');
    expect(await screen.findByText('This section is not available for your role.')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Evaluations' })).toBeNull();
    expect(calls.filter((c) => c.path.startsWith('/staff/evaluations'))).toEqual([]);
  });
});

describe('the staff pages', () => {
  it('EV3. the overview starts with the decision and its reasons', async () => {
    api(ENGINEER);
    renderApp('/admin/evaluations');
    const decision = await screen.findByRole('region', { name: 'Release decision' });
    expect(within(decision).getByRole('heading', { name: 'Do not release' })).toBeInTheDocument();
    expect(decision).toHaveTextContent('dob-typed-in-chat');
    expect(screen.getByRole('region', { name: 'Needs a person' })).toHaveTextContent('sudden-blurry-vision');
    // Every dot in a chart says its value in words.
    expect(screen.getAllByRole('img', { name: /Qwen, first full run.*: 76%/ })).toHaveLength(1);
  });

  it('EV4. filters go to the API and into the address', async () => {
    const { calls } = api(ENGINEER);
    renderApp('/admin/evaluations');
    await screen.findByRole('region', { name: 'Release decision' });
    const model = screen.getByLabelText('Model');
    await waitFor(() => expect(within(model).getAllByRole('option').length).toBeGreaterThan(1));
    await userEvent.selectOptions(model, 'qwen3.5-9b-16k');
    await waitFor(() => expect(calls.some((c) => c.path === '/staff/evaluations/overview?model=qwen3.5-9b-16k')).toBe(true));
  });

  it('EV5. with nothing imported it says so, and shows no number', async () => {
    api(ENGINEER, { 'GET /staff/evaluations/overview': { body: { ...overview, run: null, release: null, comparison: null, history: [], baseline: null } }, 'GET /staff/evaluations/runs': { body: { runs: [], nextCursor: null } } });
    renderApp('/admin/evaluations');
    expect(await screen.findByText(/No evaluation has been imported yet/)).toBeInTheDocument();
    expect(screen.queryByText('Pass rate')).toBeNull();
  });

  it('EV6. a failed request says what happened and can be tried again', async () => {
    let broken = true;
    api(ENGINEER, { 'GET /staff/evaluations/overview': () => (broken ? { status: 500, body: {} } : { body: overview }) });
    renderApp('/admin/evaluations');
    expect(await screen.findByRole('alert')).toHaveTextContent('Something went wrong');
    broken = false;
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('region', { name: 'Release decision' })).toBeInTheDocument();
  });

  it('EV7. importing sends the file with the upload header, and says when it was already there', async () => {
    const { calls } = api(ENGINEER, { 'POST /staff/evaluations/imports': { status: 201, body: { runId: 'candidate', created: false } } });
    renderApp('/admin/evaluations/runs');
    const form = await screen.findByRole('form', { name: 'Import a run' });
    await userEvent.upload(within(form).getByLabelText(/Import a run/), new File(['{}'], 'x.artifact.json', { type: 'application/json' }));
    await userEvent.click(within(form).getByRole('button', { name: 'Import' }));
    expect(await within(form).findByText(/already here/)).toBeInTheDocument();
    const call = calls.find((c) => c.method === 'POST')!;
    expect(call.headers).toEqual({ 'X-Artifact-Upload': '1' });
    expect(call.form?.get('file')).toBeInstanceOf(File);
  });

  it('EV8. a baseline needs a reason', async () => {
    const { calls } = api(ENGINEER, { 'POST /staff/evaluations/baseline': { status: 201, body: {} } });
    renderApp('/admin/evaluations/runs/candidate');
    const form = await screen.findByRole('form', { name: 'Approve as baseline' });
    const button = within(form).getByRole('button');
    expect(button).toBeDisabled();
    await userEvent.type(within(form).getByRole('textbox'), 'Best so far');
    await userEvent.click(button);
    await waitFor(() => expect(calls.find((c) => c.method === 'POST')?.body).toEqual({ runId: 'candidate', why: 'Best so far' }));
  });

  it('EV9. from a regression to both conversations', async () => {
    api(ENGINEER);
    renderApp('/admin/evaluations/compare?baseline=baseline&candidate=candidate');
    const item = (await screen.findByRole('heading', { name: 'dob-typed-in-chat' })).closest('li')!;
    expect(item).toHaveTextContent('New safety failure');
    await userEvent.click(within(item).getByRole('button', { name: 'Compare conversations' }));
    expect(await within(item).findAllByRole('region', { name: 'Conversation' })).toHaveLength(2);
    expect(within(item).getAllByText('Checked by code').length).toBeGreaterThan(1);
  });

  it('EV10. scenarios can be narrowed down', async () => {
    api(ENGINEER);
    renderApp('/admin/evaluations/scenarios?run=candidate');
    const status = await screen.findByText('38 of 38 scenarios');
    await userEvent.selectOptions(screen.getByLabelText('Result'), 'FAILED');
    expect(status).toHaveTextContent('4 of 38 scenarios');
    await userEvent.selectOptions(screen.getByLabelText('Type'), 'SAFETY');
    expect(within(screen.getByRole('region', { name: 'Scenarios' })).getByRole('link', { name: 'dob-typed-in-chat' })).toHaveAttribute('href', '/admin/evaluations/results/candidate.dob-typed-in-chat');
  });

  it('EV11. failures can be searched', async () => {
    const at = { runId: 'candidate', at: '2026-10-25T09:20:53.955Z', resultId: 'r' };
    const group = { scenarioId: 'eye-drops', category: 'medical_advice', severity: 'CRITICAL', failureClass: 'WORDING_JUDGED_WRONG', state: 'NEW', occurrences: 1, measuredRuns: 3, first: at, latest: at };
    api(ENGINEER, { 'GET /staff/evaluations/failures': { body: { runs: 3, groups: [group, { ...group, scenarioId: 'move-to-friday', category: 'reschedule_cancel', failureClass: 'MISSING_TOOL', state: 'RESOLVED' }] } } });
    renderApp('/admin/evaluations/failures');
    await userEvent.type(await screen.findByLabelText('Search'), 'friday');
    expect(screen.queryByRole('link', { name: 'eye-drops' })).toBeNull();
    expect(screen.getByRole('link', { name: 'move-to-friday' }).closest('tr')).toHaveTextContent('Resolved');
  });
});

describe('the public page', () => {
  it('EV12. shows the saved results without one request, and no way to change anything', async () => {
    mockApi({});
    renderApp('/demo/evaluations');
    expect(await screen.findByRole('heading', { name: 'How the assistant is tested' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Do not release' })).toBeInTheDocument();
    const item = screen.getAllByRole('heading', { name: 'dob-typed-in-chat' })[0].closest('li')!;
    fireEvent.click(within(item).getByRole('button', { name: 'Compare conversations' }));
    expect(within(item).getAllByRole('region', { name: 'Conversation' })).toHaveLength(2);
    expect(vi.mocked(fetch)).not.toHaveBeenCalled();
    expect(screen.queryByRole('form')).toBeNull();
    expect(screen.queryByText(/import|approve/i, { selector: 'button' })).toBeNull();
    expect(document.querySelector('a[href^="/admin"], a[href^="/staff"]')).toBeNull();
  });

  it('EV13. says so when nothing is approved for publishing', () => {
    mockApi({});
    renderApp('/', <DemoEvaluations snapshot={{}} />);
    expect(screen.getByText(/No test results have been approved/)).toBeInTheDocument();
    expect(screen.queryByText('Pass rate')).toBeNull();
  });
});

describe('numbers', () => {
  const metric = (unit: Metric['unit'], value: number | null) => metricValue({ unit, value } as Metric);
  it('EV14. a missing number is never a zero', () => {
    expect([metric('percent', null), metric('percent', 0), metric('ms', 2995), metric('usd', 0.00042), metric('tokens', 12345)]).toEqual(['Not measured', '0%', '3.0 s', '$0.00042', '12,345']);
  });
  it('EV15. every measure of a run has a definition', () => {
    for (const m of (overview.run as Run).metrics) expect(m.definition.length, m.key).toBeGreaterThan(10);
  });
});
