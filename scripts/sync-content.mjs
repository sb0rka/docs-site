// Копирует markdown из репозитория ./docs → ./content с разделением по локалям.
// Конвенция: foo.mdx → content/ru/foo.mdx, foo_en.mdx → content/en/foo.mdx
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const websiteRoot = path.join(__dirname, '..');
const srcRoot = path.join(websiteRoot, 'docs');
const dstRoot = path.join(websiteRoot, 'content');
const publicRoot = path.join(websiteRoot, 'public');

// Docs naming convention is fixed: index.md -> ru, index_en.md -> en.
// Keep this independent from Next.js defaultLocale.
const SOURCE_DEFAULT_LOCALE = 'ru';
const LOCALES = ['ru', 'en'];

const ROOT_META_BY_LOCALE = {
  en: {
    index: 'Documentation',
    solutions: 'Solutions',
    concepts: 'Concepts',
    cli: 'CLI',
    console: 'Console',
  },
  ru: {
    index: 'Документация',
    solutions: 'Решения',
    concepts: 'Концепции',
    cli: 'CLI',
    console: 'Консоль',
  },
};

const SUBDIR_META_BY_LOCALE = {
  en: {
    cli: {
      overview: 'Overview',
      // installation: 'Installation',
      // configuration: 'Configuration',
      // commands: 'Command reference',
    },
    console: {
      quickstart: 'Quickstart',
    },
    solutions: {
      'llm-api': 'LLM API Gateway',
      vms: 'Managed micro-VMs',
      databases: 'Managed PostgreSQL',
      secrets: 'Encrypted secrets',
    },
    concepts: {
      projects: 'Projects',
      resources: 'Resources and tags',
      organizations: 'Organizations',
      telemetry: 'Telemetry',
    },
  },
  ru: {
    cli: {
      overview: 'Обзор',
      // installation: 'Установка',
      // configuration: 'Конфигурация',
      // commands: 'Справочник команд',
    },
    console: {
      quickstart: 'Быстрый старт',
    },
    solutions: {
      'llm-api': 'LLM API Gateway',
      vms: 'Управляемые micro-VM',
      databases: 'База данных PostgreSQL',
      secrets: 'Зашифрованные секреты',
    },
    concepts: {
      projects: 'Проекты',
      resources: 'Ресурсы и теги',
      organizations: 'Организации',
      telemetry: 'Телеметрия',
    },
  },
};

// Build regex: matches _<locale> before extension
const LOCALE_SUFFIX_RE = new RegExp(
  `_(${LOCALES.join('|')})\\.mdx?$`,
  'i',
);
const INTERNAL_LINK_SCHEME_RE = /^(?:[a-z][a-z\d+.-]*:|\/\/)/i;
const LINK_LOCALE_SUFFIX_RE = new RegExp(
  `_(${LOCALES.join('|')})(?=(?:/)?$|\\.(?:md|mdx)$)`,
  'i',
);

function shouldSkip(relPosix) {
  const base = path.posix.basename(relPosix);
  if (base === 'AGENTS.md' || base === 'AGENTS.mdx') return true;
  if (base === 'CNAME') return true;
  if (relPosix.startsWith('i18n/')) return true;
  // Contributor readme — never a docs page (default-locale README.md maps to ru).
  if (/^README(?:_[a-z]{2})?\.mdx?$/i.test(base)) return true;
  return false;
}

function assertCliOverviewNotReadme(dstRelPosix, transformed) {
  if (!/\/cli\/overview\.mdx$/i.test(dstRelPosix)) return;
  const body = transformed.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n\s*/m, '').trimStart();
  if (/^#\s*DO NOT EDIT\b/im.test(body)) {
    throw new Error(
      `sync-content: ${dstRelPosix} would ship docs/README text; fix source docs/cli/overview.md`,
    );
  }
}

/**
 * Determine locale and target filename for a source file.
 * "index_en.mdx" → { locale: "en", name: "index.mdx" }
 * "index.mdx"    → { locale: "ru", name: "index.mdx" }
 */
function parseLocale(filename) {
  const m = filename.match(LOCALE_SUFFIX_RE);
  if (m) {
    const locale = m[1].toLowerCase();
    const name = filename.replace(LOCALE_SUFFIX_RE, (match) =>
      match.replace(`_${m[1]}`, ''),
    );
    return {locale, name: normalizeTargetName(name)};
  }
  return {locale: SOURCE_DEFAULT_LOCALE, name: normalizeTargetName(filename)};
}

