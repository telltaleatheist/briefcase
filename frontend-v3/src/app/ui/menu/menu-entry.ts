import type { IconName } from '../icon/icons';

/** One row of a menu. `id` is what the host runs when it is chosen. */
export interface MenuItem {
  readonly kind: 'item';
  readonly id: string;
  readonly label: string;
  readonly icon?: IconName;
  readonly shortcut?: string;
  /** Quiet text on the right ("3 need it"). */
  readonly hint?: string;
  readonly disabled?: boolean;
  /** Why it is disabled (its tooltip). */
  readonly reason?: string;
  readonly danger?: boolean;
  readonly submenu?: readonly MenuEntry[];
}

export type MenuEntry = MenuItem | { readonly kind: 'divider' } | { readonly kind: 'header'; readonly label: string };
