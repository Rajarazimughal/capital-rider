
//
// List / ListItem — a bordered panel of rows (the Collection archetype's list).
// List wraps children in bg-raised + border + row dividers.
// Interactivity is derived: a row with `to`/`onClick` gets hover:bg-inset +
// cursor-pointer; a row with neither renders static — no hover, no cursor
// (a hover state on a dead row is a false affordance). Don't add your own.
// Pass `to` whenever the record has a detail page — the ROW is the link.
// <List isLoading={isLoading} emptyState={<EmptyState title="No jobs yet" />}>
//   <ListItem to={`/jobs/${job.id}`} title={job.name} description={job.site} trailing={<span …>pill</span>} />
// </List>
//
// isLoading and emptyState are the collection's, exactly as on DataTable and
// Grid. The states belong to the surface that knows its own row metrics.

import React from "react";
import { Link } from "react-router-dom";
import { cn } from "@/lib/cn";
import { Media } from "./Media";

export interface ListProps extends React.HTMLAttributes<HTMLDivElement> {
	isLoading?: boolean;
	emptyState?: React.ReactNode;
}

export function List({
	children,
	isLoading,
	emptyState,
	className,
	...props
}: ListProps) {
	const panel = (dividers: boolean) =>
		cn(
			"overflow-hidden rounded-[var(--radius-panel,var(--radius-lg))] border border-panel-line bg-raised shadow-[var(--shadow-panel)]",
			dividers && "divide-y divide-border-weak",
			className,
		);

	if (isLoading) {
		return (
			<div data-slot="list" className={panel(true)} {...props}>
				{Array.from({ length: 5 }, (_, i) => (
					<ListSkeleton key={i} />
				))}
			</div>
		);
	}

	if (React.Children.toArray(children).length === 0) {
		return (
			<div data-slot="list" className={panel(false)} {...props}>
				{emptyState ?? (
					<p className="px-4 py-12 text-center text-sm text-secondary">
						Nothing here yet.
					</p>
				)}
			</div>
		);
	}

	return (
		<div data-slot="list" className={panel(true)} {...props}>
			{children}
		</div>
	);
}

function ListSkeleton() {
	return (
		<div
			data-slot="list-skeleton"
			className="flex w-full items-center gap-3 px-[var(--row-pad-x,1rem)] py-[var(--row-pad-y,0.75rem)]"
		>
			<span className="min-w-0 flex-1">
				<span className="block h-3 w-2/5 animate-pulse rounded bg-inset" />
				<span className="mt-2 block h-3 w-3/5 animate-pulse rounded bg-inset" />
			</span>
		</div>
	);
}

export interface ListItemProps {
	title: React.ReactNode;
	description?: React.ReactNode;
	leading?: React.ReactNode;
	trailing?: React.ReactNode;
	to?: string;
	onClick?: () => void;
	className?: string;
}

export function ListItem({
	title,
	description,
	leading,
	trailing,
	to,
	onClick,
	className,
}: ListItemProps) {
	const interactive = Boolean(to || onClick);
	const leadingIsMedia =
		React.isValidElement(leading) && leading.type === Media;
	const rowClass = cn(
		"flex w-full flex-wrap items-center gap-x-3 gap-y-2 px-[var(--row-pad-x,1rem)] py-[var(--row-pad-y,0.75rem)] text-left",
		interactive && "cursor-pointer hover:bg-inset",
		className,
	);
	const body = (
		<>
			{leadingIsMedia ? (
				leading
			) : leading ? (
				<span
					aria-hidden="true"
					className="shrink-0 text-secondary [&>svg]:size-4"
				>
					{leading}
				</span>
			) : null}
			<span className="min-w-[min(9rem,100%)] flex-1 [contain:inline-size]">
				<span className="block truncate text-sm font-medium">{title}</span>
				{description ? (
					<span className="mt-0.5 block truncate text-xs text-secondary">
						{description}
					</span>
				) : null}
			</span>
			{trailing ? (
				<span
					data-slot="list-item-trailing"
					className="ml-auto flex max-w-full shrink-0 flex-wrap items-center justify-end gap-2 text-xs text-secondary"
				>
					{trailing}
				</span>
			) : null}
		</>
	);

	if (to) {
		return (
			<Link data-slot="list-item" to={to} className={rowClass}>
				{body}
			</Link>
		);
	}
	if (onClick) {
		return (
			<button
				data-slot="list-item"
				type="button"
				onClick={onClick}
				className={rowClass}
			>
				{body}
			</button>
		);
	}
	return (
		<div data-slot="list-item" className={rowClass}>
			{body}
		</div>
	);
}
