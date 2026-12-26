import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import type { Workspace } from "./workspaceTypes";
import { Glyph } from "./Glyph";
import { Label } from "react-aria-components";
import styles from "./LocalWorkspace.module.css";

export function WorkspaceActionsMenu({
  busy,
  materialized = false,
  onOpenPrimary,
  onOpenWith,
  onRefresh,
  onCreateRevisedCopy,
  onRemove,
}: {
  busy: boolean;
  materialized?: boolean;
  onOpenPrimary?: () => void;
  onOpenWith?: () => void;
  onRefresh: () => void;
  onCreateRevisedCopy: () => void;
  onRemove: () => void;
}) {
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <button
          aria-busy={busy ? "true" : "false"}
          aria-label={
            busy
              ? "Workspace actions, command in progress"
              : "Workspace actions"
          }
          className={`${styles.secondaryButton} ${styles.actionsTrigger}`}
          data-busy={busy || undefined}
          type="button"
        >
          <Glyph name={busy ? "refresh" : "more"} size={15} />
          <span>
            {busy ? "In progress…" : materialized ? "Actions" : "More"}
          </span>
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="end"
          className={`${styles.portalSurface} ${styles.menuContent}`}
          data-ui="workspace.actions-menu"
          data-ui-label="Workspace actions menu"
          sideOffset={6}
        >
          <DropdownMenu.Label className={styles.menuLabel}>
            WORKSPACE ACTIONS
          </DropdownMenu.Label>
          {materialized && onOpenPrimary && onOpenWith && (
            <>
              <DropdownMenu.Item
                className={styles.menuItem}
                disabled={busy}
                onSelect={onOpenPrimary}
              >
                <Glyph name="terminal" size={14} />
                Open workspace
              </DropdownMenu.Item>
              <DropdownMenu.Item
                className={styles.menuItem}
                disabled={busy}
                onSelect={onOpenWith}
              >
                <Glyph name="chevron" size={14} />
                Open with…
              </DropdownMenu.Item>
              <DropdownMenu.Separator className={styles.menuSeparator} />
            </>
          )}
          <DropdownMenu.Item
            className={styles.menuItem}
            disabled={busy}
            onSelect={onRefresh}
          >
            <Glyph name="refresh" size={14} />
            Refresh status
          </DropdownMenu.Item>
          <DropdownMenu.Item
            className={styles.menuItem}
            disabled={busy}
            onSelect={onCreateRevisedCopy}
          >
            <Glyph name="copy" size={14} />
            Create revised workspace…
          </DropdownMenu.Item>
          <DropdownMenu.Separator className={styles.menuSeparator} />
          <DropdownMenu.Item
            className={styles.menuItem}
            data-danger
            disabled={busy}
            onSelect={onRemove}
          >
            <Glyph name="trash" size={14} />
            Remove workspace…
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
