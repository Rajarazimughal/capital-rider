
//
// ProfileMenu — Capital Rider's standalone Email/Phone OTP account menu.
// It reads the cookie-backed server session and uses the shared signIn/signOut
// helpers. The existing visual variants and menu options are preserved.
//
// It places itself: Nav renders it (top bar right, sidebar bottom, last tab
// of the phone pill), and an app without a Nav mounts <ProfileMenu /> once at
// its root, like <Toaster />, where it floats at the bottom left of the
// screen. The floating one hides itself while a Nav is on the page, so the
// picture appears exactly once either way.
//
// The server session is the source of truth. Signed-out visitors see Sign in;
// signed-in visitors see their account details and Sign out. One session read
// per page load is shared by every instance (Nav reads it too).
//
// Identity comes from Capital Rider's cookie-backed auth bridge (`session.state()`);
// sign-in and sign-out use its shared `signIn()` / `signOut()` helpers.
// Below md the menu is DropdownMenu's bottom sheet.
// variant: "floating" (default: the round trigger fixed to the bottom left,
// for an app with no Nav; renders nothing beside a Nav) | "avatar" (the round
// trigger inline, Nav's bar) | "row" (picture + name, Nav's sidebar footer)
// | "tab" (picture over a "Profile" label, a tab of Nav's phone pill, so it
// lines up with the other tabs; the caller sizes it through className).

import React, { useEffect, useRef, useState } from "react";
import { LogIn, LogOut, UserRound } from "lucide-react";
import { cn } from "@/lib/cn";
import { session, signIn, signOut, type AppUser, type SessionState } from "../../auth";
import { Media } from "./Media";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "./DropdownMenu";

/** Who the menu is for: the signed-in person, or (`user: null`) a signed-out
 *  visitor of an optional-sign-in app, offered Sign in. */
export type Account = { user: AppUser } | { user: null };

/** The account shown by the menu, or null while the server session is loading.
 *  Read the current Neon Auth session on each mount so a previous signed-out
 *  result cannot remain cached after the user signs in. */
export function useAccount(): Account | null {
	const [account, setAccount] = useState<Account | null>(null);
	useEffect(() => {
		let live = true;
		void session.state().then(({ user }) => {
			if (live) setAccount(user ? { user } : { user: null });
		}).catch(() => {
			if (live) setAccount({ user: null });
		});
		return () => {
			live = false;
		};
	}, []);
	return account;
}

export interface ProfileMenuProps {
	variant?: "avatar" | "row" | "tab" | "floating";
	className?: string;
}

/** True once mounted when a Nav is on the page: the floating mount yields to it. */
function useNavOnPage(): boolean {
	const [nav, setNav] = useState(false);
	useEffect(() => {
		setNav(document.querySelector('[data-slot="nav"], [data-slot="nav-mobile"]') !== null);
	}, []);
	return nav;
}

export function ProfileMenu({ variant = "floating", className }: ProfileMenuProps) {
	const account = useAccount();
	const navOnPage = useNavOnPage();
	// Opened with the mouse or a finger: closing must not hand focus back to the
	// trigger, or the browser paints its focus ring around the picture as if
	// the user had tabbed there. A keyboard open keeps the return (and ring).
	const openedByPointer = useRef(false);
	if (!account || (variant === "floating" && navOnPage)) return null;
	const { user } = account;
	const identity = user ? user.email || user.phone || "Account" : "Sign in";
	const name = user ? user.name?.trim() || identity : "Sign in";
	const menu = (
		<DropdownMenu>
			<DropdownMenuTrigger
				aria-label={user ? (variant === "tab" ? "Profile" : "Account") : "Sign in"}
				onPointerDown={() => {
					openedByPointer.current = true;
				}}
				onKeyDown={() => {
					openedByPointer.current = false;
				}}
				className={cn(
					"cursor-pointer outline-none focus-visible:ring-focus-ring/50 focus-visible:ring-[3px]",
					variant === "row"
						? "flex w-full items-center gap-2.5 rounded-lg px-2 py-2 text-left hover:bg-inset"
						: variant === "tab"
							? "flex flex-col items-center justify-center gap-0.5 rounded-full px-2 py-1.5 text-[10px] font-medium text-secondary hover:text-primary transition-colors duration-150"
							: "rounded-full",
					className,
				)}
			>
				{user ? (
					<Media
						image={user.avatarUrl}
						initials={name}
						shape="circle"
						size="sm"
						className={cn("shrink-0", variant === "tab" ? "size-6" : "size-7")}
					/>
				) : variant === "tab" ? (
					<UserRound className="size-6 shrink-0" />
				) : (
					<Media icon={<UserRound />} shape="circle" size="sm" className="size-7 shrink-0" />
				)}
				{variant === "row" && (
					<span className="min-w-0 truncate text-sm font-medium text-primary">{name}</span>
				)}
				{variant === "tab" && (
					<span className="max-w-full text-center truncate">{user ? "Profile / پروفائل" : "Sign in / سائن اِن"}</span>
				)}
			</DropdownMenuTrigger>
			<DropdownMenuContent
				align={variant === "floating" ? "start" : "end"}
				side={variant === "floating" ? "top" : undefined}
				className={user ? "min-w-56" : "min-w-40"}
				onCloseAutoFocus={(event) => {
					if (openedByPointer.current) event.preventDefault();
				}}
			>
				{user ? (
					<>
						<DropdownMenuLabel className="flex flex-col gap-0.5">
							{user.name && <span className="truncate text-sm font-semibold text-primary">{user.name}</span>}
							{user.email && <span className="truncate text-xs font-normal text-secondary">{user.email}</span>}
							{user.phone && <span className="truncate text-xs font-normal text-secondary">{user.phone}</span>}
						</DropdownMenuLabel>
						<DropdownMenuSeparator />
						<DropdownMenuItem onSelect={() => signOut()}>
							<LogOut /> Sign out / سائن آؤٹ
						</DropdownMenuItem>
					</>
				) : (
					<DropdownMenuItem onSelect={() => signIn()}>
						<LogIn /> Sign in / سائن اِن
					</DropdownMenuItem>
				)}
			</DropdownMenuContent>
		</DropdownMenu>
	);
	if (variant !== "floating") return menu;
	// A page with no Nav: the bare picture, pinned to the bottom left where no
	// page content lives, clear of the safe area. The nav's shadow lifts it off
	// the page; no surface of its own.
	return (
		<div
			data-slot="profile-menu-floating"
			className="fixed bottom-[max(1rem,env(safe-area-inset-bottom))] left-[max(1rem,env(safe-area-inset-left))] z-40 rounded-full shadow-[var(--shadow-nav)]"
		>
			{menu}
		</div>
	);
}
