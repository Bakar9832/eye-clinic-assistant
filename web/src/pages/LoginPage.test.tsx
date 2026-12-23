import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DEMO, mockApi, renderApp } from '../test/render';

/** A fake API whose GET /me answers according to whether login has happened. */
type Answer = { status?: number; body?: unknown };
function loginApi(answers: { login?: Answer; setPassword?: Answer } = {}) {
  let loggedIn = false;
  const succeed =
    (answer: Answer = { body: { loggedIn: true } }) =>
    () => {
      if ((answer.status ?? 200) === 200) loggedIn = true;
      return answer;
    };
  const api = mockApi({
    'GET /me': () => (loggedIn ? { body: DEMO } : { status: 401, body: { error: 'UNAUTHENTICATED', reasons: [] } }),
    'POST /auth/login': succeed(answers.login),
    'POST /auth/request-code': { status: 202, body: { message: 'sent' } },
    'POST /auth/set-password': succeed(answers.setPassword),
    'POST /chat': { body: { conversationId: 'c', reply: 'Hi', cards: [] } },
  });
  return api;
}

/** The login card (the header has its own "Log in" link). */
const card = () => screen.getByRole('heading', { level: 1 }).parentElement!;

/** Types a chat message once the box is ready (it is disabled until the login check answers). */
async function say(text: string) {
  await waitFor(() => expect(screen.getByLabelText('Message')).toBeEnabled());
  await userEvent.type(screen.getByLabelText('Message'), `${text}{Enter}`);
}

