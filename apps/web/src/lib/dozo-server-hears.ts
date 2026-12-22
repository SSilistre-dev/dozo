/**
 * Whether the speech server, rather than the browser's own recognizer, hears the caller: the
 * call check said it can (`serverDictation`) and the provider still transcribes. Web Speech in
 * a browser such as Chrome sends the voice to a cloud service, which an offline or private
 * setup must not depend on.
 */
export function serverHearsCaller(
  transcribe: boolean | undefined,
  serverDictation: boolean | undefined,
): boolean {
  return serverDictation === true && transcribe !== false;
}

/** Resolves once the call is picked up and its check, when it has one, is back: with what it found. */
export function dozoPickedUp<Checked>(
  pickedUp: Promise<void>,
  check: Promise<Checked> | undefined,
): Promise<Checked | undefined> {
  // A call with no check goes on in the same tick as before.
  if (!check) return pickedUp as Promise<undefined>;
  return Promise.all([pickedUp, check]).then(([, checked]) => checked);
}
