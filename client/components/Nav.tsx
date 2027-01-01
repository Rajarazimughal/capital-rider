
//
// Nav — responsive app nav. Desktop: sticky full-bleed top bar (translucent
// backdrop over the nav surface + hairline), or a fixed left sidebar (w-56)
// with layout="sidebar" — the page clears it with md:ml-56 (App.tsx's content surface).
// Mobile: floating pill at the bottom (both layouts).

import React, { useCallback, useEffect, useRef, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { cn } from "@/lib/cn";
import { ProfileMenu, useAccount } from "./ProfileMenu";
import { haptic } from "./Haptic";
import { signIn } from "../../auth";

export interface NavItem {
	href: string;
	label: string;
	icon: React.ReactNode;
}

type BrandMark = { kind: "tile"; src: string };

function readBrandMark(): BrandMark | null {
	const favicon = document.querySelector<HTMLLinkElement>('link[rel="icon"]')?.href;
	return favicon ? { kind: "tile", src: favicon } : null;
}

export interface NavProps {
	items: NavItem[];
	layout?: "top" | "sidebar";
	className?: string;
}

export function Nav({ items, layout = "top", className }: NavProps) {
	const { pathname } = useLocation();
	const account = useAccount();
	const [mark, setMark] = useState<BrandMark | null>(null);
	const [keyboardOpen, setKeyboardOpen] = useState(false);
	const [showSignInPrompt, setShowSignInPrompt] = useState(false);

	useEffect(() => {
		const initialHeight = window.visualViewport?.height ?? window.innerHeight;
		const isEditable = (target: EventTarget | null) => target instanceof HTMLElement && (
			target.tagName === "INPUT" || target.tagName === "TEXTAREA" ||
			target.tagName === "SELECT" || target.isContentEditable ||
			target.getAttribute("role") === "textbox"
		);
		const syncKeyboard = () => {
			const focused = isEditable(document.activeElement);
			const viewportHeight = window.visualViewport?.height ?? window.innerHeight;
			const viewportShrunk = initialHeight - viewportHeight > 120;
			setKeyboardOpen(focused || viewportShrunk);
		};
		const onFocus = () => { syncKeyboard(); window.setTimeout(syncKeyboard, 180); window.setTimeout(syncKeyboard, 450); };
		const onBlur = () => { window.setTimeout(syncKeyboard, 260); window.setTimeout(syncKeyboard, 550); };
		document.addEventListener("focusin", onFocus);
		document.addEventListener("focusout", onBlur);
		window.addEventListener("resize", syncKeyboard);
		window.visualViewport?.addEventListener("resize", syncKeyboard);
		window.visualViewport?.addEventListener("scroll", syncKeyboard);
		syncKeyboard();
		return () => {
			document.removeEventListener("focusin", onFocus);
			document.removeEventListener("focusout", onBlur);
			window.removeEventListener("resize", syncKeyboard);
			window.visualViewport?.removeEventListener("resize", syncKeyboard);
			window.visualViewport?.removeEventListener("scroll", syncKeyboard);
		};
	}, []);

	useEffect(() => {
		setMark(readBrandMark());
	}, []);

	const rowRef = useRef<HTMLDivElement>(null);
	const barRef = useRef<HTMLElement>(null);

	const syncScrolled = useCallback((event?: Event) => {
		const target = event?.target;
		const inner = target instanceof Element ? target.scrollTop > 0 : false;
		if (barRef.current) barRef.current.dataset.scrolled = String(window.scrollY > 0 || inner);
	}, []);

	useEffect(() => {
		syncScrolled();
	});
	useEffect(() => {
		document.addEventListener("scroll", syncScrolled, { passive: true, capture: true });
		return () => document.removeEventListener("scroll", syncScrolled, { capture: true });
	}, [syncScrolled]);

	const [edges, setEdges] = useState({ atStart: true, atEnd: true });

	const syncEdges = useCallback(() => {
		const el = rowRef.current;
		if (!el) return;
		const atStart = el.scrollLeft <= 1;
		const atEnd = el.scrollLeft >= el.scrollWidth - el.clientWidth - 1;
		setEdges((prev) =>
			prev.atStart === atStart && prev.atEnd === atEnd
				? prev
				: { atStart, atEnd },
		);
	}, []);

	useEffect(() => {
		syncEdges();
		window.addEventListener("resize", syncEdges);
		return () => window.removeEventListener("resize", syncEdges);
	}, [syncEdges, items.length]);

	if (items.length <= 1) return null;

	const title = document.title || null;

	const isActive = (href: string) =>
		pathname === href || (href !== "/" && pathname.startsWith(href + "/"));

	const peeks = items.length > 5;
	const tabSize = peeks
		? "shrink-0 grow-0 basis-[calc((100%-1rem)/4.5)] min-w-0"
		: "flex-1 basis-0 min-w-[44px]";

	const fadeMask =
		edges.atStart && edges.atEnd
			? undefined
			: `linear-gradient(to right, ${
					edges.atStart ? "black 0" : "transparent 0, black 2rem"
				}, ${
					edges.atEnd ? "black 100%" : "black calc(100% - 2rem), transparent 100%"
				})`;

	const brand = (
		<Link
			to="/"
			className="flex items-center gap-2 w-fit max-w-full outline-none focus-visible:ring-focus-ring/50 focus-visible:ring-[3px] rounded-md"
		>
			{mark?.kind === "tile" && (
				<div className="flex items-center justify-center overflow-hidden shrink-0 size-8 rounded-lg">
					<img src={mark.src} alt="" className="size-full object-cover" />
				</div>
			)}
			{title && (
				<span className="text-base font-semibold text-primary truncate">
					{title}
				</span>
			)}
		</Link>
	);

	return (
		<>
			{layout === "top" ? (
				<nav
					ref={barRef}
					data-slot="nav"
					className={cn(
						"hidden md:block sticky top-0 z-50",
						"bg-nav/90 backdrop-blur supports-[backdrop-filter]:bg-nav/80",
						"shadow-[var(--shadow-nav)]",
						"transition-[background-color] duration-200",
						"data-[scrolled=false]:bg-nav-rest/90 data-[scrolled=false]:supports-[backdrop-filter]:bg-nav-rest/80",
						className,
					)}
				>
					<div className="grid grid-cols-[minmax(14rem,1fr)_minmax(0,auto)_1fr] items-center gap-4 min-h-[4rem] px-4 mx-auto max-w-nav">
						{brand}
						<div className="flex items-center gap-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden p-1 -m-1">
							{items.map((item) => {
								const active = isActive(item.href);
								return (
									<Link
										key={item.href}
										to={item.href}
										aria-current={active ? "page" : undefined}
										onClick={(event) => { if ((item.href === "/passenger/rides" || item.href === "/driver/rides" || item.href === "/notifications") && account && !account.user) { event.preventDefault(); setShowSignInPrompt(true); return; } if (!active) haptic("selection"); }}
										className={cn(
											"px-3 py-1.5 rounded-lg text-sm font-medium whitespace-nowrap",
											"transition-colors duration-150",
											"outline-none focus-visible:ring-focus-ring/50 focus-visible:ring-[3px]",
											active
												? "bg-nav-selected text-nav-selected-text shadow-[var(--shadow-nav-selected)] font-semibold tracking-[-0.01em]"
												: "text-secondary hover:text-primary hover:bg-inset",
										)}
									>
										{item.label}
									</Link>
								);
							})}
						</div>
						<div className="flex justify-end">
							<ProfileMenu variant="avatar" />
						</div>
					</div>
				</nav>
			) : (
				<nav
					data-slot="nav"
					className={cn(
						"hidden md:flex flex-col fixed inset-y-0 left-0 z-50 w-56",
						"bg-nav-rest border-r border-nav-line",
						className,
					)}
				>
					<div className="p-4">{brand}</div>
					<div className="flex-1 overflow-y-auto px-3 pt-1 pb-4">
						<div className="flex flex-col gap-1">
							{items.map((item) => {
								const active = isActive(item.href);
								return (
									<Link
										key={item.href}
										to={item.href}
										aria-current={active ? "page" : undefined}
										onClick={(event) => { if ((item.href === "/passenger/rides" || item.href === "/driver/rides" || item.href === "/notifications") && account && !account.user) { event.preventDefault(); setShowSignInPrompt(true); return; } if (!active) haptic("selection"); }}
										className={cn(
											"flex items-center gap-2.5 px-3 py-2 rounded-lg text-sm font-medium",
											"transition-colors duration-150",
											"outline-none focus-visible:ring-focus-ring/50 focus-visible:ring-[3px]",
											"[&_svg]:size-4 [&_svg]:shrink-0",
											active
												? "bg-nav-selected text-nav-selected-text shadow-[var(--shadow-nav-selected)] font-semibold tracking-[-0.01em]"
												: "text-secondary hover:text-primary hover:bg-inset",
										)}
									>
										{item.icon}
										<span className="truncate">{item.label}</span>
									</Link>
								);
							})}
						</div>
					</div>
					<div className="p-3">
						<ProfileMenu variant="row" />
					</div>
				</nav>
			)}

			<nav
				data-slot="nav-mobile"
				style={
					{
						"--nav-items": items.length + (account && !peeks ? 1 : 0),
					} as React.CSSProperties
				}
				className={cn(
					"md:hidden fixed bottom-[max(0.5rem,env(safe-area-inset-bottom,0px)_-_13px)] left-1/2 -translate-x-1/2 z-[100] pointer-events-auto",
					keyboardOpen && "hidden",
					"rounded-full bg-raised shadow-[var(--shadow-lg),0_4px_24px_0_rgb(0_0_0/0.12)]",
					"flex items-center gap-1 p-1 max-w-[calc(100%-16px)]",
					!peeks &&
						"w-[calc(var(--nav-items)*5rem+(var(--nav-items)-1)*0.25rem+0.5rem)]",
				)}
			>
				<div
					ref={rowRef}
					onScroll={syncEdges}
					className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden py-1 -my-1"
					style={
						fadeMask !== undefined
							? { maskImage: fadeMask, WebkitMaskImage: fadeMask }
							: undefined
					}
				>
					{items.map((item) => {
						const active = isActive(item.href);
						return (
							<Link
								key={item.href}
								to={item.href}
								aria-current={active ? "page" : undefined}
								onClick={(event) => { if ((item.href === "/passenger/rides" || item.href === "/driver/rides" || item.href === "/notifications") && account && !account.user) { event.preventDefault(); setShowSignInPrompt(true); return; } if (!active) haptic("selection"); }}
								className={cn(
									"flex flex-col items-center justify-center gap-0.5",
									"rounded-full px-2 py-1.5",
									tabSize,
									"text-[10px] font-bold text-black",
									"transition-colors duration-150",
									"outline-none focus-visible:ring-focus-ring/50 focus-visible:ring-[3px]",
									"[&_svg]:size-6 [&_svg]:shrink-0",
									active
										? "bg-green-50 text-green-700 font-extrabold tracking-[-0.01em]"
										: "text-black font-bold hover:text-green-700",
								)}
							>
								{item.icon}
								<span className="max-w-full text-center truncate">
									{item.label}
								</span>
							</Link>
						);
					})}
					{account && !peeks && <ProfileMenu variant="tab" className={tabSize} />}
				</div>
				{account && peeks && <ProfileMenu variant="tab" className="w-16 shrink-0" />}
			</nav>
			{showSignInPrompt && (
				<div className="fixed inset-0 z-[10000] flex items-center justify-center bg-black/50 px-5" role="dialog" aria-modal="true" aria-labelledby="nav-sign-in-title">
					<div className="w-full max-w-xs rounded-2xl bg-white p-5 text-center shadow-2xl">
						<p id="nav-sign-in-title" className="font-bold text-black">پہلے سائن ان کریں / Please sign in first</p>
						<button type="button" onClick={() => signIn(pathname)} className="mt-4 w-full rounded-xl bg-green-600 px-4 py-3 font-bold text-white">Sign In / سائن اِن</button>
						<button type="button" onClick={() => setShowSignInPrompt(false)} className="mt-2 w-full rounded-xl border px-4 py-2 font-semibold text-black">Cancel / منسوخ</button>
					</div>
				</div>
			)}
		</>
	);
}
Nav.displayName = "Nav";
