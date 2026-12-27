import { useLayoutEffect, useRef } from 'react';
import type { ReactNode } from 'react';

const STEP = 0.05;
const SMALLEST = 0.3;

/** Shrinks its content until it is no higher than the frame, so that nothing scrolls or is cut. */
export function Fit({ children }: { children: ReactNode }) {
  const frame = useRef<HTMLSpanElement>(null);
  const content = useRef<HTMLSpanElement>(null);
  // After every render: the content may have changed.
  useLayoutEffect(() => {
    const { style } = content.current!;
    // Smaller text also wraps less, so the height has to be measured again after each step.
    for (let fit = 1; fit >= SMALLEST; fit -= STEP) {
      style.setProperty('--fit', fit.toFixed(2));
      if (content.current!.offsetHeight * fit <= frame.current!.clientHeight + 1) return;
    }
  });
  return (
    <span ref={frame} className="fit">
      <span ref={content}>{children}</span>
    </span>
  );
}
