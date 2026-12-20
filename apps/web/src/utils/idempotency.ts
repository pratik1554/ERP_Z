import { useCallback, useRef } from 'react';

/**
 * A stable idempotency key for a posting form.
 *
 * The key stays constant across retries of a failed submission (so the server
 * replays instead of double-posting) and is rotated after each success so the
 * next distinct submission gets a fresh key. Generate it once per form instance
 * — never inside `mutationFn`, where a retry would mint a new key and defeat the
 * server's idempotency guarantee.
 */
export function usePostingKey() {
  const ref = useRef<string>(crypto.randomUUID());
  const current = useCallback(() => ref.current, []);
  const rotate = useCallback(() => {
    ref.current = crypto.randomUUID();
  }, []);
  return { current, rotate };
}