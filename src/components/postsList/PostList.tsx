import { getRelativeLocaleUrl } from "astro:i18n";
import { useTranslations, type Locale } from "../../i18n";

interface Post {
  title: string;
  date: string;
  slug: string;
  description: string;
  tagDisplayName: string;
  series?: { name: string; slug: string; order: number };
}

interface Props {
  posts: Post[];
  locale: Locale;
}

type Entry =
  | { kind: "post"; date: string; post: Post }
  | { kind: "series"; date: string; name: string; parts: Post[] };

const toEntries = (posts: Post[]): Entry[] => {
  const entries: Entry[] = [];
  const seriesEntries = new Map<string, Extract<Entry, { kind: "series" }>>();

  for (const post of posts) {
    if (!post.series) {
      entries.push({ kind: "post", date: post.date, post });
      continue;
    }
    let entry = seriesEntries.get(post.series.slug);
    if (!entry) {
      entry = { kind: "series", date: post.date, name: post.series.name, parts: [] };
      seriesEntries.set(post.series.slug, entry);
      entries.push(entry);
    }
    entry.parts.push(post);
    if (post.date > entry.date) entry.date = post.date;
  }

  for (const entry of seriesEntries.values()) {
    entry.parts.sort((a, b) => a.series!.order - b.series!.order);
  }

  return entries.sort(
    (a, b) => new Date(b.date).getTime() - new Date(a.date).getTime(),
  );
};

const PostList = ({ posts, locale }: Props) => {
  const t = useTranslations(locale);
  const href = (slug: string) => getRelativeLocaleUrl(locale, `/posts/${slug}`);

  return (
    <div className="mt-[48px]">
      {toEntries(posts).map((entry) => {
        if (entry.kind === "post") {
          const { post } = entry;
          return (
            <a hrefLang={locale} href={href(post.slug)} key={post.slug}>
              <div className="mb-[42px]">
                <div className="text-fg-400 font-extrabold text-3xl mb-4">
                  {post.title}
                </div>
                <div className="text-fg-200 mb-2">{post.date}</div>
                <div className="italic"># {post.tagDisplayName}</div>
              </div>
            </a>
          );
        }

        const first = entry.parts[0];
        const firstDate = first.date;
        return (
          <div className="mb-[42px]" key={first.series!.slug}>
            <div className="mb-3 flex items-center gap-x-3">
              <span className="bg-[#ecebe4] rounded px-2 py-0.5 text-sm font-bold">
                {t({
                  en: `Series · ${entry.parts.length} parts`,
                  he: `סדרה · ${entry.parts.length} חלקים`,
                })}
              </span>
              <span className="text-fg-200">
                {firstDate} → {entry.date}
              </span>
            </div>
            <a hrefLang={locale} href={href(first.slug)}>
              <div className="text-fg-400 font-extrabold text-3xl mb-3">
                {entry.name}
              </div>
            </a>
            <div className="text-lg mb-3">{first.description}</div>
            <details className="mb-3">
              <summary className="cursor-pointer font-bold text-[15px]">
                {t({
                  en: `Show all ${entry.parts.length} parts`,
                  he: `הצג את כל ${entry.parts.length} החלקים`,
                })}
              </summary>
              <div className="mt-2 border-s-2 border-[#BFBFBF]">
                {entry.parts.map((part) => (
                  <a
                    hrefLang={locale}
                    href={href(part.slug)}
                    key={part.slug}
                    className="flex gap-x-3 py-1.5 ps-4"
                  >
                    <span className="w-16 shrink-0 font-bold text-fg-200 no-underline">
                      {t({
                        en: `Part ${part.series!.order}`,
                        he: `חלק ${part.series!.order}`,
                      })}
                    </span>
                    <span className="grow">{part.description}</span>
                    <span className="text-fg-200 text-sm whitespace-nowrap">
                      {part.date}
                    </span>
                  </a>
                ))}
              </div>
            </details>
            <div className="italic"># {first.tagDisplayName}</div>
          </div>
        );
      })}
    </div>
  );
};

export default PostList;
