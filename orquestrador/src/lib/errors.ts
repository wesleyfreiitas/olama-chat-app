export class HttpError extends Error {
  constructor(public status: number, public code: string, message: string, public extra?: Record<string, unknown>) {
    super(message);
  }
}
export const notFound = (what: string) => new HttpError(404, 'not_found', `${what} não encontrado(a)`);
export const badRequest = (message: string) => new HttpError(400, 'bad_request', message);
