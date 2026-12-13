// Starts the real app for HTTP tests, with four things swapped: the test database, a
// clock the test controls, an inbox that captures emails, and a fake agent in place of
// the Python service. The app listens on a real port so MCP clients can connect.

import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { seedClinic } from '../prisma/clinic-data.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { AddressInfo } from 'node:net';
import { AppModule } from '../src/app.module.js';
import { hashPassword } from '../src/auth/password.js';
import { AgentClient, type AgentTurnRequest, type AgentTurnResponse } from '../src/chat/agent-client.js';
import { Clock } from '../src/clock.js';
import { PrismaClient } from '../src/generated/prisma/client.js';
import { EmailSender, type Email } from '../src/notifications/email-sender.js';
import { testPrisma } from '../src/testing-db.js';
import { SpeechToTextProvider, speechToTextFromEnv, type AudioInput } from '../src/voice/speech-to-text.js';

export const ZONE = 'Asia/Karachi';

// No background jobs during tests: they call runOnce themselves.
process.env.NOTIFICATIONS_EVERY_SECONDS = '0';
process.env.RETENTION_EVERY_HOURS = '0';

export class FakeClock extends Clock {
  constructor(private current: Date) {
    super();
  }
  now() {
    return new Date(this.current);
  }
  set(date: Date) {
    this.current = new Date(date);
  }
  advanceMinutes(minutes: number) {
    this.current = new Date(this.current.getTime() + minutes * 60_000);
  }
}

export class FakeInbox extends EmailSender {
  sent: Email[] = [];
  async send(email: Email) {
    this.sent.push(email);
  }
  /** The 6-digit code in the latest email to this address. */
  lastCode(to: string): string {
    const email = this.sent.filter((e) => e.to === to).at(-1);
    const code = email?.text.match(/\b(\d{6})\b/)?.[1];
    if (!code) throw new Error(`No login code was emailed to ${to}`);
    return code;
  }
}

/** Stands in for the Python agent: records each turn and answers with `respond`. */
export class FakeAgent extends AgentClient {
  turns: AgentTurnRequest[] = [];
  respond: (request: AgentTurnRequest) => Promise<AgentTurnResponse> = async () => ({ reply: 'OK', cards: [] });

  async turn(request: AgentTurnRequest) {
    this.turns.push(request);
    return this.respond(request);
  }

  /** Health pings received, and whether the next ones are answered in time. */
  healthChecks = 0;
  healthy = true;
  async warm() {
    this.healthChecks++;
    return this.healthy;
  }

  /** The agent token the API minted for the latest turn. */
  get lastToken() {
    const token = this.turns.at(-1)?.agentToken;
    if (!token) throw new Error('No chat turn has reached the agent yet');
    return token;
  }
}

/** Stands in for Groq: records what it was sent and answers with `respond`. No network. */
export class FakeSpeechToText extends SpeechToTextProvider {
  calls: AudioInput[] = [];
  respond: (audio: AudioInput) => Promise<{ text: string }> = async () => ({ text: 'Book me an eye test on Friday.' });

  async transcribe(audio: AudioInput) {
    this.calls.push(audio);
    return this.respond(audio);
  }
}

export interface TestApp {
  app: INestApplication;
  prisma: PrismaClient;
  clock: FakeClock;
  inbox: FakeInbox;
  agent: FakeAgent;
  speech: FakeSpeechToText;
  /** e.g. http://127.0.0.1:53211 */
  baseUrl: string;
  /** A fresh client with no cookies. */
  http: () => ReturnType<typeof request>;
  /** A client that keeps cookies between requests, like a browser. */
  browser: () => ReturnType<typeof request.agent>;
  reset: () => Promise<Awaited<ReturnType<typeof seedClinic>>>;
}

/** Tests start on 1 Jan 2030; the bookable test days are after that. */
const START = new Date('2030-01-01T05:00:00Z');

/**
 * `prisma`: a client of your own, e.g. one that logs its queries.
 * `realSpeechToText`: use Groq for real (the one voice test that needs it); otherwise a fake.
 */
