import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ImageResponse } from 'next/og';
import { generate as DefaultImage } from 'fumadocs-ui/og';
import { notFound } from 'next/navigation';
import { appName } from '@/lib/shared';
import { getPageImage, source } from '@/lib/source';

export const revalidate = false;

// Pre-render Chinese cards offline. Next's dynamic fallback can leave missing glyphs.
const chineseFont = readFile(join(process.cwd(),
  'node_modules/@fontsource/noto-sans-sc/files/noto-sans-sc-chinese-simplified-400-normal.woff'));

export async function GET(_req: Request, { params }: { params: Promise<{ slug?: string[] }> }) {
  const { slug = [] } = await params;
  const locale = slug[0] === 'en' ? 'en' : 'cn';
  const rest = locale === 'en' ? slug.slice(1) : slug;
  const pageSlugs = rest.slice(1, -1);

  const page = source.getPage(pageSlugs, locale);
  if (!page) notFound();

  return new ImageResponse(
    <DefaultImage
      title={page.data.title}
      description={page.data.description}
      site={appName}
    />,
    {
      width: 1200,
      height: 630,
      fonts: locale === 'cn'
        ? [{ name: 'Noto Sans SC', data: await chineseFont, weight: 400, style: 'normal' }]
        : undefined,
    },
  );
}

export function generateStaticParams() {
  return ['cn', 'en'].flatMap((locale) =>
    source.getPages(locale).map((page) => ({ slug: getPageImage(page).segments })),
  );
}
