
// PLATFORM-GENERATED · READ-ONLY. Types for the Glide auth helper.
// The platform injects the implementation at build.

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

export interface SessionState {
  user: AppUser | null;
  canSignIn: boolean;
}

export interface SessionClient {
  get(): Promise<AppUser | null>;
  state(): Promise<SessionState>;
}

export function auth(c: any): AuthClient;
export const session: SessionClient;
export function signOut(): void;
export function signIn(returnTo?: string): void;