export async function createTestApp(
  prisma: PrismaClient = testPrisma(),
  options: { realSpeechToText?: boolean } = {},
): Promise<TestApp> {
  const clock = new FakeClock(START);
  const inbox = new FakeInbox();
  const agent = new FakeAgent();
  const speech = new FakeSpeechToText();

  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(PrismaClient)
    .useValue(prisma)
    .overrideProvider(Clock)
    .useValue(clock)
    .overrideProvider(EmailSender)
    .useValue(inbox)
    .overrideProvider(AgentClient)
    .useValue(agent)
    .overrideProvider(SpeechToTextProvider)
    .useValue(options.realSpeechToText ? speechToTextFromEnv() : speech)
    .compile();
  const app = moduleRef.createNestApplication();
  await app.listen(0, '127.0.0.1');
  const { port } = app.getHttpServer().address() as AddressInfo;

  return {
    app,
    prisma,
    clock,
    inbox,
    agent,
    speech,
    baseUrl: `http://127.0.0.1:${port}`,
    http: () => request(app.getHttpServer()),
    browser: () => request.agent(app.getHttpServer()),
    reset: async () => {
      inbox.sent = [];
      agent.turns = [];
      agent.healthChecks = 0;
      agent.healthy = true;
      agent.respond = async () => ({ reply: 'OK', cards: [] });
      speech.calls = [];
      speech.respond = async () => ({ text: 'Book me an eye test on Friday.' });
      clock.set(START);
      return seedClinic(prisma, ZONE);
    },
  };
}

/** The password every test account gets. */
export const TEST_PASSWORD = 'test-password-123';

/**
 * Logs a staff member in through the staff door and returns a browser holding the staff
 * cookie. Seeded staff have no password, so the first login gives them TEST_PASSWORD.
 */
export async function staffLogin(t: Pick<TestApp, 'browser' | 'prisma'>, email: string) {
  const staff = await t.prisma.staffUser.findUniqueOrThrow({ where: { email } });
  if (!staff.passwordHash) {
    await t.prisma.staffUser.update({ where: { id: staff.id }, data: { passwordHash: await hashPassword(TEST_PASSWORD) } });
  }
  const browser = t.browser();
  await browser.post('/staff/auth/login').send({ email, password: TEST_PASSWORD }).expect(200);
  return browser;
}

/**
 * Logs a patient in through the real flows and returns a browser holding the session cookie:
 * email + password if they have one, otherwise sign-up (emailed code, then TEST_PASSWORD).
 */
export async function login(t: Pick<TestApp, 'browser' | 'inbox' | 'prisma'>, email: string) {
  const normalised = email.trim().toLowerCase();
  const browser = t.browser();
  const patient = await t.prisma.patient.findUnique({ where: { email: normalised } });
  if (patient?.passwordHash) {
    await browser.post('/auth/login').send({ email, password: TEST_PASSWORD }).expect(200);
  } else {
    await signUp(t, browser, email);
  }
  return browser;
}

/**
 * Reception checks the patient in (the real route), as happens before every exam: the
 * doctor's outcome completes only a checked-in visit. The clock must be on the visit's day.
 */
export async function checkIn(t: Pick<TestApp, 'browser' | 'prisma'>, appointmentId: string) {
  const desk = await staffLogin(t, 'reception@clinic.example');
  await desk.post(`/staff/appointments/${appointmentId}/check-in`).send({}).expect(200);
}

/** Sign-up (or reset) through the emailed code; returns the set-password response. */
export async function signUp(
  t: Pick<TestApp, 'inbox'>,
  browser: ReturnType<typeof request.agent>,
  email: string,
  password = TEST_PASSWORD,
) {
  await browser.post('/auth/request-code').send({ email }).expect(202);
  const code = t.inbox.lastCode(email.trim().toLowerCase());
  return browser.post('/auth/set-password').send({ email, code, password }).expect(200);
}

/** An MCP client that connects the way the Python agent will: agent token in the header. */
export async function mcpClient(t: Pick<TestApp, 'baseUrl'>, agentToken: string) {
  const client = new Client({ name: 'test-agent', version: '1.0.0' });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${t.baseUrl}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${agentToken}` } },
    }),
  );
  return client;
}

/** Sends one chat message from this browser and returns the agent token the API minted for it. */
export async function agentTokenFor(t: TestApp, browser: ReturnType<typeof request.agent>, viewerTimezone?: string) {
  await browser.post('/chat').send({ message: 'Hello', ...(viewerTimezone ? { viewerTimezone } : {}) }).expect(200);
  return t.agent.lastToken;
}

/** A tool's answer for the model, parsed from its text content. */
export function toolData(result: unknown): Record<string, unknown> {
  const content = (result as { content: { type: string; text: string }[] }).content;
  return JSON.parse(content[0].text) as Record<string, unknown>;
}
