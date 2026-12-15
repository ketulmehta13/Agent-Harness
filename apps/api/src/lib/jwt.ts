import { jwtVerify, SignJWT } from "jose";

const TOKEN_TTL = "7d";

export type TokenSigner = {
  sign(userId: string): Promise<string>;
  /** Returns the user id, or null for a missing, forged or expired token. */
  verify(token: string): Promise<string | null>;
};

/** HS256 tokens carrying only the user id (`sub`). Nothing secret goes in a JWT: it's signed, not encrypted. */
export function tokenSigner(secret: string): TokenSigner {
  const key = new TextEncoder().encode(secret);
  return {
    sign: (userId) => new SignJWT({}).setProtectedHeader({ alg: "HS256" }).setSubject(userId).setIssuedAt().setExpirationTime(TOKEN_TTL).sign(key),
    async verify(token) {
      try {
        // Pinning the algorithm blocks "alg: none" and algorithm-confusion tricks.
        const { payload } = await jwtVerify(token, key, { algorithms: ["HS256"] });
        return typeof payload.sub === "string" ? payload.sub : null;
      } catch {
        return null;
      }
    },
  };
}
