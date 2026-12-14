import type * as React from 'react';

export type IconName = 'search' | 'bell' | 'settings' | 'plus' | 'minus' | 'arrow-up' | 'arrow-down' | 'arrow-right' | 'check' | 'x' | 'chevron-down' | 'chevron-right' | 'chevron-left' | 'chevron-up' | 'list-filter' | 'ellipsis' | 'calendar' | 'clock' | 'flask-conical' | 'package' | 'shield-check' | 'droplet' | 'leaf' | 'layout-grid' | 'house' | 'users' | 'file-text' | 'sun' | 'moon' | 'circle-alert' | 'circle-check' | 'circle-help' | 'triangle-alert' | 'info' | 'download' | 'upload' | 'cloud-upload' | 'trash-2' | 'pencil' | 'copy' | 'external-link' | 'log-out' | 'chevrons-up-down' | 'menu';
type Tone = 'positive' | 'warning' | 'negative';

export interface IconProps extends React.SVGAttributes<SVGSVGElement> { name: IconName; size?: number; strokeWidth?: number; label?: string }
export declare function Icon(props: IconProps): React.ReactElement | null;

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> { variant?: 'secondary' | 'primary' | 'accent' | 'ghost'; size?: 'sm' | 'md' | 'lg'; block?: boolean; icon?: IconName; iconRight?: IconName }
export declare function Button(props: ButtonProps): React.ReactElement;

export interface IconButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> { icon: IconName; label: string; variant?: 'soft' | 'ghost' | 'solid'; size?: 'sm' | 'md' | 'lg'; dot?: boolean }
export declare function IconButton(props: IconButtonProps): React.ReactElement;

export interface AppShellProps extends React.HTMLAttributes<HTMLDivElement> { nav?: React.ReactNode; children?: React.ReactNode }
export declare function AppShell(props: AppShellProps): React.ReactElement;

export interface GridProps extends React.HTMLAttributes<HTMLDivElement> { min?: number | string; gap?: 1 | 2 | 3 | 4 | 5 | 6 | 8 | 10 | 12 | 16 }
export declare function Grid(props: GridProps): React.ReactElement;

export interface LinkProps extends React.AnchorHTMLAttributes<HTMLAnchorElement> { external?: boolean }
export declare function Link(props: LinkProps): React.ReactElement;

export type MenuItem = { id: string; label: string; icon?: IconName; danger?: boolean; disabled?: boolean } | { separator: true };
export interface MenuProps { label: string; icon?: IconName; items: MenuItem[]; onSelect?: (id: string) => void; align?: 'start' | 'end'; variant?: string; size?: 'sm' | 'md' | 'lg'; defaultOpen?: boolean; className?: string }
export declare function Menu(props: MenuProps): React.ReactElement;

export interface TabsItem { id: string; label: React.ReactNode }
export interface TabsProps { items: TabsItem[]; value?: string; defaultValue?: string; onChange?: (id: string) => void; tone?: 'surface' | 'sunken'; label?: string; className?: string }
export declare function Tabs(props: TabsProps): React.ReactElement;

export type SidebarItem = { id: string; label: string; icon?: IconName; count?: number | string } | { heading: string };
export interface SidebarProps { items: SidebarItem[]; value?: string; defaultValue?: string; onChange?: (id: string) => void; brand?: React.ReactNode; brandShort?: React.ReactNode; footer?: React.ReactNode; collapsed?: boolean; label?: string; className?: string }
export declare function Sidebar(props: SidebarProps): React.ReactElement;

export interface BreadcrumbProps { items: { label: React.ReactNode; href?: string; onClick?: React.MouseEventHandler }[]; label?: string; className?: string }
export declare function Breadcrumb(props: BreadcrumbProps): React.ReactElement;

export interface PaginationProps { pageCount: number; page?: number; defaultPage?: number; onChange?: (page: number) => void; label?: string; className?: string }
export declare function Pagination(props: PaginationProps): React.ReactElement;

