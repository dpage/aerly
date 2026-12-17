import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';

import { HELP_PAGES, contextToPageId } from './HelpContent';
import { PLAN_TYPES, planTypeLabel } from '../../lib/trip-format';

describe('HelpContent', () => {
  it('exposes the topics in nav order', () => {
    expect(HELP_PAGES.map((p) => p.id)).toEqual([
      'overview',
      'trips',
      'plans',
      'tracker',
      'explore',
      'sharing',
      'alerts',
      'account',
      'install',
    ]);
    for (const p of HELP_PAGES) {
      expect(p.label).toBeTruthy();
      expect(p.Icon).toBeTruthy();
    }
  });

  it('renders every page body (exercises the content primitives)', () => {
    for (const p of HELP_PAGES) {
      const { unmount } = render(<div>{p.body}</div>);
      unmount();
    }
  });

  it('the sharing page explains the three roles, per-plan privacy and passengers', () => {
    const sharing = HELP_PAGES.find((p) => p.id === 'sharing')!;
    render(<div>{sharing.body}</div>);
    expect(screen.getByText('Owner')).toBeInTheDocument();
    expect(screen.getByText('Editor')).toBeInTheDocument();
    expect(screen.getByText('Viewer')).toBeInTheDocument();
    expect(screen.getByText(/Who can see this plan/i)).toBeInTheDocument();
    expect(screen.getByText('Passengers')).toBeInTheDocument();
    // The HelpTip callout renders.
    expect(screen.getByText('Tip:')).toBeInTheDocument();
  });

  it('the alerts page covers the inbox, preferences, push and reminders', () => {
    const alerts = HELP_PAGES.find((p) => p.id === 'alerts')!;
    render(<div>{alerts.body}</div>);
    expect(screen.getByText('Alerts inbox')).toBeInTheDocument();
    expect(screen.getByText('Alert preferences')).toBeInTheDocument();
    expect(screen.getByText('Notify me of changes')).toBeInTheDocument();
    expect(screen.getByText('Push notifications')).toBeInTheDocument();
    expect(screen.getByText('Reminders')).toBeInTheDocument();
    // A first gate is announced as assigned, not as a change, and each gate
    // alert says which end it is about.
    expect(
      screen.getByText(
        /a departure or arrival gate being assigned or changed \(each alert says which gate\)/,
      ),
    ).toBeInTheDocument();
  });

  it('the explore page covers searching, results and adding to a trip', () => {
    const explore = HELP_PAGES.find((p) => p.id === 'explore')!;
    render(<div>{explore.body}</div>);
    expect(screen.getByText('Categories')).toBeInTheDocument();
    expect(screen.getByText('Radius')).toBeInTheDocument();
    expect(screen.getByText('Search by interest')).toBeInTheDocument();
    expect(screen.getByText('Add to trip')).toBeInTheDocument();
  });

  // The plan-type list is the one part of the help that goes stale silently: a
  // new type ships and nothing forces the help to mention it. The Record in
  // HelpContent makes that a compile error; this makes it a test failure too,
  // and checks the names shown match what the rest of the app calls them.
  it('the plans page documents every plan type, by its real label', () => {
    const plans = HELP_PAGES.find((p) => p.id === 'plans')!;
    render(<div>{plans.body}</div>);
    expect(PLAN_TYPES.length).toBeGreaterThan(0);
    for (const type of PLAN_TYPES) {
      expect(screen.getByText(planTypeLabel(type))).toBeInTheDocument();
    }
  });

  it('the install page covers iPhone, Android and desktop', () => {
    const install = HELP_PAGES.find((p) => p.id === 'install')!;
    render(<div>{install.body}</div>);
    expect(screen.getByText('Add to Home Screen (Safari)')).toBeInTheDocument();
    expect(screen.getByText('Android')).toBeInTheDocument();
    expect(screen.getByText('Desktop')).toBeInTheDocument();
  });

  it('the account page covers travel history, home address and calendar feeds', () => {
    const account = HELP_PAGES.find((p) => p.id === 'account')!;
    render(<div>{account.body}</div>);
    expect(screen.getByText('Travel history')).toBeInTheDocument();
    expect(screen.getByText('Days per country')).toBeInTheDocument();
    expect(screen.getByText(/neither is legal or tax advice/)).toBeInTheDocument();
    expect(screen.getByText('Home address')).toBeInTheDocument();
    expect(screen.getByText('Subscribe to calendar')).toBeInTheDocument();
  });

  it('the sharing page also explains adding friends', () => {
    const sharing = HELP_PAGES.find((p) => p.id === 'sharing')!;
    render(<div>{sharing.body}</div>);
    expect(screen.getByText('Add a friend')).toBeInTheDocument();
    expect(screen.getByText('Unfriend')).toBeInTheDocument();
  });

  it('maps context hints to topic pages, defaulting to the overview', () => {
    expect(contextToPageId('sharing')).toBe('sharing');
    expect(contextToPageId('privacy')).toBe('sharing');
    expect(contextToPageId('trip')).toBe('plans');
    expect(contextToPageId('plans')).toBe('plans');
    expect(contextToPageId('tracker')).toBe('tracker');
    expect(contextToPageId('map')).toBe('tracker');
    expect(contextToPageId('trips')).toBe('trips');
    expect(contextToPageId('overview')).toBe('overview');
    expect(contextToPageId('something-else')).toBe('overview');
    expect(contextToPageId(null)).toBe('overview');
    expect(contextToPageId(undefined)).toBe('overview');
  });
});
