/* Text we do not control. Markdown is shown; raw HTML never becomes elements, images are not loaded,
   and only links inside the app stay clickable. */
import DOMPurify from 'dompurify';
import { memo, useMemo, type ReactNode } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import { Link } from 'react-router';
import remarkGfm from 'remark-gfm';
import { cx } from '@/lib/cx';
import { Icon } from './Icon';
import s from './markdown.module.scss';

const inApp =
  /^\/(chat|tasks|notes|calendar|files|documents|jobs|runs|workflows|assistants|approvals|rules|audit|privacy|memory|models|usage|settings)(\/[\w\-/?=&%.@:]*)?$/;

const Blocked = ({ children }: { children?: ReactNode }) => (
  <>
    {children}{' '}
    <span className={s.blocked}>
      <Icon name="link" size={12} /> link blocked: this type of link is not allowed
    </span>
  </>
);
const components: Components = {
  a: ({ href, children }) =>
    href && inApp.test(href) ? <Link to={href}>{children}</Link> : <Blocked>{children}</Blocked>,
  img: ({ alt }) => <Blocked>{alt}</Blocked>,
  table: ({ children }) => (
    <div className={s.table}>
      <table>{children}</table>
    </div>
  ),
};

/** Tags are removed outside code, where they are shown as plain text. */
export function cleanMarkdown(text: string) {
  return text
    .split(/(```[\s\S]*?(?:```|$)|`[^`\n]*`)/)
    .map((part, i) =>
      i % 2 || !part.includes('<')
        ? part
        : DOMPurify.sanitize(part, { ALLOWED_TAGS: [], ALLOWED_ATTR: [] })
            .replaceAll('&lt;', '<')
            .replaceAll('&gt;', '>')
            .replaceAll('&amp;', '&'),
    )
    .join('');
}

export const Markdown = memo(function Markdown({ text, writing }: { text: string; writing?: boolean }) {
  const clean = useMemo(() => cleanMarkdown(text), [text]);
  return (
    <div className={cx(s.md, writing && s.writing)}>
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={components} skipHtml urlTransform={(u) => u}>
        {clean}
      </ReactMarkdown>
    </div>
  );
});
