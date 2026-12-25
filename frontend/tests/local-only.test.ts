import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { call } from '@/api/http';

const files = (dir: string): string[] =>
  readdirSync(dir).flatMap((n) =>
    statSync(join(dir, n)).isDirectory() ? files(join(dir, n)) : [join(dir, n)],
  );

it('has no outside address in the source', () => {
  const found = [...files('src'), 'index.html']
    .filter((f) => /\.(tsx?|s?css|html)$/.test(f))
    .flatMap((f) => (readFileSync(f, 'utf8').match(/https?:\/\/[^\s'"`)>]+/g) ?? []).map((u) => `${f}: ${u}`))
    .filter(
      (x) => !/https?:\/\/(\$\{address\}|www\.w3\.org|lucide\.dev\/license|127\.0\.0\.1|localhost)/.test(x),
    );
  expect(found).toEqual([]);
});
it('refuses to call any other host', async () => {
  const fetched = vi.spyOn(globalThis, 'fetch');
  await expect(
    call('/status', { connection: { address: 'example.com:80', token: 'x' } }),
  ).rejects.toMatchObject({ code: 'not_local' });
  expect(fetched).not.toHaveBeenCalled();
});
