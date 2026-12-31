import { useState } from 'react';
import type { RoomClient } from '../../online/client';
import type { SeatState } from '../../online/protocol';
import { Avatar } from '../Avatar';
import { TAP_GUARD_MS } from '../components';
import { T } from '../text';
import { Live, useRequest } from './Frame';

const text = T.online.claim;

interface HostClaimsProps {
  client: RoomClient;
  code: string;
  claims: SeatState['claims'];
}

/** Somebody asks for the seat of an offline player. Floats over every screen of the host and moves nothing. */
export function HostClaims(props: HostClaimsProps) {
  const claim = props.claims[0];
  return claim && <HostClaim key={claim.id} {...props} />;
}

function HostClaim({ client, code, claims }: HostClaimsProps) {
  const { busy, notice, send } = useRequest(client);
  const [shownAt] = useState(() => Date.now());
  const { id, name, avatarId } = claims[0]!;
  const answer = (approve: boolean) => () => {
    // A tap meant for the screen below, or for the claim before this one, must not give a seat away.
    if (Date.now() - shownAt >= TAP_GUARD_MS) void send({ op: 'answer', code, claim: id, approve });
  };
  return (
    <div className="approve" role="alertdialog" aria-label={text.ask(name)}>
      <div className="row">
        <Avatar id={avatarId} />
        <p className="fill">
          <b>{text.ask(name)}</b>
          <br />
          <span className="muted">{text.askHint(name, claims.length - 1)}</span>
        </p>
      </div>
      {notice}
      <Live>
        <div className="footrow">
          <button type="button" disabled={busy} onClick={answer(false)}>
            {text.reject}
          </button>
          <button type="button" className="primary" disabled={busy} onClick={answer(true)}>
            {text.approve}
          </button>
        </div>
      </Live>
    </div>
  );
}
