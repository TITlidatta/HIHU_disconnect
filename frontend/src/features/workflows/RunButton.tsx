import { useState } from 'react';
import { useNavigate } from 'react-router';
import { asProblem } from '@/api/http';
import { useToast } from '@/store';
import { Dialog } from '@/ui/Dialog';
import { Button } from '@/ui/kit';
import { useRunWorkflowMutation } from './api';

/** Starts a workflow by hand. A version that was never simulated asks once more. */
export function RunButton({ id, name, small }: { id: string; name: string; small?: boolean }) {
  const [start, starting] = useRunWorkflowMutation();
  const [asking, setAsking] = useState(false);
  const navigate = useNavigate();
  const toast = useToast();
  const go = async (anyway: boolean) => {
    const r = await start({ id, anyway });
    if (!r.error) return void navigate(`/runs/${r.data.run}`);
    const p = asProblem(r.error);
    if (p.code === 'not_simulated') return setAsking(true);
    toast('bad', `${p.message} ${p.hint}`);
  };
  return (
    <>
      <Button
        {...(small && { size: 'sm' as const })}
        icon="play"
        aria-label={`Run ${name} now`}
        loading={starting.isLoading && 'Starting'}
        onClick={() => void go(false)}
      >
        {small ? 'Run' : 'Run now'}
      </Button>
      {asking && (
        <Dialog
          title="This version was never simulated"
          sub="A simulation shows what each step would do, without changing or sending anything."
          icon="eye"
          onClose={() => setAsking(false)}
          footer={
            <>
              <Button variant="ghost" onClick={() => void go(true)}>
                Run it anyway
              </Button>
              <Button variant="primary" data-autofocus onClick={() => void navigate(`/workflows/${id}`)}>
                Open it to simulate
              </Button>
            </>
          }
        />
      )}
    </>
  );
}
