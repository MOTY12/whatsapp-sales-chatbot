type HtmlNode = {
  nodeName?: string;
  tagName?: string;
  value?: string;
  attrs?: Array<{ name: string; value: string }>;
  childNodes?: HtmlNode[];
};
const ignored = new Set([
  'script',
  'style',
  'noscript',
  'svg',
  'canvas',
  'iframe',
  'form',
  'input',
  'button',
  'nav',
  'footer',
  'header',
  'aside',
  'template',
  'select',
  'textarea',
]);

export type ExtractedWebsiteContent = {
  title: string;
  text: string;
  headings: string[];
  links: string[];
};

type Parse5 = { parse(html: string): HtmlNode };

// Nest compiles the backend as CommonJS, but parse5 is ESM-only. Preserve a
// native runtime import so the parser works in both the worker and test VM.
// eslint-disable-next-line @typescript-eslint/no-implied-eval
const importEsm = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Parse5>;

export async function extractWebsiteContent(
  html: string,
  maxCharacters = 500000,
): Promise<ExtractedWebsiteContent> {
  const parse5 = await importEsm('parse5');
  const root = parse5.parse(html);
  const headings: string[] = [];
  const links: string[] = [];
  const lines: string[] = [];
  const textOf = (node: HtmlNode, skip = false): string => {
    const tag = node.tagName?.toLowerCase();
    const attrs = new Map(
      (node.attrs ?? []).map(({ name, value }) => [name.toLowerCase(), value]),
    );
    const hidden =
      skip ||
      Boolean(tag && ignored.has(tag)) ||
      attrs.has('hidden') ||
      attrs.get('aria-hidden') === 'true' ||
      /display\s*:\s*none|visibility\s*:\s*hidden/i.test(
        attrs.get('style') ?? '',
      ) ||
      /cookie|banner|advert|tracking/i.test(
        `${attrs.get('id') ?? ''} ${attrs.get('class') ?? ''}`,
      );
    if (tag === 'a' && !hidden) {
      const href = attrs.get('href');
      if (href && links.length < 500) links.push(href);
    }
    const children = node.childNodes ?? [];
    const body =
      node.nodeName === '#text'
        ? (node.value ?? '')
        : children.map((child) => textOf(child, hidden)).join(' ');
    const directText = children
      .filter((child) => child.nodeName === '#text')
      .map((child) => child.value ?? '')
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim();
    const normalized = body.replace(/\s+/g, ' ').trim();
    if (
      !hidden &&
      normalized &&
      tag &&
      /^h[1-6]$/.test(tag) &&
      headings.length < 50
    )
      headings.push(normalized.slice(0, 300));
    if (
      !hidden &&
      normalized &&
      tag &&
      [
        'p',
        'li',
        'td',
        'th',
        'dt',
        'dd',
        'h1',
        'h2',
        'h3',
        'h4',
        'h5',
        'h6',
      ].includes(tag)
    )
      lines.push(normalized);
    else if (
      !hidden &&
      directText &&
      tag &&
      ['body', 'main', 'article', 'section', 'div', 'span', 'address'].includes(
        tag,
      )
    )
      lines.push(directText);
    return normalized;
  };
  textOf(root);
  const titleNode = findNode(
    root,
    (node) => node.tagName?.toLowerCase() === 'title',
  );
  const title = titleNode ? flattenText(titleNode).slice(0, 300) : '';
  const text = [...new Set(lines)].join('\n').slice(0, maxCharacters).trim();
  return { title, text, headings, links };
}

function findNode(
  root: HtmlNode,
  predicate: (node: HtmlNode) => boolean,
): HtmlNode | undefined {
  if (predicate(root)) return root;
  for (const child of root.childNodes ?? []) {
    const found = findNode(child, predicate);
    if (found) return found;
  }
  return undefined;
}

function flattenText(node: HtmlNode): string {
  return (
    node.nodeName === '#text'
      ? (node.value ?? '')
      : (node.childNodes ?? []).map(flattenText).join(' ')
  )
    .replace(/\s+/g, ' ')
    .trim();
}

