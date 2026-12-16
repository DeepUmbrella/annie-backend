import { matchesInitialOwner } from './initial-owner';

describe('initial feedback owner', () => {
  const target = 'owner@example.test';
  const verified = { email: target, email_verified: true };

  it('matches a verified sign-in and portal address without an extra profile request', async () => {
    const load = jest.fn();
    await expect(
      matchesInitialOwner(' OWNER@example.test ', target, verified, load),
    ).resolves.toBe(true);
    expect(load).not.toHaveBeenCalled();
  });

  it('requires a verified userinfo address when the signed token omits email', async () => {
    const claims = { email_verified: true };
    await expect(
      matchesInitialOwner(target, target, claims, () =>
        Promise.resolve(verified),
      ),
    ).resolves.toBe(true);
    await expect(
      matchesInitialOwner(target, target, claims, () =>
        Promise.resolve({ email: target, email_verified: false }),
      ),
    ).resolves.toBe(false);
  });

  it('never relies on a stored or unverified email alone', async () => {
    const load = jest.fn();
    for (const claims of [
      { ...verified, email_verified: false },
      { ...verified, email_verified: 'true' },
      { ...verified, email: 'other@example.test' },
      { ...verified, email: null },
    ]) {
      await expect(
        matchesInitialOwner(target, target, claims, load),
      ).resolves.toBe(false);
    }
    await expect(
      matchesInitialOwner(undefined, target, verified, load),
    ).resolves.toBe(false);
    await expect(
      matchesInitialOwner(target, 'other@example.test', verified, load),
    ).resolves.toBe(false);
    expect(load).not.toHaveBeenCalled();
  });
});
