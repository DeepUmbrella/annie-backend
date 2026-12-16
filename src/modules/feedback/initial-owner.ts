import { isEmail } from 'class-validator';

type VerifiedProfile = { email?: unknown; email_verified?: unknown };

// Called only after verifying the Casdoor issuer and subject. A stored email
// alone cannot grant permissions, even on an already linked portal account.
export async function matchesInitialOwner(
  configuredEmail: string | undefined,
  accountEmail: string,
  claims: VerifiedProfile,
  loadProfile: () => Promise<VerifiedProfile>,
) {
  const target = configuredEmail?.trim().toLowerCase();
  if (
    !target ||
    !isEmail(target) ||
    claims.email_verified !== true ||
    accountEmail.trim().toLowerCase() !== target
  )
    return false;

  const verified = claims.email === undefined ? await loadProfile() : claims;
  return (
    verified.email_verified === true &&
    typeof verified.email === 'string' &&
    verified.email.trim().toLowerCase() === target
  );
}
