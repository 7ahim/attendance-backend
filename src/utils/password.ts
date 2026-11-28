import bcrypt from 'bcrypt';

const BCRYPT_COST = 12;

export function hashPassword(plain: string): Promise<string> {
  return bcrypt.hash(plain, BCRYPT_COST);
}

// Compared against when the email does not exist, so "unknown email" and
// "wrong password" take about the same time (no user enumeration by timing).
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', BCRYPT_COST);

export async function verifyPassword(plain: string, hash: string | undefined): Promise<boolean> {
  const matches = await bcrypt.compare(plain, hash ?? DUMMY_HASH);
  return hash !== undefined && matches;
}
