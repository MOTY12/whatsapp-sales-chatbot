import { canonicalWebsiteUrl, isPublicAddress } from './website-url-policy';

describe('website URL policy', () => {
  it('canonicalizes HTTPS URL and removes query/fragment by default', () => {
    expect(
      canonicalWebsiteUrl('https://EXAMPLE.com/products?sort=1#details').href,
    ).toBe('https://example.com/products');
  });

  it.each([
    'http://example.com/',
    'https://user:secret@example.com/',
    'https://localhost/',
    'https://127.0.0.1/',
    'https://10.2.3.4/',
    'https://169.254.169.254/latest/meta-data/',
    'https://example.com:8443/',
    'https://example.com/a/%2e%2e/private',
    'https://example.com/a/%252e%252e/private',
  ])('rejects unsafe URL %s', (url) => {
    expect(() => canonicalWebsiteUrl(url)).toThrow();
  });

  it('rejects prohibited mapped and reserved addresses', () => {
    expect(isPublicAddress('127.0.0.1')).toBe(false);
    expect(isPublicAddress('::1')).toBe(false);
    expect(isPublicAddress('::ffff:127.0.0.1')).toBe(false);
    expect(isPublicAddress('2001:db8::1')).toBe(false);
    expect(isPublicAddress('8.8.8.8')).toBe(true);
  });
});