describe('logging in', () => {
  it('W5. email and password, then logged in', async () => {
    const api = loginApi();
    renderApp('/login');

    await userEvent.type(screen.getByLabelText('Email'), 'demo.patient@example.com');
    await userEvent.type(screen.getByLabelText('Password'), 'my-password-1');
    await userEvent.click(within(card()).getByRole('button', { name: 'Log in' }));

    expect(await screen.findByRole('button', { name: 'Log out' })).toBeInTheDocument();
    expect(api.calls.find((c) => c.path === '/auth/login')?.body).toEqual({ email: 'demo.patient@example.com', password: 'my-password-1' });
  });

  describe('W5d. a guest who logs in from the chat', () => {
    const start = '2030-01-07T05:00:00.000Z';
    const slots = { type: 'slot_choices', typeCode: 'FOLLOW_UP', typeName: 'Follow-up visit', slots: [{ start, doctorId: 'doc-ayesha', doctor: 'Dr Ayesha' }] };

    /** Chats as a guest, then logs in through the link the test picks. */
    async function chatThenLogIn(claim: Answer, openLogin: () => HTMLElement) {
      const api = loginApi();
      api.routes['POST /chat'] = { body: { conversationId: 'g1', reply: 'Two times are free.', cards: [slots, { type: 'login_prompt' }] } };
      api.routes['POST /chat/g1/claim'] = claim;
      renderApp('/assistant');
      await say('When is Dr Ayesha free?');
      await screen.findByText('Two times are free.');
      await userEvent.click(openLogin());
      await userEvent.type(screen.getByLabelText('Email'), 'demo.patient@example.com');
      await userEvent.type(screen.getByLabelText('Password'), 'my-password-1');
      await userEvent.click(within(card()).getByRole('button', { name: 'Log in' }));
      return api;
    }
    const inCard = () => within(screen.getByRole('region', { name: 'Log in to continue' })).getByRole('link', { name: 'Log in' });
    const inHeader = () => within(screen.getByRole('banner')).getByRole('link', { name: 'Log in' });
    const history = {
      body: [
        { role: 'user', text: 'When is Dr Ayesha free?', cards: [], at: start },
        { role: 'assistant', text: 'Two times are free.', cards: [slots, { type: 'login_prompt' }], at: start },
      ],
    };

    it.each([['the login card', inCard], ['the header', inHeader]])('carries on in the same chat, from %s', async (_name, link) => {
      const api = await chatThenLogIn(history, link);
      expect(await screen.findByText('When is Dr Ayesha free?')).toBeInTheDocument();
      expect(screen.queryByRole('region', { name: 'Log in to continue' })).toBeNull();
      // The free times now book instead of leading to a login.
      expect(within(screen.getByRole('region', { name: 'Free times' })).getByRole('button')).toBeEnabled();

      await say('The first one');
      expect(api.calls.filter((c) => c.path === '/chat').at(-1)?.body).toMatchObject({ message: 'The first one', conversationId: 'g1' });
      expect(api.calls.filter((c) => c.path.endsWith('/claim'))).toHaveLength(1);
    });

    it('starts a new chat if the old one may not be carried over', async () => {
      const api = await chatThenLogIn({ status: 404, body: { error: 'NOT_FOUND', reasons: [] } }, inCard);
      expect(await screen.findByText('How can we help?')).toBeInTheDocument();
      await say('Hello');
      expect(api.calls.filter((c) => c.path === '/chat').at(-1)?.body).not.toHaveProperty('conversationId');
    });

    it('a login from another page never asks for a guest chat', async () => {
      sessionStorage.setItem('conversation:anonymous', 'g1');
      const api = loginApi();
      renderApp('/login');
      await userEvent.type(screen.getByLabelText('Email'), 'demo.patient@example.com');
      await userEvent.type(screen.getByLabelText('Password'), 'my-password-1');
      await userEvent.click(within(card()).getByRole('button', { name: 'Log in' }));
      await screen.findByRole('button', { name: 'Log out' });
      expect(api.calls.some((c) => c.path.endsWith('/claim'))).toBe(false);
    });
  });

  it("W5b. a wrong password shows the API's message", async () => {
    loginApi({
      login: { status: 401, body: { error: 'INVALID_LOGIN', reasons: [{ code: 'INVALID_LOGIN', message: 'Email or password is incorrect.' }] } },
    });
    renderApp('/login');
    await userEvent.type(screen.getByLabelText('Email'), 'demo.patient@example.com');
    await userEvent.type(screen.getByLabelText('Password'), 'wrong-password');
    await userEvent.click(within(card()).getByRole('button', { name: 'Log in' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Email or password is incorrect.');
  });

  it('W5c. too many failed logins are explained', async () => {
    loginApi({ login: { status: 429, body: { error: 'RATE_LIMITED', reasons: [] } } });
    renderApp('/login');
    await userEvent.type(screen.getByLabelText('Email'), 'demo.patient@example.com');
    await userEvent.type(screen.getByLabelText('Password'), 'whatever-1');
    await userEvent.click(within(card()).getByRole('button', { name: 'Log in' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('wait a few minutes');
  });

  it('W5d. create an account: email, then the code and a password, then logged in', async () => {
    const api = loginApi();
    renderApp('/login');

    await userEvent.click(screen.getByRole('button', { name: 'Create an account' }));
    await userEvent.type(screen.getByLabelText('Email'), 'new.person@example.com');
    await userEvent.click(screen.getByRole('button', { name: 'Email me a code' }));
    await userEvent.type(await screen.findByLabelText('Code'), '123456');
    await userEvent.type(screen.getByLabelText(/Choose a password/), 'a-new-password');
    await userEvent.type(screen.getByLabelText('Full name'), 'New Person');
    await userEvent.type(screen.getByLabelText('Date of birth'), '1992-03-04');
    await userEvent.click(within(card()).getByRole('button', { name: 'Create account' }));

    expect(await screen.findByRole('button', { name: 'Log out' })).toBeInTheDocument();
    expect(api.calls.find((c) => c.path === '/auth/request-code')?.body).toEqual({ email: 'new.person@example.com' });
    expect(api.calls.find((c) => c.path === '/auth/set-password')?.body).toEqual({
      email: 'new.person@example.com',
      code: '123456',
      password: 'a-new-password',
      fullName: 'New Person',
      dateOfBirth: '1992-03-04',
    });
  });

  it('W5e. forgot password uses the same code flow; a wrong code gets a friendly message', async () => {
    loginApi({ setPassword: { status: 401, body: { error: 'INVALID_CODE', reasons: [] } } });
    renderApp('/login');

    await userEvent.click(screen.getByRole('button', { name: 'Forgot password?' }));
    expect(screen.getByRole('heading', { name: 'Reset your password' })).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText('Email'), 'demo.patient@example.com');
    await userEvent.click(screen.getByRole('button', { name: 'Email me a code' }));
    await userEvent.type(await screen.findByLabelText('Code'), '000000');
    expect(screen.queryByLabelText('Full name')).not.toBeInTheDocument(); // a reset doesn't ask again
    await userEvent.type(screen.getByLabelText(/New password/), 'another-password');
    await userEvent.click(screen.getByRole('button', { name: 'Save new password' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('wrong or has expired');
  });

  it('W5f. a new password must be at least 8 characters before it is sent', async () => {
    const api = loginApi();
    renderApp('/login');
    await userEvent.click(screen.getByRole('button', { name: 'Create an account' }));
    await userEvent.type(screen.getByLabelText('Email'), 'new.person@example.com');
    await userEvent.click(screen.getByRole('button', { name: 'Email me a code' }));
    await userEvent.type(await screen.findByLabelText('Code'), '123456');
    await userEvent.type(screen.getByLabelText(/Choose a password/), 'short');
    await userEvent.type(screen.getByLabelText('Full name'), 'New Person');
    await userEvent.type(screen.getByLabelText('Date of birth'), '1992-03-04');
    await userEvent.click(within(card()).getByRole('button', { name: 'Create account' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('at least 8 characters');
    expect(api.calls.some((c) => c.path === '/auth/set-password')).toBe(false);
  });

});

describe('W8. logging out', () => {
  it('shows "Log in" at once, without a reload, and forgets personal data', async () => {
    let loggedIn = true;
    const api = mockApi({
      'GET /me': () => (loggedIn ? { body: DEMO } : { status: 401, body: { error: 'UNAUTHENTICATED', reasons: [] } }),
      'POST /auth/logout': () => ((loggedIn = false), { status: 204 }),
      'GET /me/appointments': { body: [] },
    });
    renderApp('/my');

    await userEvent.click(await screen.findByRole('button', { name: 'Log out' }));

    expect((await screen.findAllByRole('link', { name: 'Log in' })).length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: 'Log out' })).not.toBeInTheDocument();
    expect(screen.queryByText(DEMO.email)).not.toBeInTheDocument();
    expect(api.calls.some((c) => c.path === '/auth/logout')).toBe(true);
  });

  it('still logs out in this browser when the request fails', async () => {
    mockApi({
      'GET /me': { body: DEMO },
      'POST /auth/logout': { status: 503, body: { error: 'HTTP_503', reasons: [] } },
    });
    renderApp('/assistant');

    await userEvent.click(await screen.findByRole('button', { name: 'Log out' }));

    expect((await screen.findAllByRole('link', { name: 'Log in' })).length).toBeGreaterThan(0);
  });
});

describe('W7. finding your details', () => {
  const INCOMPLETE = { ...DEMO, fullName: null, hasDateOfBirth: false, profileComplete: false };

  it('the header has a visible "Your details" link to the profile', async () => {
    mockApi({ 'GET /me': { body: DEMO } });
    renderApp('/assistant');
    expect(await screen.findByRole('link', { name: 'Your details' })).toHaveAttribute('href', '/profile');
  });

  it('an incomplete profile shows a banner on every page, linking to the profile and back', async () => {
    const api = mockApi({
      'GET /me': () => ({ body: api.calls.some((c) => c.method === 'PATCH') ? DEMO : INCOMPLETE }),
      'PATCH /me': { body: DEMO },
      'GET /me/appointments': { body: [] },
    });
    renderApp('/my');

    const link = await screen.findByRole('link', { name: /Complete your details/ });
    expect(screen.getByRole('status')).toHaveTextContent('Add your name and date of birth');
    await userEvent.click(link);

    await userEvent.type(await screen.findByLabelText('Full name'), 'Demo Patient');
    await userEvent.type(screen.getByLabelText('Date of birth'), '1990-01-15');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));

    expect(await screen.findByRole('heading', { name: /appointments/i })).toBeInTheDocument(); // back on /my
    expect(screen.queryByRole('link', { name: /Complete your details/ })).not.toBeInTheDocument();
  });

  it('a complete profile shows no banner', async () => {
    mockApi({ 'GET /me': { body: DEMO } });
    renderApp('/assistant');
    await screen.findByRole('link', { name: 'Your details' });
    expect(screen.queryByRole('link', { name: /Complete your details/ })).not.toBeInTheDocument();
  });
});

describe('W4. the time-zone choice', () => {
  it('is remembered in this browser and saved to the profile when logged in', async () => {
    const api = mockApi({ 'GET /me': { body: DEMO }, 'PATCH /me': { body: { ...DEMO, timezone: 'Europe/London' } } });
    renderApp('/profile');

    const select = (await screen.findAllByLabelText('Your time zone'))[0];
    await userEvent.selectOptions(select, 'Europe/London');

    expect(localStorage.getItem('viewerZone')).toBe('Europe/London');
    expect(api.calls.find((c) => c.method === 'PATCH' && c.path === '/me')?.body).toEqual({ timezone: 'Europe/London' });
  });

  it('logged out, it is only remembered in the browser', async () => {
    const api = mockApi({});
    renderApp('/assistant');

    await userEvent.selectOptions(await screen.findByLabelText('Your time zone'), 'Europe/London');

    expect(localStorage.getItem('viewerZone')).toBe('Europe/London');
    expect(api.calls.some((c) => c.method === 'PATCH')).toBe(false);
  });

  it("a logged-in patient's saved zone follows them to a new browser", async () => {
    mockApi({ 'GET /me': { body: { ...DEMO, timezone: 'Pacific/Auckland' } } });
    renderApp('/assistant');
    expect(await screen.findByDisplayValue(/Auckland/)).toBeInTheDocument();
  });
});
