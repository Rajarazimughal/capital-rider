export interface AppUser {
  id: string;
  email: string;
  emailVerified: boolean;
  name?: string;
  avatarUrl?: string;
  phone?: string;
}

export interface AuthClient {
  user(): AppUser | null;
}

export interface SessionState { user: AppUser | null; canSignIn: boolean; }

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
export const session = {
  async get(): Promise<AppUser | null> {
    try {
      const response = await fetch("/app-api/auth/session", { credentials: "same-origin", cache: "no-store" });
      if (!response.ok) return null;
      const data = await response.json();
      return data?.user ?? null;
    } catch {
      return null;
    }
  },
  async state(): Promise<SessionState> {
    const user = await session.get();
    return { user, canSignIn: true };
  },
};

export function signIn(returnTo?: string): void {
  const target = returnTo && returnTo.startsWith("/") && !returnTo.startsWith("//") ? returnTo : "/";
  location.href = "/login?returnTo=" + encodeURIComponent(target);
}

export async function signOut(): Promise<void> {
  try { await fetch("/app-api/auth/sign-out", { method: "POST", credentials: "same-origin" }); } finally {
    location.href = "/login";
  }
}
