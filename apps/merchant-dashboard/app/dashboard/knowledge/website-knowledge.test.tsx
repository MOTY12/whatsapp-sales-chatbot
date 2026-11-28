import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WebsiteKnowledge } from './website-knowledge';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('WebsiteKnowledge', () => {
  it('registers a source and queues discovery without claiming that pages were imported', async () => {
    let status = 'PENDING_VERIFICATION';
    const source = {
      id: 'source-1',
      display_name: 'Main shop',
      origin: 'https://shop.example.test',
      verification_method: 'DNS_TXT',
      verified_at: null,
      authorized_at: null,
      authorization_version: 0,
      last_crawl_at: null,
      last_successful_refresh_at: null,
      page_count: 0,
      published_count: 0,
      created_at: new Date().toISOString(),
    };
    const fetch = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = String(input);
        if (init?.method === 'POST' && path.endsWith('/crawl'))
          return new Response(JSON.stringify({ id: 'run-1' }), {
            status: 202,
            headers: { 'Content-Type': 'application/json' },
          });
        if (init?.method === 'POST' && path.endsWith('/verify')) {
          status = 'VERIFIED';
          return new Response(JSON.stringify({ status }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (init?.method === 'POST' && path.endsWith('/authorize')) {
          status = 'AUTHORIZED';
          return new Response(JSON.stringify({ status }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (init?.method === 'POST')
          return new Response(
            JSON.stringify({
              ...source,
              verification: {
                type: 'TXT',
                name: '_kleva-verification.shop.example.test',
                value: `kleva-verification=${'x'.repeat(43)}`,
              },
            }),
            { status: 201, headers: { 'Content-Type': 'application/json' } },
          );
        return new Response(JSON.stringify([{ ...source, status }]), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      },
    );
    vi.stubGlobal('fetch', fetch);
    render(<WebsiteKnowledge businessId="business-1" />);

    fireEvent.change(screen.getByLabelText('Website name'), {
      target: { value: 'Main shop' },
    });
    fireEvent.change(screen.getByLabelText('HTTPS website origin'), {
      target: { value: 'https://shop.example.test' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Add website' }));

    expect(await screen.findByText(/Place this exact challenge/)).toBeTruthy();
    fireEvent.click(
      screen.getByRole('button', { name: 'Verify website control' }),
    );
    expect(
      await screen.findByText(/Review the processing authorization/),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(
      screen.getByRole('button', { name: 'Authorize content ingestion' }),
    );
    expect(
      await screen.findByRole('heading', { name: 'Discover and review pages' }),
    ).toBeTruthy();
    fireEvent.change(
      screen.getByLabelText('Starting page URLs, one per line'),
      {
        target: { value: 'https://shop.example.test/about' },
      },
    );
    fireEvent.click(screen.getByRole('button', { name: 'Discover pages' }));
    expect(
      await screen.findByText(/Discovered pages are not imported/),
    ).toBeTruthy();
    const crawl = fetch.mock.calls.find(([url]) =>
      String(url).endsWith('/crawl'),
    );
    expect(JSON.parse(crawl?.[1]?.body as string)).toMatchObject({
      urls: ['https://shop.example.test/about'],
      discoverSitemap: true,
      mode: 'DISCOVER',
    });
  });
});
