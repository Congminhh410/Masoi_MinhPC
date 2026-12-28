import { useState } from 'react';
import type { FormEvent } from 'react';
import type { RoomClient } from '../../online/client';
import { CODE_LENGTH, NAME_LENGTH } from '../../online/protocol';
import { AvatarPicker, randomAvatar } from '../Avatar';
import { Heading, Notice, Shell } from '../components';
import { T, requestErrorText } from '../text';

const text = T.online.form;
const FORM_ID = 'enter-room';

interface EnterProps {
  client: RoomClient;
  onEntered(code: string): void;
  onExit(): void;
}

function HomeMenu({ onExit }: { onExit(): void }) {
  return (
    <button type="button" className="small ghost" onClick={onExit}>
      {T.online.home}
    </button>
  );
}

function SubmitButton({ busy, label, busyLabel }: { busy: boolean; label: string; busyLabel: string }) {
  return (
    <button type="submit" form={FORM_ID} className="primary" disabled={busy}>
      {busy ? busyLabel : label}
    </button>
  );
}

function NameInput({ value, busy, onChange }: { value: string; busy: boolean; onChange(value: string): void }) {
  return (
    <label>
      {text.name}
      <input
        type="text"
        maxLength={NAME_LENGTH}
        value={value}
        placeholder={text.namePlaceholder}
        autoComplete="nickname"
        disabled={busy}
        onChange={(event) => onChange(event.target.value)}
      />
    </label>
  );
}

/** Next to the button: the avatars may fill the screen above. */
function ErrorNotice({ error }: { error: string }) {
  return <div role="alert">{error && <Notice kind="err">{error}</Notice>}</div>;
}

export function CreateRoom({ client, onEntered, onExit }: EnterProps) {
  const [name, setName] = useState('');
  const [avatarId, setAvatarId] = useState(() => randomAvatar());
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setError('');
    if (!name.trim()) {
      setError(text.nameMissing);
      return;
    }
    setBusy(true);
    const reply = await client.send({ op: 'create', name, avatarId });
    setBusy(false);
    if (reply.ok) onEntered(reply.code!);
    else setError(requestErrorText(reply.error));
  }

  return (
    <Shell
      title={T.online.create}
      menu={<HomeMenu onExit={onExit} />}
      footer={
        <>
          <ErrorNotice error={error} />
          <SubmitButton busy={busy} label={T.online.create} busyLabel={text.creating} />
        </>
      }
    >
      <Heading>{text.createTitle}</Heading>
      <p className="muted">{text.createHint}</p>
      <form id={FORM_ID} onSubmit={submit}>
        <NameInput value={name} busy={busy} onChange={setName} />
      </form>
      <AvatarPicker value={avatarId} disabled={busy} onPick={setAvatarId} />
    </Shell>
  );
}

export function JoinRoom({ client, initialCode, onEntered, onExit }: EnterProps & { initialCode: string }) {
  const [code, setCode] = useState(initialCode.trim().toUpperCase().slice(0, CODE_LENGTH));
  const [name, setName] = useState('');
  const [avatarId, setAvatarId] = useState(() => randomAvatar());
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setError('');
    if (code.length !== CODE_LENGTH) {
      setError(text.codeLength);
      return;
    }
    if (!name.trim()) {
      setError(text.nameMissing);
      return;
    }
    setBusy(true);
    const reply = await client.send({ op: 'join', code, name, avatarId });
    setBusy(false);
    if (reply.ok) onEntered(code);
    // Letters outside A-Z and 0-9 are refused as malformed, but it is just a wrong code.
    else setError(requestErrorText(reply.error === 'badRequest' ? 'notFound' : reply.error));
  }

  return (
    <Shell
      title={T.online.join}
      menu={<HomeMenu onExit={onExit} />}
      footer={
        <>
          <ErrorNotice error={error} />
          <SubmitButton busy={busy} label={T.online.join} busyLabel={text.joining} />
        </>
      }
    >
      <Heading>{T.online.join}</Heading>
      <p className="muted">{text.joinHint}</p>
      <form id={FORM_ID} onSubmit={submit}>
        <label>
          {text.code}
          <input
            type="text"
            className="codein"
            maxLength={CODE_LENGTH}
            value={code}
            autoComplete="off"
            autoCapitalize="characters"
            disabled={busy}
            onChange={(event) => setCode(event.target.value.toUpperCase())}
          />
        </label>
        <NameInput value={name} busy={busy} onChange={setName} />
      </form>
      <AvatarPicker value={avatarId} disabled={busy} onPick={setAvatarId} />
    </Shell>
  );
}