export interface StepperProps { steps: { id?: string; label: React.ReactNode; description?: React.ReactNode }[]; current?: number; label?: string; className?: string }
export declare function Stepper(props: StepperProps): React.ReactElement;

export interface PageHeaderProps { title: React.ReactNode; description?: React.ReactNode; actions?: React.ReactNode; breadcrumb?: React.ReactNode; size?: 'title' | 'display'; className?: string }
export declare function PageHeader(props: PageHeaderProps): React.ReactElement;

export interface InputProps extends Omit<React.InputHTMLAttributes<HTMLInputElement>, 'size'> { label?: string; hint?: string; error?: string; icon?: IconName; size?: 'md' | 'lg' }
export declare function Input(props: InputProps): React.ReactElement;

export interface TextareaProps extends React.TextareaHTMLAttributes<HTMLTextAreaElement> { label?: string; hint?: string; error?: string }
export declare function Textarea(props: TextareaProps): React.ReactElement;

export interface SelectProps extends Omit<React.SelectHTMLAttributes<HTMLSelectElement>, 'size'> { label?: string; hint?: string; error?: string; options?: { value: string; label: string; disabled?: boolean }[]; placeholder?: string; size?: 'md' | 'lg' }
export declare function Select(props: SelectProps): React.ReactElement;

export interface CheckboxProps extends Omit<React.InputHTMLAttributes<HTMLInputElement>, 'type'> { label?: React.ReactNode }
export declare function Checkbox(props: CheckboxProps): React.ReactElement;

export interface RadioGroupProps { label?: string; name?: string; options: { value: string; label: React.ReactNode; hint?: React.ReactNode; disabled?: boolean }[]; value?: string; defaultValue?: string; onChange?: (value: string) => void; orientation?: 'vertical' | 'horizontal'; className?: string }
export declare function RadioGroup(props: RadioGroupProps): React.ReactElement;

export interface SwitchProps extends Omit<React.InputHTMLAttributes<HTMLInputElement>, 'type'> { label?: React.ReactNode; hint?: React.ReactNode }
export declare function Switch(props: SwitchProps): React.ReactElement;

export interface FileUploadProps { onFiles?: (files: File[]) => void; accept?: string; multiple?: boolean; title?: string; description?: string; hint?: string; className?: string }
export declare function FileUpload(props: FileUploadProps): React.ReactElement;

export interface TagProps extends React.HTMLAttributes<HTMLSpanElement> { icon?: IconName; onRemove?: () => void; removeLabel?: string }
export declare function Tag(props: TagProps): React.ReactElement;

export interface BadgeProps extends React.HTMLAttributes<HTMLSpanElement> { tone?: 'neutral' | Tone | 'accent' | 'inverse'; variant?: 'soft' | 'dot'; trend?: 'up' | 'down'; children?: React.ReactNode }
export declare function Badge(props: BadgeProps): React.ReactElement;

export interface ProgressProps extends React.HTMLAttributes<HTMLDivElement> { value: number; max?: number; label?: string; valueLabel?: string; tone?: 'accent' | 'ink' | Tone }
export declare function Progress(props: ProgressProps): React.ReactElement;

export interface AlertProps extends Omit<React.HTMLAttributes<HTMLDivElement>, 'title'> { tone?: 'info' | Tone; title?: React.ReactNode; action?: React.ReactNode; onClose?: () => void }
export declare function Alert(props: AlertProps): React.ReactElement;

export interface ToastProps extends React.HTMLAttributes<HTMLDivElement> { tone?: 'neutral' | 'positive' | 'negative'; actionLabel?: string; onAction?: () => void; onClose?: () => void }
export declare function Toast(props: ToastProps): React.ReactElement;

export interface TooltipProps { content: React.ReactNode; placement?: 'top' | 'bottom'; open?: boolean; children: React.ReactElement; className?: string }
export declare function Tooltip(props: TooltipProps): React.ReactElement;

export interface SpinnerProps extends React.HTMLAttributes<HTMLSpanElement> { size?: number; label?: string }
export declare function Spinner(props: SpinnerProps): React.ReactElement;

