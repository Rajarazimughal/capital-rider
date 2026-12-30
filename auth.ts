export interface AppUser {
  id: string;
  email: string;
  emailVerified: boolean;
  name?: string;
  avatarUrl?: string;
}

export interface AuthClient {
  user(): AppUser | null;
}

type AuthContext = {
  get(key: "user"): unknown;
};

export function auth(c: AuthContext): AuthClient {
  return {
    user(): AppUser | null {
      const user = c.get("user");

      if (!user || typeof user !== "object") {
        return null;
      }

      return user as AppUser;
    },
  };
}