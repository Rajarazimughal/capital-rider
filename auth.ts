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
export const session = {
  async get() {
    try {
      const raw = localStorage.getItem("cr-user");
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  },
  async state() {
    const user = await session.get();
    return { user, canSignIn: true };
  },
};

export function signIn(returnTo?: string): void {
  const name = prompt("اپنا نام لکھیں") || "مہمان";
  const user = {
    id: "guest",
    email: "guest@capitalrider.pk",
    emailVerified: true,
    name,
    role: "user",
  };
  localStorage.setItem("cr-user", JSON.stringify(user));
  if (returnTo) {
    location.href = returnTo;
  } else {
    location.reload();
  }
}

export function signOut(): void {
  localStorage.removeItem("cr-user");
  location.reload();
}