function normalizeTargetName(filename) {
  return filename.replace(/\.(md|mdx)$/i, '.mdx');
}

function normalizeLocalizedLinkTarget(target) {
  if (!target) return target;
  if (target.startsWith('#')) return target;
  if (INTERNAL_LINK_SCHEME_RE.test(target)) return target;

  const hashIndex = target.indexOf('#');
  const queryIndex = target.indexOf('?');
  const splitIndexCandidates = [hashIndex, queryIndex].filter((idx) => idx >= 0);
  const splitIndex = splitIndexCandidates.length > 0 ? Math.min(...splitIndexCandidates) : target.length;

  const pathname = target.slice(0, splitIndex);
  const suffix = target.slice(splitIndex);
  const normalizedPathname = pathname.replace(LINK_LOCALE_SUFFIX_RE, '');
  return `${normalizedPathname}${suffix}`;
}

function normalizeLocalizedLinks(content) {
  let normalized = content;

  // JSX/HTML href attributes with quoted string literal values.
  normalized = normalized.replace(
    /\bhref=(["'])([^"']+)\1/g,
    (_, quote, target) => `href=${quote}${normalizeLocalizedLinkTarget(target)}${quote}`,
  );
  normalized = normalized.replace(
    /\bhref=\{(["'])([^"']+)\1\}/g,
    (_, quote, target) => `href={${quote}${normalizeLocalizedLinkTarget(target)}${quote}}`,
  );

  return normalized;
}

function parseDirectiveAttributes(raw = '') {
  const attrs = {};
  for (const match of raw.matchAll(/(\w+)=(?:"([^"]*)"|'([^']*)'|([^\s]+))/g)) {
    const [, key, doubleQuoted, singleQuoted, bare] = match;
    attrs[key] = doubleQuoted ?? singleQuoted ?? bare ?? '';
  }
  return attrs;
}

function parseJsxAttributes(raw = '') {
  const attrs = {};
  for (const match of raw.matchAll(/(\w+)=(?:\{([^}]*)\}|"([^"]*)"|'([^']*)'|([^\s]+))/g)) {
    const [, key, braced, doubleQuoted, singleQuoted, bare] = match;
    attrs[key] = (braced ?? doubleQuoted ?? singleQuoted ?? bare ?? '').trim();
  }
  return attrs;
}

function renderProps(attrs) {
  return Object.entries(attrs)
    .map(([key, value]) => {
      if (/^-?\d+(?:\.\d+)?$/.test(value)) return ` ${key}={${value}}`;
      return ` ${key}=${JSON.stringify(value)}`;
    })
    .join('');
}

function convertLeafDirectives(body, directiveName, componentName) {
  return body.replace(
    new RegExp(`::${directiveName}(?:\\{([^}]*)\\})?\\s*\\n([\\s\\S]*?)\\n::`, 'g'),
    (_, rawAttrs = '', inner) => {
      const attrs = parseDirectiveAttributes(rawAttrs);
      if (typeof attrs.href === 'string') {
        attrs.href = normalizeLocalizedLinkTarget(attrs.href);
      }
      const content = inner.trim();
      return `<${componentName}${renderProps(attrs)}>\n${content}\n</${componentName}>`;
    },
  );
}

function convertCardGroupItems(inner) {
  const lines = inner
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);

  const cards = lines.map((line) => {
    const match = line.match(
      // Description separator: ASCII hyphen or en/em dash.
      /^(?:[-*+]\s+)?\[([^\]]+)\]\(([^)]+)\)\s+[-\u2013\u2014]\s+(.+?)(?:\s+\[([A-Za-z0-9_-]+)\])?$/,
    );
    if (!match) return line;
    const [, title, href, description, icon] = match;
    const normalizedHref = normalizeLocalizedLinkTarget(href);
    const iconProp = icon ? ` icon=${JSON.stringify(icon)}` : '';
    return `<Card title=${JSON.stringify(title)} href=${JSON.stringify(normalizedHref)}${iconProp}>
  ${description}
</Card>`;
  });

  return cards.join('\n');
}

function convertStepItems(inner) {
  const lines = inner
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);

  const steps = lines.map((line) => {
    // Title/body: ASCII hyphen or en/em dash (RU copy often uses —).
    const match = line.match(
      /^(?:\d+\.\s+|[-*+]\s+)?(.+?)\s+[-\u2013\u2014]\s+(.+)$/,
    );
    if (!match) return line;
    const [, title, description] = match;
    return `<Step title=${JSON.stringify(title)}>
${description}
</Step>`;
  });

  return steps.join('\n\n');
}

