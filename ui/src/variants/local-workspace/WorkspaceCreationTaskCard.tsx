import type { DeferredWorkspaceCreation } from "./workspaceCreation";
import type { Workspace } from "./workspaceTypes";
import { Glyph } from "./Glyph";
import styles from "./LocalWorkspace.module.css";

export function WorkspaceCreationTaskCard({
  task,
  onContinue,
}: {
  task: DeferredWorkspaceCreation;
  onContinue: () => void;
}) {
  const ready = task.status === "ready";
  const failed = task.status === "error";
  return (
    <article
      className={styles.workspaceCreationTaskCard}
      data-status={task.status}
      data-ui={`spaces.creation.${task.id}`}
      data-ui-label={`Workspace creation ${task.repositoryLabel}`}
    >
      <header>
        <span><Glyph name={failed ? "warning" : ready ? "check" : "refresh"} size={14} /></span>
        <strong>{task.repositoryLabel}</strong>
        <small>{failed ? "Needs review" : ready ? "Ready" : "Git clone"}</small>
      </header>
      <h3>{task.title}</h3>
      <p>{task.message}</p>
      <footer>
        <span>Workspace setup</span>
        <button disabled={task.status === "cloning"} onClick={onContinue} type="button">
          {failed ? "Review clone" : ready ? "Continue setup" : "Clone is active"}
        </button>
      </footer>
    </article>
  );
}
