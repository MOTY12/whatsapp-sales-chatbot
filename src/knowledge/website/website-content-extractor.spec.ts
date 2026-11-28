import {
  extractWebsiteContent,
  parseRobots,
  parseSitemapXml,
  robotsAllows,
} from './website-content-extractor';

describe('website content processing', () => {
  it('extracts visible business copy and links while excluding executable and hidden content', async () => {
    const result = await extractWebsiteContent(
      '<html><head><title>Store</title><script>secret()</script></head><body><nav>Menu</nav><main><h1>Our store</h1><p>We deliver nationwide.</p><form><input value="private"></form><div style="display:none">hidden</div><a href="/shipping">Shipping policy</a></main></body></html>',
    );
    expect(result.title).toBe('Store');
    expect(result.text).toContain('We deliver nationwide.');
    expect(result.text).not.toMatch(/secret|private|hidden|Menu/);
    expect(result.links).toEqual(['/shipping']);
  });

  it('uses the longest robots rule and reads crawl delay and sitemap declarations', () => {
    const rules = parseRobots(
      'User-agent: *\nDisallow: /private\nAllow: /private/public\nCrawl-delay: 2\nSitemap: https://example.com/sitemap.xml',
      '/',
    );
    expect(robotsAllows(rules.rules, '/private/account')).toBe(false);
    expect(robotsAllows(rules.rules, '/private/public/info')).toBe(true);
    expect(rules.crawlDelayMs).toBe(2000);
    expect(rules.sitemaps).toEqual(['https://example.com/sitemap.xml']);
  });

  it('applies wildcard and Kleva-specific robots groups conservatively', () => {
    const rules = parseRobots(
      'User-agent: *\nDisallow: /private\n\nUser-agent: KlevaCrawler\nDisallow: /offers\nCrawl-delay: 3',
      '/',
    );
    expect(robotsAllows(rules.rules, '/private/prices')).toBe(false);
    expect(robotsAllows(rules.rules, '/offers/current')).toBe(false);
    expect(rules.crawlDelayMs).toBe(3000);
  });

  it('parses bounded sitemap entries and rejects entity expansion payloads', () => {
    expect(
      parseSitemapXml(
        '<urlset><url><loc>https://example.com/page?a=1&amp;b=2</loc></url></urlset>',
      ).locations,
    ).toEqual(['https://example.com/page?a=1&b=2']);
    expect(() =>
      parseSitemapXml(
        '<!DOCTYPE x [<!ENTITY x SYSTEM "file:///etc/passwd">]><urlset/>',
      ),
    ).toThrow('SITEMAP_XML_UNSAFE');
  });
});