function convertContainerDirective(content, directiveName, componentName, childDirectiveName, childComponentName) {
  return content.replace(
    new RegExp(`:::${directiveName}(?:\\{([^}]*)\\})?\\s*\\n([\\s\\S]*?)\\n:::`, 'g'),
    (_, rawAttrs = '', inner) => {
      const attrs = parseDirectiveAttributes(rawAttrs);
      const convertedChildren = convertLeafDirectives(
        inner.trim(),
        childDirectiveName,
        childComponentName,
      );
      return `<${componentName}${renderProps(attrs)}>\n${convertedChildren}\n</${componentName}>`;
    },
  );
}

function convertCardGroupDirective(content) {
  return content.replace(
    /:::card-group(?:\{([^}]*)\})?\s*\n([\s\S]*?)\n:::/g,
    (_, rawAttrs = '', inner) => {
      const attrs = parseDirectiveAttributes(rawAttrs);
      const trimmed = inner.trim();
      const convertedChildren = trimmed.includes('::card')
        ? convertLeafDirectives(trimmed, 'card', 'Card')
        : convertCardGroupItems(trimmed);
      return `<CardGroup${renderProps(attrs)}>\n${convertedChildren}\n</CardGroup>`;
    },
  );
}

function convertCardGroupCommentBlock(content) {
  return content.replace(
    /<!--\s*convert:card-group(?:\s+([^>]*?))?\s*-->\s*\n?([\s\S]*?)\n?\s*<!--\s*\/convert:card-group\s*-->/g,
    (_, rawAttrs = '', inner) => {
      const attrs = parseDirectiveAttributes(rawAttrs.trim());
      const trimmed = inner.trim();
      if (trimmed.includes(':::card-group')) {
        return convertCardGroupDirective(trimmed);
      }
      if (trimmed.includes('::card')) {
        return `<CardGroup${renderProps(attrs)}>${'\n'}${convertLeafDirectives(trimmed, 'card', 'Card')}${'\n'}</CardGroup>`;
      }
      return `<CardGroup${renderProps(attrs)}>${'\n'}${convertCardGroupItems(trimmed)}${'\n'}</CardGroup>`;
    },
  );
}

function convertStepsDirective(content) {
  return content.replace(
    /:::steps(?:\{([^}]*)\})?\s*\n([\s\S]*?)\n:::/g,
    (_, rawAttrs = '', inner) => {
      const attrs = parseDirectiveAttributes(rawAttrs);
      const trimmed = inner.trim();
      const convertedChildren = trimmed.includes('::step')
        ? convertLeafDirectives(trimmed, 'step', 'Step')
        : convertStepItems(trimmed);
      return `<Steps${renderProps(attrs)}>\n${convertedChildren}\n</Steps>`;
    },
  );
}

function convertStepsCommentBlock(content) {
  return content.replace(
    /<!--\s*convert:steps(?:\s+([^>]*?))?\s*-->\s*\n?([\s\S]*?)\n?\s*<!--\s*\/convert:steps\s*-->/g,
    (_, rawAttrs = '', inner) => {
      const attrs = parseDirectiveAttributes(rawAttrs.trim());
      const trimmed = inner.trim();
      if (trimmed.includes(':::steps')) {
        return convertStepsDirective(trimmed);
      }
      if (trimmed.includes('::step')) {
        return `<Steps${renderProps(attrs)}>${'\n'}${convertLeafDirectives(trimmed, 'step', 'Step')}${'\n'}</Steps>`;
      }
      return `<Steps${renderProps(attrs)}>${'\n'}${convertStepItems(trimmed)}${'\n'}</Steps>`;
    },
  );
}

function convertCardGroupJsxBlock(content) {
  return content.replace(
    /<CardGroup(?:\s+([^>]*))?>\s*\n?([\s\S]*?)\n?\s*<\/CardGroup>/g,
    (_, rawAttrs = '', inner) => {
      const attrs = parseJsxAttributes(rawAttrs.trim());
      const trimmed = inner.trim();
      if (trimmed.includes('<Card')) {
        return `<CardGroup${renderProps(attrs)}>${'\n'}${trimmed}${'\n'}</CardGroup>`;
      }
      return `<CardGroup${renderProps(attrs)}>${'\n'}${convertCardGroupItems(trimmed)}${'\n'}</CardGroup>`;
    },
  );
}

