import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import type { RoomClient } from '../../online/client';
import { CODE_LENGTH, NAME_LENGTH } from '../../online/protocol';
import type { RoomEntry } from '../../online/protocol';
import { AvatarPicker, randomAvatar } from '../Avatar';
import { Heading, Shell } from '../components';
import { T, requestErrorText } from '../text';
import { ClaimWait, SeatPick } from './ClaimScreens';
import { ErrorNotice, HomeMenu } from './StatusScreen';

const text = T.online.form;
const FORM_ID = 'enter-room';

interface EnterProps {
  client: RoomClient;
  onEntered(code: string): void;
  onExit(): void;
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

type JoinStep = { step: 'code' } | { step: 'seats'; entry: RoomEntry } | { step: 'name' } | { step: 'wait' };

/** The code first: this phone may have a seat already, or the player had one on another phone. */
export function JoinRoom({ client, initialCode, onEntered, onExit }: EnterProps & { initialCode: string }) {
  const [code, setCode] = useState(initialCode.trim().toUpperCase().slice(0, CODE_LENGTH));
  const [screen, setScreen] = useState<JoinStep>({ step: 'code' });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function lookUp() {
    if (busy) return;
    setError('');
    if (code.length !== CODE_LENGTH) {
      setError(text.codeLength);
      return;
    }
    setBusy(true);
    const reply = await client.send({ op: 'lookup', code });
    setBusy(false);
    if (!reply.ok) {
      setScreen({ step: 'code' });
      // Letters outside A-Z and 0-9 are refused as malformed, but it is just a wrong code.
      setError(requestErrorText(reply.error === 'badRequest' ? 'notFound' : reply.error));
      return;
    }
    const entry = reply.entry!;
    if (entry.state === 'member') onEntered(code);
    else if (entry.state === 'waiting') setScreen({ step: 'wait' });
    else if (entry.seats.length > 0) setScreen({ step: 'seats', entry });
    else if (entry.state === 'lobby') setScreen({ step: 'name' });
    else {
      setScreen({ step: 'code' });
      setError(text.noSeat);
    }
  }
  // An invitation carries the code.
  useEffect(() => {
    if (code.length === CODE_LENGTH) void lookUp();
    // Once.
  }, []);

  const toCode = () => setScreen({ step: 'code' });
  switch (screen.step) {
    case 'seats':
      return (
        <SeatPick
          client={client}
          code={code}
          entry={screen.entry}
          onClaimed={() => setScreen({ step: 'wait' })}
          onNew={screen.entry.state === 'lobby' ? () => setScreen({ step: 'name' }) : undefined}
          onRefresh={() => void lookUp()}
          onOtherCode={toCode}
          onExit={onExit}
        />
      );
    case 'wait':
      return <ClaimWait client={client} code={code} onApproved={() => onEntered(code)} onAgain={() => void lookUp()} onExit={onExit} />;
    case 'name':
      return <NewPlayer client={client} code={code} onOtherCode={toCode} onEntered={onEntered} onExit={onExit} />;
    case 'code':
      return (
        <Shell
          key="code"
          title={T.online.join}
          menu={<HomeMenu onExit={onExit} />}
          footer={
            <>
              <ErrorNotice error={error} />
              <SubmitButton busy={busy} label={error === text.noSeat ? T.online.retry : text.next} busyLabel={text.checking} />
            </>
          }
        >
          <Heading>{T.online.join}</Heading>
          <p className="muted">{text.joinHint}</p>
          <form
            id={FORM_ID}
            onSubmit={(event) => {
              event.preventDefault();
              void lookUp();
            }}
          >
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
          </form>
        </Shell>
      );
  }
}

/** Name and avatar of somebody who has no seat yet. */
function NewPlayer({ client, code, onOtherCode, onEntered, onExit }: EnterProps & { code: string; onOtherCode(): void }) {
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
    const reply = await client.send({ op: 'join', code, name, avatarId });
    setBusy(false);
    if (reply.ok) onEntered(code);
    else setError(requestErrorText(reply.error));
  }

  return (
    <Shell
      key="name"
      title={T.online.join}
      menu={<HomeMenu onExit={onExit} />}
      footer={
        <>
          <ErrorNotice error={error} />
          <SubmitButton busy={busy} label={T.online.join} busyLabel={text.joining} />
          <button type="button" className="ghost" disabled={busy} onClick={onOtherCode}>
            {text.otherCode}
          </button>
        </>
      }
    >
      <Heading>{text.newTitle}</Heading>
      <p className="muted">{text.newHint(code)}</p>
      <form id={FORM_ID} onSubmit={submit}>
        <NameInput value={name} busy={busy} onChange={setName} />
      </form>
      <AvatarPicker value={avatarId} disabled={busy} onPick={setAvatarId} />
    </Shell>
  );
}
