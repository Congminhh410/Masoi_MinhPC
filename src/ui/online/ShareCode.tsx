import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Sheet } from '../components';
import { Icon } from '../icons';
import { T } from '../text';

const text = T.online.share;
const NOTE_MS = 2500;

export const roomLink = (code: string) => `${location.origin}/join?room=${code}`;

/** `done`: the phone took over, or the player closed its sheet. */
export async function shareRoom(code: string): Promise<'done' | 'copied' | 'failed'> {
  const url = roomLink(code);
  if (typeof navigator.share === 'function') {
    try {
      await navigator.share({ title: text.title(code), url });
      return 'done';
    } catch (error) {
      if ((error as Partial<Error> | null)?.name === 'AbortError') return 'done';
      // Refused, e.g. inside another app: copy instead.
    }
  }
  try {
    // Missing on plain http.
    await navigator.clipboard.writeText(url);
    return 'copied';
  } catch {
    return 'failed';
  }
}

/** `feedback` belongs somewhere on the screen of the button. */
export function useShare(code: string): { share(): void; feedback: ReactNode } {
  const [result, setResult] = useState<'copied' | 'failed' | null>(null);
  useEffect(() => {
    if (result !== 'copied') return;
    const timer = setTimeout(() => setResult(null), NOTE_MS);
    return () => clearTimeout(timer);
  }, [result]);
  return {
    share: () => void shareRoom(code).then((next) => setResult(next === 'done' ? null : next)),
    feedback: (
      <>
        {result === 'copied' &&
          createPortal(
            <div className="floatnote" role="status">
              {text.copied}
            </div>,
            document.body,
          )}
        {result === 'failed' && (
          <Sheet label={text.link} onClose={() => setResult(null)}>
            <h2>{text.link}</h2>
            <p className="link">{roomLink(code)}</p>
            <p className="muted">{text.linkHint}</p>
          </Sheet>
        )}
      </>
    ),
  };
}

/** In the place of the logo, on every screen of a room. The same for every seat. */
export function CodeChip({ code }: { code: string }) {
  const { share, feedback } = useShare(code);
  return (
    <>
      <button type="button" className="codechip" aria-label={text.label(code)} onClick={share}>
        <small>
          {text.room} <Icon name="share" />
        </small>
        <b>{code}</b>
      </button>
      {feedback}
    </>
  );
}