function convertStepsJsxBlock(content) {
  return content.replace(
    /<Steps(?:\s+([^>]*))?>\s*\n?([\s\S]*?)\n?\s*<\/Steps>/g,
    (_, rawAttrs = '', inner) => {
      const attrs = parseJsxAttributes(rawAttrs.trim());
      const trimmed = inner.trim();
      if (trimmed.includes('<Step')) {
        return `<Steps${renderProps(attrs)}>${'\n'}${trimmed}${'\n'}</Steps>`;
      }
      return `<Steps${renderProps(attrs)}>${'\n'}${convertStepItems(trimmed)}${'\n'}</Steps>`;
    },
  );
}

function transformContent(source, filename) {
  if (!/\.(md|mdx)$/i.test(filename)) return source;

  let content = source;
  content = convertCardGroupCommentBlock(content);
  content = convertStepsCommentBlock(content);
  content = convertCardGroupDirective(content);
  content = convertStepsDirective(content);
  content = convertCardGroupJsxBlock(content);
  content = convertStepsJsxBlock(content);
  content = normalizeLocalizedLinks(content);
  return content;
}

function collectFiles(dir, rel = '') {
  /** @type {{src: string, locale: string, dst: string}[]} */
  const out = [];
  for (const ent of fs.readdirSync(dir, {withFileTypes: true})) {
    const r = rel ? `${rel}/${ent.name}` : ent.name;
    const rPosix = r.split(path.sep).join('/');
    if (shouldSkip(rPosix)) continue;
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      out.push(...collectFiles(full, r));
    } else if (/\.(md|mdx)$/i.test(ent.name)) {
      const {locale, name} = parseLocale(ent.name);
      const dstRel = rel ? `${rel}/${name}` : name;
      out.push({src: rPosix, locale, dst: dstRel});
    }
  }
  return out;
}

function syncCname() {
  const srcCnameRoot = path.join(websiteRoot, 'CNAME');
  const srcCnameDocs = path.join(srcRoot, 'CNAME');
  const srcCname = fs.existsSync(srcCnameRoot) ? srcCnameRoot : srcCnameDocs;
  const dstCname = path.join(publicRoot, 'CNAME');
  if (!fs.existsSync(srcCname)) {
    if (fs.existsSync(dstCname)) fs.rmSync(dstCname, {force: true});
    return false;
  }
  fs.mkdirSync(publicRoot, {recursive: true});
  fs.copyFileSync(srcCname, dstCname);
  return true;
}

function syncDocsImages() {
  const srcImages = path.join(srcRoot, 'imgs');
  if (!fs.existsSync(srcImages)) {
    fs.rmSync(path.join(publicRoot, 'docs', 'imgs'), {recursive: true, force: true});
    for (const locale of LOCALES) {
      fs.rmSync(path.join(publicRoot, locale, 'imgs'), {recursive: true, force: true});
      fs.rmSync(path.join(publicRoot, locale, 'console', 'imgs'), {recursive: true, force: true});
      fs.rmSync(path.join(dstRoot, locale, 'imgs'), {recursive: true, force: true});
      fs.rmSync(path.join(dstRoot, locale, 'console', 'imgs'), {recursive: true, force: true});
    }
    return false;
  }
  const publicDocsImages = path.join(publicRoot, 'docs', 'imgs');
  fs.mkdirSync(path.dirname(publicDocsImages), {recursive: true});
  fs.rmSync(publicDocsImages, {recursive: true, force: true});
  fs.cpSync(srcImages, publicDocsImages, {recursive: true});

  for (const locale of LOCALES) {
    const publicLocaleImages = path.join(publicRoot, locale, 'imgs');
    fs.mkdirSync(path.dirname(publicLocaleImages), {recursive: true});
    fs.rmSync(publicLocaleImages, {recursive: true, force: true});
    fs.cpSync(srcImages, publicLocaleImages, {recursive: true});

    const contentLocaleImages = path.join(dstRoot, locale, 'imgs');
    fs.mkdirSync(path.dirname(contentLocaleImages), {recursive: true});
    fs.rmSync(contentLocaleImages, {recursive: true, force: true});
    fs.cpSync(srcImages, contentLocaleImages, {recursive: true});

    // Trailing-slash routes under /{locale}/console/* resolve ../imgs to /{locale}/console/imgs.
    const publicConsoleImages = path.join(publicRoot, locale, 'console', 'imgs');
    fs.mkdirSync(path.dirname(publicConsoleImages), {recursive: true});
    fs.rmSync(publicConsoleImages, {recursive: true, force: true});
    fs.cpSync(srcImages, publicConsoleImages, {recursive: true});

    const contentConsoleImages = path.join(dstRoot, locale, 'console', 'imgs');
    fs.mkdirSync(path.dirname(contentConsoleImages), {recursive: true});
    fs.rmSync(contentConsoleImages, {recursive: true, force: true});
    fs.cpSync(srcImages, contentConsoleImages, {recursive: true});
  }
  return true;
}

