import { Button } from '@heroui/react/button';
import { useEffect, useRef, useState } from 'react';
import { client } from '../../host/chat-client.js';
import { t } from '../../i18n/locale.js';
import type { MessageKey } from '../../i18n/locale-messages.js';
import { FeedbackToast } from '../../ui/result-toast.js';

export function QoderCnSetup({
  disabled,
  ready = false,
  onRefreshed,
}: {
  disabled: boolean;
  ready?: boolean;
  onRefreshed(): void;
}) {
  const [pending, setPending] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<MessageKey>();
  const refresh = useRef(onRefreshed);
  refresh.current = onRefreshed;
  const generation = useRef(0);
  useEffect(
    () => () => {
      generation.current++;
    },
    [],
  );
  useEffect(() => {
    let active = true;
    const id = generation.current;
    void client
      .harnessSetupStatus('qodercn')
      .then((result) => {
        if (active && id === generation.current && result.actionPending) setPending(true);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);
  useEffect(() => {
    if (!pending || busy) return;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    let failures = 0;
    async function poll() {
      try {
        const result = await client.harnessSetupStatus('qodercn');
        if (disposed) return;
        failures = 0;
        if (result.actionPending) {
          timer = setTimeout(poll, 1500);
          return;
        }
        setPending(false);
        if (result.modelReady) refresh.current();
        else setError('settings.harnessSettings.qoderCnFailed');
      } catch {
        if (disposed) return;
        if (++failures < 3) {
          timer = setTimeout(poll, 1500 * failures);
          return;
        }
        setPending(false);
        setError('settings.harnessSettings.qoderCnFailed');
      }
    }
    timer = setTimeout(poll, 1500);
    return () => {
      disposed = true;
      clearTimeout(timer);
    };
  }, [pending, busy]);
  async function configure() {
    const id = ++generation.current;
    setBusy(true);
    setError(undefined);
    try {
      const result = pending ? await client.cancelQoderCnLogin() : await client.startQoderCnLogin();
      if (id !== generation.current) return;
      if (result.status === 'completed') refresh.current();
      else if (result.status === 'cancelled') setPending(false);
      else if (!result.setup.localRuntime) setError('settings.harnessSettings.qoderCnLocal');
      else if (result.status === 'started') setPending(true);
      else setError('settings.harnessSettings.qoderCnFailed');
    } catch {
      if (id === generation.current) setError('settings.harnessSettings.qoderCnFailed');
    } finally {
      if (id === generation.current) setBusy(false);
    }
  }
  return (
    <div className="cr-row-actions">
      {pending && <span role="status">{t('settings.harnessSettings.qoderCnPending')}</span>}
      <Button
        size="sm"
        variant="secondary"
        isDisabled={busy || disabled}
        onPress={() => void configure()}
      >
        {t(
          pending
            ? 'settings.connections.cancel'
            : ready
              ? 'settings.harnessSettings.qoderCnVerify'
              : 'settings.harnessSettings.qoderCnLogin',
        )}
      </Button>
      {error && (
        <FeedbackToast tone="danger" onDismiss={() => setError(undefined)}>
          {t(error)}
        </FeedbackToast>
      )}
    </div>
  );
}
