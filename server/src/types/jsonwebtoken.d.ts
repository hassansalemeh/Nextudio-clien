// Types for the small part of jsonwebtoken this server uses: signing and verifying a token with one shared
// secret. Written here so that the library is the only package added for it. Only what auth.token.ts calls
// is declared: anything else from the library has to be added here first.
declare module 'jsonwebtoken' {
  export type Algorithm = 'HS256'

  export interface SignOptions {
    algorithm: Algorithm
    // seconds from now
    expiresIn: number
    // becomes the "sub" claim
    subject: string
    // becomes the "jti" claim
    jwtid: string
  }

  export interface VerifyOptions {
    // the only algorithms a token may be signed with; anything else is refused
    algorithms: Algorithm[]
  }

  // Throws JsonWebTokenError (bad signature, wrong algorithm, not a token) or TokenExpiredError.
  // Returns the payload: an object for the tokens this server signs, a string for a token that carries text.
  export function sign(payload: Record<string, unknown>, secret: string, options: SignOptions): string
  export function verify(token: string, secret: string, options: VerifyOptions): Record<string, unknown> | string

  export class JsonWebTokenError extends Error {}
  export class TokenExpiredError extends JsonWebTokenError {
    expiredAt: Date
  }
}
