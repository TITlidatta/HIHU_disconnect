import { call } from '@/api/http';

/** Fetches a file with the token and hands it to the browser's own download. */
export async function saveFile(path: string, name: string, timeout = 120_000) {
  const file = await (await call(path, { timeout })).blob();
  const link = Object.assign(document.createElement('a'), {
    href: URL.createObjectURL(file),
    download: name,
  });
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}
