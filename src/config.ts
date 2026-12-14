// Sur Scalingo, l'addon PostgreSQL fournit SCALINGO_POSTGRESQL_URL.
export function databaseUrl(): string {
  const url = process.env.DATABASE_URL ?? process.env.SCALINGO_POSTGRESQL_URL;
  if (!url) throw new Error('DATABASE_URL (ou SCALINGO_POSTGRESQL_URL) manquante');
  return url;
}

export function jwtSecret(): string {
  const secret = process.env.JWT_SECRET;
  if (!secret || secret.length < 16) throw new Error('JWT_SECRET manquant ou trop court (16 caractères minimum)');
  return secret;
}
