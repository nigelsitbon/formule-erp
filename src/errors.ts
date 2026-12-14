// Erreur métier renvoyée telle quelle au client, avec son code HTTP.
export class HttpError extends Error {
  constructor(public status: number, message: string) { super(message); }
}
