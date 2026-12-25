import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { DateTime } from 'luxon';
import { screen, within } from '@testing-library/react';
import { mockApi, renderApp } from '../test/render';
import { EVAL_CASES, LINKS, sampleVisit } from './front/samples';

/** An API that never answers: a free-tier server still waking up. */
const asleep = () => new Promise<never>(() => {});

describe('the front page', () => {
  it('FP1. draws at once while the API is still asleep, with the real care plan on a phone', async () => {
    mockApi({ 'GET /clinic': asleep, 'GET /me': asleep, 'GET /health/warm': asleep });
    renderApp('/');

    expect(screen.getByRole('heading', { level: 1, name: 'The front desk that remembers what the doctor said.' })).toBeInTheDocument();
    const phone = screen.getByRole('figure');
    expect(within(phone).getByRole('article', { name: 'Care plan' })).toBeInTheDocument();
    expect(within(phone).getByText('Lubricating eye drops, preservative-free')).toBeInTheDocument();
    // The sample ticket shows its time without the clinic's details from the API.
    expect(screen.getByRole('region', { name: 'Booking ticket' })).toHaveTextContent('10:30 AM');
  });

  it('FP1b. the sample visit is always a recent Tuesday morning, whatever day it is', () => {
    for (let i = 0; i < 14; i++) {
      const now = DateTime.fromISO('2027-01-01T20:00:00Z').plus({ days: i });
      const visit = sampleVisit(now);
      expect(visit.toFormat('cccc HH:mm')).toBe('Tuesday 10:30');
      expect(now.diff(visit, 'days').days).toBeGreaterThan(5);
      expect(now.diff(visit, 'days').days).toBeLessThan(14);
    }
  });

  it('FP2. the calls to action: try it yourself first, then the assistant, and the demo video in a new tab', () => {
    mockApi({});
    renderApp('/');
    const hero = screen.getByRole('region', { name: /front desk that remembers/ });
    expect(within(hero).getAllByRole('link').slice(0, 3).map((a) => a.getAttribute('href'))).toEqual(['/try', '/assistant', LINKS.video]);
    expect(within(hero).getByRole('link', { name: /Try it yourself/ })).toHaveClass('btn-primary');
    expect(within(hero).getByRole('link', { name: /Try the assistant/ })).toHaveAttribute('href', '/assistant');
    const video = within(hero).getByRole('link', { name: /Watch the demo/ });
    expect(video).toHaveAttribute('href', LINKS.video);
    expect(video).toHaveAttribute('target', '_blank');
  });

  it('FP3. the sections, in order', () => {
    mockApi({});
    renderApp('/');
    // Browsers hide inert samples from assistive technology; jsdom doesn't, so leave them out here.
    const outline = (level: number) => screen.getAllByRole('heading', { level }).filter((h) => !h.closest('[inert]')).map((h) => h.textContent);
    expect(outline(2)).toEqual([
      'One visit, start to finish',
      "The front desk's day",
      'Three people, three views',
      'The AI talks, the code decides',
      'About this project',
    ]);
    expect(outline(3)).toEqual(['Book', 'Visit', 'Care plan', 'Question later', 'Patient', 'Doctor', 'Front desk']);
  });

  it('FP4. says plainly it is a demonstration with made-up data, and links to the author', () => {
    mockApi({});
    renderApp('/');
    const about = screen.getByRole('region', { name: 'About this project' });
    expect(about).toHaveTextContent('Built by Muhammad Abu Bakar');
    expect(about).toHaveTextContent('not a medical product');
    expect(about).toHaveTextContent('Every patient, doctor and appointment here is made up.');
    expect(within(about).getByRole('link', { name: 'The code on GitHub' })).toHaveAttribute('href', LINKS.github);
    expect(within(about).getByRole('link', { name: 'Muhammad Abu Bakar on LinkedIn' })).toHaveAttribute('href', LINKS.linkedin);
  });

  it('FP5. the eval count on the page is the number of eval case files in the repo', () => {
    const files = readdirSync(resolve(process.cwd(), '..', 'api', 'evals', 'cases')).filter((f) => f.endsWith('.yaml'));
    expect(EVAL_CASES).toBe(files.length);
    mockApi({});
    renderApp('/');
    expect(screen.getByRole('region', { name: 'The AI talks, the code decides' })).toHaveTextContent(`${EVAL_CASES} scripted patient conversations`);
  });

  it('FP6. the samples are shown, not used: they sit in inert containers', () => {
    mockApi({});
    renderApp('/');
    expect(screen.getByRole('figure').querySelector('[inert]')).not.toBeNull();
    expect(screen.getByRole('region', { name: 'Booking ticket' }).closest('[inert]')).not.toBeNull();
  });

  it('FP7. the chat now lives at /assistant, and the app links there', async () => {
    mockApi({});
    renderApp('/assistant');
    expect(await screen.findByLabelText('Message')).toBeInTheDocument();
    for (const nav of screen.getAllByRole('navigation', { name: /Sections/ })) {
      expect(within(nav).getByRole('link', { name: 'Chat' })).toHaveAttribute('href', '/assistant');
    }
  });
});