if (!fs.existsSync(srcRoot)) {
  console.error(`sync-content: не найден каталог ${srcRoot}`);
  process.exit(1);
}

fs.rmSync(dstRoot, {recursive: true, force: true});
fs.mkdirSync(dstRoot, {recursive: true});

const files = collectFiles(srcRoot);
for (const {src, locale, dst} of files) {
  const from = path.join(srcRoot, ...src.split('/'));
  const to = path.join(dstRoot, locale, ...dst.split('/'));
  fs.mkdirSync(path.dirname(to), {recursive: true});
  const source = fs.readFileSync(from, 'utf8');
  const transformed = transformContent(source, src);
  assertCliOverviewNotReadme(path.posix.join(locale, dst), transformed);
  fs.writeFileSync(to, transformed, 'utf8');
}
const hasCname = syncCname();
const hasDocsImages = syncDocsImages();

for (const locale of LOCALES) {
  const localeEntries = new Set(
    files
      .filter((f) => f.locale === locale)
      .map((f) => {
        const [firstSegment] = f.dst.split('/');
        return firstSegment.replace(/\.mdx$/i, '');
      }),
  );

  const baseMeta = ROOT_META_BY_LOCALE[locale] ?? ROOT_META_BY_LOCALE[SOURCE_DEFAULT_LOCALE];
  const meta = Object.fromEntries(
    Object.entries(baseMeta).filter(([key]) => localeEntries.has(key)),
  );

  const localeDir = path.join(dstRoot, locale);
  fs.mkdirSync(localeDir, {recursive: true});
  const metaPath = path.join(localeDir, '_meta.ts');
  const body = `export default ${JSON.stringify(meta, null, 2)};\n`;
  fs.writeFileSync(metaPath, body, 'utf8');

  const subdirMetaConfig =
    SUBDIR_META_BY_LOCALE[locale] ?? SUBDIR_META_BY_LOCALE[SOURCE_DEFAULT_LOCALE] ?? {};
  for (const [subdir, baseMetaMap] of Object.entries(subdirMetaConfig)) {
    const subdirPrefix = `${subdir}/`;
    const subdirEntries = new Set(
      files
        .filter((f) => f.locale === locale && f.dst.startsWith(subdirPrefix))
        .map((f) => f.dst.slice(subdirPrefix.length))
        // _meta inside content/{locale}/{subdir} can only reference direct child pages.
        .filter((relPath) => !relPath.includes('/'))
        .map((relPath) => path.posix.basename(relPath, path.posix.extname(relPath))),
    );

    const subMeta = Object.fromEntries(
      Object.entries(baseMetaMap).filter(([key]) => subdirEntries.has(key)),
    );
    if (Object.keys(subMeta).length === 0) continue;

    const subdirPath = path.join(localeDir, subdir);
    fs.mkdirSync(subdirPath, {recursive: true});
    const subMetaPath = path.join(subdirPath, '_meta.ts');
    const subBody = `export default ${JSON.stringify(subMeta, null, 2)};\n`;
    fs.writeFileSync(subMetaPath, subBody, 'utf8');
  }
}

const byLocale = {};
for (const {locale} of files) {
  byLocale[locale] = (byLocale[locale] || 0) + 1;
}
const summary = Object.entries(byLocale)
  .map(([l, n]) => `${l}: ${n}`)
  .join(', ');
console.log(`sync-content: ${files.length} файл(ов) из docs/ → content/ (${summary})`);
if (hasCname) console.log('sync-content: CNAME synced to public/CNAME');
if (hasDocsImages) console.log('sync-content: docs/imgs synced to public/docs/imgs');
