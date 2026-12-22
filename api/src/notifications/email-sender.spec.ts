import { ConsoleEmailSender, SmtpEmailSender, emailSenderFromEnv, hideLinkSecrets, isReservedAddress } from './email-sender.js';

describe('choosing the email sender from .env', () => {
  it('no SMTP_HOST: the console, as in development', () => {
    expect(emailSenderFromEnv({})).toBeInstanceOf(ConsoleEmailSender);
  });

  it('SMTP_HOST set (e.g. Mailpit on localhost:1025): SMTP', () => {
    expect(emailSenderFromEnv({ SMTP_HOST: 'localhost', SMTP_PORT: '1025' })).toBeInstanceOf(SmtpEmailSender);
  });

  it('SMTP sends from EMAIL_FROM, as plain text', async () => {
    const sendMail = vi.fn().mockResolvedValue({});
    const sender = new SmtpEmailSender({ sendMail }, 'Demo Eye Clinic <clinic@example.com>');

    await sender.send({ to: 'someone@clinic-mail.pk', subject: 'Hi', text: 'Body' });

    expect(sendMail).toHaveBeenCalledWith({
      from: 'Demo Eye Clinic <clinic@example.com>',
      to: 'someone@clinic-mail.pk',
      subject: 'Hi',
      text: 'Body',
    });
  });
});

describe('reserved test addresses', () => {
  it.each([
    ['hina.malik@example.com', true],
    ['A@EXAMPLE.ORG', true],
    ['a@mail.example.com', true],
    ['reception@clinic.example', true],
    ['a@b.test', true],
    ['a@b.invalid', true],
    ['a@myexample.com', false],
    ['a@example.com.pk', false],
    ['a@test.com', false],
    ['demo@mail.co', false],
  ])('%s: reserved is %s', (email, reserved) => {
    expect(isReservedAddress(email)).toBe(reserved);
  });

  it('are never handed to the mail server; the log names neither the address nor the content', async () => {
    const sendMail = vi.fn();
    const sender = new SmtpEmailSender({ sendMail }, 'Clinic <clinic@clinic-mail.pk>');
    const log = vi.spyOn((sender as unknown as { logger: { log: (m: string) => void } }).logger, 'log').mockImplementation(() => {});
    await sender.send({ to: 'hina.malik@example.com', subject: 'Your care plan', text: 'https://x.example/plan#secret.token' });
    expect(sendMail).not.toHaveBeenCalled();
    expect(log.mock.calls).toEqual([['Skipped an email to a reserved test address.']]);
  });
});

describe('the console sender (development)', () => {
  it("hides a care plan link's token, keeps the rest of the email", () => {
    const text = 'Open it here: http://localhost:5173/plan#eyJwIjoiYWJjIn0.c2lnbmF0dXJl\n\nCall 0300 1234567.';
    expect(hideLinkSecrets(text)).toBe('Open it here: http://localhost:5173/plan#(hidden)\n\nCall 0300 1234567.');
  });

  it('leaves login codes and links without a # alone', () => {
    const text = 'Your code is 123456. Visit https://clinic.example/book for more.';
    expect(hideLinkSecrets(text)).toBe(text);
  });

  it('never writes the token to the log', async () => {
    const sender = new ConsoleEmailSender();
    const log = vi.spyOn((sender as unknown as { logger: { log: (m: string) => void } }).logger, 'log').mockImplementation(() => {});
    await sender.send({ to: 'a@example.com', subject: 'Plan', text: 'https://x.example/plan#secret.token' });
    expect(log.mock.calls[0][0]).not.toContain('secret.token');
  });
});
