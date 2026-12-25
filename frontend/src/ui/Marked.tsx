/** Text from the backend with matches between \x01 and \x02. Drawn as text, never as HTML. */
export function Marked({ text }: { text: string }) {
  return (
    <>
      {text
        .split(/(\x01[^\x02]*\x02)/)
        .map((part, i) => (part.startsWith('\x01') ? <mark key={i}>{part.slice(1, -1)}</mark> : part))}
    </>
  );
}
