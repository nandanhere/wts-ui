import type { Lane } from "./workspaceTypes";

export function StateDot({ state }: { state: Lane }) {
  return (
    <span className={styles.stateDot} data-state={state} aria-hidden="true" />
  );
}
import styles from "./LocalWorkspace.module.css";