export function parseRobots(
  text: string,
  path: string,
): {
  allowed: boolean;
  crawlDelayMs?: number;
  sitemaps: string[];
  rules: Array<{ type: 'allow' | 'disallow'; path: string }>;
} {
  type Rule = { type: 'allow' | 'disallow'; path: string };
  type Group = {
    agents: string[];
    rules: Rule[];
    crawlDelayMs?: number;
    hasDirectives: boolean;
  };
  const groups: Group[] = [];
  let group: Group = { agents: [], rules: [], hasDirectives: false };
  const sitemaps: string[] = [];
  for (const raw of text.slice(0, 512000).split(/\r?\n/)) {
    const line = raw.split('#', 1)[0].trim();
    if (!line) continue;
    const colon = line.indexOf(':');
    if (colon < 1) continue;
    const name = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();
    if (name === 'user-agent') {
      if (group.hasDirectives) {
        groups.push(group);
        group = { agents: [], rules: [], hasDirectives: false };
      }
      if (value) group.agents.push(value.toLowerCase());
    } else if (name === 'sitemap' && value && sitemaps.length < 20) {
      sitemaps.push(value);
    } else if (name === 'allow' || name === 'disallow') {
      group.hasDirectives = true;
      if (value) group.rules.push({ type: name, path: value });
    } else if (name === 'crawl-delay') {
      group.hasDirectives = true;
      const seconds = Number(value);
      if (Number.isFinite(seconds) && seconds >= 0 && seconds < 120)
        group.crawlDelayMs = Math.max(
          group.crawlDelayMs ?? 0,
          Math.ceil(seconds * 1000),
        );
    }
  }
  if (group.agents.length || group.hasDirectives) groups.push(group);
  const applicable = groups.filter((candidate) =>
    candidate.agents.some((agent) => agent === '*' || agent.includes('kleva')),
  );
  const selected = applicable.flatMap((candidate) => candidate.rules);
  const delays = applicable
    .map((candidate) => candidate.crawlDelayMs)
    .filter((delay): delay is number => delay !== undefined);
  const crawlDelayMs = delays.length ? Math.max(...delays) : undefined;
  const matched = selected
    .filter((rule) => path.startsWith(rule.path))
    .sort((a, b) => b.path.length - a.path.length)[0];
  return {
    allowed: matched?.type !== 'disallow',
    crawlDelayMs,
    sitemaps,
    rules: selected,
  };
}

export function robotsAllows(
  rules: Array<{ type: 'allow' | 'disallow'; path: string }>,
  path: string,
): boolean {
  const matched = rules
    .filter((rule) => {
      const terminal = rule.path.endsWith('$');
      const pattern = terminal ? rule.path.slice(0, -1) : rule.path;
      const expression = pattern
        .split('*')
        .map((piece) => piece.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
        .join('.*');
      const anchored = `^${expression}${terminal ? '$' : ''}`;
      try {
        return new RegExp(anchored).test(path);
      } catch {
        return false;
      }
    })
    .sort(
      (a, b) =>
        b.path.replace(/[*$]/g, '').length -
          a.path.replace(/[*$]/g, '').length ||
        Number(a.type === 'allow') - Number(b.type === 'allow'),
    )[0];
  return matched?.type !== 'disallow';
}

export function parseSitemapXml(
  xml: string,
  maxItems = 1000,
): { locations: string[]; isIndex: boolean } {
  if (xml.length > 5 * 1024 * 1024 || /<!DOCTYPE|<!ENTITY/i.test(xml))
    throw new Error('SITEMAP_XML_UNSAFE');
  const locations: string[] = [];
  const isIndex = /<\s*sitemapindex(?:\s|>)/i.test(xml);
  const tags = isIndex ? 'sitemap' : 'url';
  const block = new RegExp(
    `<\\s*${tags}\\b[^>]*>([\\s\\S]*?)<\\s*\\/${tags}\\s*>`,
    'gi',
  );
  for (const match of xml.matchAll(block)) {
    const loc = /<\s*loc\s*>([\s\S]*?)<\s*\/\s*loc\s*>/i.exec(match[1])?.[1];
    if (!loc) continue;
    locations.push(
      loc
        .trim()
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&apos;/g, "'"),
    );
    if (locations.length >= maxItems) break;
  }
  return { locations, isIndex };
}
