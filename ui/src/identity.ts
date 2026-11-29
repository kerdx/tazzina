/**
 * The name a grappa user topic carries.
 *
 * `grappa:user:<who>` names the **account**, not the nick the account uses on
 * a network: an account called `admin` that plays `Kerd` on Azzurra subscribes
 * as `grappa:user:admin`, and `grappa:user:Kerd` is answered with an error, so
 * a client that puts the IRC nick there gets no window state at all — no
 * topics, no members, no pushed query list. A visitor has no name and is
 * named `visitor:<id>` instead. Mirrors what the reference web client does
 * with the session subject (`/auth/login` and `/me` both carry it).
 */
export interface SubjectLike {
  kind?: string;
  id?: string;
  name?: string;
}

export function topicUserOf(subject: SubjectLike | null | undefined): string | null {
  if (!subject) return null;
  if (subject.kind === 'visitor') return subject.id ? `visitor:${subject.id}` : null;
  return typeof subject.name === 'string' && subject.name !== '' ? subject.name : null;
}
