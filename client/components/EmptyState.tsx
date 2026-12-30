
import React from "react";
import { cn } from "@/lib/cn";

export interface EmptyStateProps extends React.HTMLAttributes<HTMLDivElement> {
	title: string;
	description?: string;
	/** Muted icon above the title. Sized automatically. */
	icon?: React.ReactNode;
	/** The action that fills the region — usually a Button. */
	action?: React.ReactNode;
}

export function EmptyState({
	title,
	description,
	icon,
	action,
	className,
	...props
}: EmptyStateProps) {
	return (
		<div
			data-slot="empty-state"
			className={cn(
				"flex flex-col items-center justify-center px-6 py-12 text-center",
				className,
			)}
			{...props}
		>
			{icon ? (
				<span
					aria-hidden="true"
					className="mb-3 text-tertiary [&>svg]:size-8"
				>
					{icon}
				</span>
			) : null}
			<p className="text-sm font-medium">{title}</p>
			{description ? (
				<p className="mt-1 max-w-sm text-sm text-secondary">{description}</p>
			) : null}
			{action ? <div className="mt-4">{action}</div> : null}
		</div>
	);
}