export interface SkeletonProps extends React.HTMLAttributes<HTMLSpanElement> { variant?: 'text' | 'block' | 'circle'; width?: number | string; height?: number | string; lines?: number }
export declare function Skeleton(props: SkeletonProps): React.ReactElement;

export interface EmptyStateProps { title: React.ReactNode; description?: React.ReactNode; icon?: IconName; action?: React.ReactNode; className?: string }
export declare function EmptyState(props: EmptyStateProps): React.ReactElement;

export interface CardProps extends Omit<React.HTMLAttributes<HTMLElement>, 'title'> { tone?: 'surface' | 'sunken' | 'deep'; title?: React.ReactNode; description?: React.ReactNode; action?: React.ReactNode; as?: keyof JSX.IntrinsicElements; children?: React.ReactNode }
export declare function Card(props: CardProps): React.ReactElement;

export interface StatProps extends React.HTMLAttributes<HTMLDivElement> { label: React.ReactNode; value: React.ReactNode; unit?: string; delta?: string; deltaDirection?: 'up' | 'down'; deltaTone?: 'positive' | 'negative' | 'neutral'; hint?: string; icon?: IconName; tone?: 'sunken' | 'surface' | 'deep' }
export declare function Stat(props: StatProps): React.ReactElement;

export interface ModalProps { open?: boolean; onClose?: () => void; title: React.ReactNode; description?: React.ReactNode; footer?: React.ReactNode; size?: 'sm' | 'md' | 'lg'; children?: React.ReactNode; className?: string }
export declare function Modal(props: ModalProps): React.ReactElement | null;

export interface AccordionProps { items: { id: string; title: React.ReactNode; content: React.ReactNode }[]; defaultOpen?: string[]; multiple?: boolean; className?: string }
export declare function Accordion(props: AccordionProps): React.ReactElement;

export interface TableColumn<Row = any> { key: string; label: React.ReactNode; align?: 'left' | 'right'; mono?: boolean; width?: number | string; render?: (row: Row) => React.ReactNode; sortable?: boolean; sortValue?: (row: Row) => string | number; primary?: boolean }
export interface TableSort { key: string; direction: 'asc' | 'desc' }
export interface TableProps<Row = any> { columns: TableColumn<Row>[]; rows: Row[]; rowKey?: string | ((row: Row) => string); caption?: string; selectable?: boolean; selected?: string[]; defaultSelected?: string[]; onSelectedChange?: (keys: string[]) => void; sort?: TableSort | null; defaultSort?: TableSort | null; onSortChange?: (sort: TableSort) => void; actions?: (row: Row) => React.ReactNode; toolbar?: React.ReactNode; bulkActions?: (keys: string[]) => React.ReactNode; footer?: React.ReactNode; empty?: React.ReactNode; loading?: boolean; density?: 'comfortable' | 'compact'; responsive?: 'stack' | 'scroll'; maxHeight?: number | string; className?: string }
export declare function Table<Row = any>(props: TableProps<Row>): React.ReactElement;

export interface DataListProps { items: { label: React.ReactNode; value: React.ReactNode; mono?: boolean }[]; className?: string }
export declare function DataList(props: DataListProps): React.ReactElement;

export interface TimelineProps { items: { title: React.ReactNode; meta?: React.ReactNode; description?: React.ReactNode; tone?: 'accent' | Tone }[]; className?: string }
export declare function Timeline(props: TimelineProps): React.ReactElement;

export interface BarChartProps { data: Record<string, string | number>[]; series?: { key: string; label: string; tone?: 'ink' | 'accent' | 'muted' }[]; stacked?: boolean; height?: number; format?: (value: number) => string; label?: string; className?: string }
export declare function BarChart(props: BarChartProps): React.ReactElement;

export interface AvatarProps extends React.HTMLAttributes<HTMLSpanElement> { name: string; src?: string; size?: 'sm' | 'md' | 'lg' }
export declare function Avatar(props: AvatarProps): React.ReactElement;
