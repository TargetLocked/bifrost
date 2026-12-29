/** Drag-to-reorder rows shared by the alias sheet and the provider order sheet (fork-only). */

import { cn } from "@/lib/utils";
import { DragDropProvider } from "@dnd-kit/react";
import { isSortable, useSortable } from "@dnd-kit/react/sortable";
import { GripVertical } from "lucide-react";
import type { ReactNode } from "react";

/** Calls onMove with the old and new index once a row is dropped in another place. */
export function SortableRows({ onMove, children }: { onMove: (from: number, to: number) => void; children: ReactNode }) {
	return (
		<DragDropProvider
			onDragEnd={({ canceled, operation: { source } }) => {
				if (canceled || !isSortable(source) || source.initialIndex === source.index) return;
				onMove(source.initialIndex, source.index);
			}}
		>
			{children}
		</DragDropProvider>
	);
}

interface SortableRowProps {
	/** Must stay with the row when it moves, so not its index. */
	id: string;
	index: number;
	/** Names the row for screen readers. */
	label: string;
	className?: string;
	testId?: string;
	children: ReactNode;
}

export function SortableRow({ id, index, label, className, testId, children }: SortableRowProps) {
	const { ref, handleRef, isDragging } = useSortable({ id, index });
	return (
		<div ref={ref} className={cn("bg-card flex items-center gap-2", isDragging && "opacity-60", className)} data-testid={testId}>
			<button
				ref={handleRef}
				type="button"
				className="text-muted-foreground hover:text-foreground shrink-0 cursor-grab touch-none rounded-sm p-1 active:cursor-grabbing"
				aria-label={`Reorder ${label}`}
			>
				<GripVertical className="h-4 w-4" />
			</button>
			<span className="text-muted-foreground w-5 text-right text-xs tabular-nums">{index + 1}.</span>
			{children}
		</div>
	);
}