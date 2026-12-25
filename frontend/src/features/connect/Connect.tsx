import { zodResolver } from '@hookform/resolvers/zod';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { getAddress, isLocalAddress, saveConnection } from '@/api/connection';
import { asProblem, call, type Problem } from '@/api/http';
import { useAppDispatch } from '@/store';
import { signedIn } from '@/store/session';
import { Button, Field, IconButton, LinkButton, Notice } from '@/ui/kit';
import s from './connect.module.scss';

const schema = z.object({
  address: z
    .string()
    .transform((v) =>
      v
        .trim()
        .replace(/^https?:\/\//, '')
        .replace(/\/+$/, ''),
    )
    .refine(isLocalAddress, 'Use this computer and a port, such as 127.0.0.1:8000'),
  token: z
    .string()
    .min(1, 'Paste the token from your backend')
    .refine((v) => v === v.trim(), 'There is a space at the start or end of the token'),
});
type Form = z.input<typeof schema>;

export function Connect() {
  const dispatch = useAppDispatch();
  const [visible, setVisible] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const form = useForm<Form, unknown, z.output<typeof schema>>({
    resolver: zodResolver(schema),
    defaultValues: { address: getAddress(), token: '' },
  });
  const { errors, isSubmitting: busy } = form.formState;

  const connect = form.handleSubmit(async ({ address, token }) => {
    setProblem(null);
    try {
      await call('/status', { connection: { address, token }, timeout: 8000 });
      saveConnection(address, token);
      dispatch(signedIn(address));
    } catch (e) {
      setProblem(asProblem(e));
    }
  });
  const unreachable = problem?.kind === 'offline' || problem?.kind === 'slow';
  const rejected = problem?.kind === 'token';
  const spaced = errors.token?.message?.includes('space');

  return (
    <main className={s.page}>
      <form className={s.box} onSubmit={(e) => void connect(e)} noValidate>
        <header>
          <img src="/favicon.svg" alt="" />
          <h1>Connect to Lumi</h1>
        </header>
        <p>Lumi runs on this computer. Enter where your backend is running and your local access token.</p>
        {rejected && (
          <Notice tone="warn" icon="key-round">
            <strong>The token was rejected.</strong> Copy it again: it is the LUMI_TOKEN line in the .env
            file.
          </Notice>
        )}
        {problem?.kind === 'offline' && (
          <Notice tone="bad" icon="wifi-off">
            <strong>{problem.message}</strong> {problem.hint}
          </Notice>
        )}
        {problem?.kind === 'slow' && (
          <Notice tone="warn" icon="clock">
            <strong>The backend is slow.</strong> Something is there but it did not answer in 8 seconds. Wait
            a moment, then connect again.
          </Notice>
        )}
        {problem && !unreachable && !rejected && (
          <Notice tone="bad" icon="circle-alert">
            <strong>{problem.message}</strong> {problem.hint}
          </Notice>
        )}
        <Field
          label="Backend address"
          required
          icon="server"
          error={errors.address?.message ?? (problem?.kind === 'offline' ? 'Check the port' : undefined)}
        >
          {(p) => (
            <input
              {...p}
              {...form.register('address')}
              readOnly={busy}
              autoComplete="off"
              spellCheck={false}
            />
          )}
        </Field>
        <Field
          label="Access token"
          required
          icon="key-round"
          error={errors.token?.message ?? (rejected ? 'Token rejected by the backend' : undefined)}
          help="Kept for this browser session only. It is never put in the address bar or in logs."
          after={
            <IconButton
              label={visible ? 'Hide token' : 'Show token'}
              icon="eye"
              onClick={() => setVisible(!visible)}
            />
          }
        >
          {(p) => (
            <input
              {...p}
              {...form.register('token')}
              type={visible ? 'text' : 'password'}
              readOnly={busy}
              autoComplete="off"
              spellCheck={false}
            />
          )}
        </Field>
        {spaced && (
          <LinkButton
            onClick={() => form.setValue('token', form.getValues('token').trim(), { shouldValidate: true })}
          >
            Remove the space
          </LinkButton>
        )}
        <Button type="submit" variant="primary" size="lg" wide icon="plug" loading={busy && 'Connecting…'}>
          Connect
        </Button>
        {problem?.kind === 'offline' && (
          <div>
            <strong>Try this:</strong>
            <ol>
              <li>Start the backend: python start.py</li>
              <li>Check the port it prints when it starts</li>
              <li>Allow this page&apos;s address in the CORS setting</li>
            </ol>
          </div>
        )}
      </form>
    </main>
  );
}
