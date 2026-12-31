import { sha256 } from '@noble/hashes/sha2'
import { $ls } from '@/plugins/axios'

const VERIFIER_KEY = 'login_handoff_verifier'

const base64url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

/**
 * Binds an SSO or social sign-in to this browser or app: a random verifier stays here, the server gets only its
 * SHA-256 and hands out a login code that works only together with the verifier. A sign-in link opened anywhere
 * else does not sign in. noble's SHA-256 is used because crypto.subtle is missing on plain-HTTP installs.
 */
export async function startLoginHandoff(): Promise<string> {
  const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)))
  await $ls.setValue(VERIFIER_KEY, verifier)
  return base64url(sha256(new TextEncoder().encode(verifier)))
}

/** The verifier of the sign-in started here, once: null when this browser or app started none */
export async function takeLoginHandoffVerifier(): Promise<string | null> {
  const verifier = await $ls.getValue(VERIFIER_KEY)
  if (verifier) await $ls.removeKey(VERIFIER_KEY)
  return verifier
}
