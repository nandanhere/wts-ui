
import styles from "./LocalWorkspace.module.css";

export function PreparedVerificationBrief({
  draft,
  preferredProviderName,
  onOpen,
  onRetry,
}: {
  draft: {
    prompt: string;
    briefState: "saving" | "ready" | "error";
    briefDisplayPath?: string;
    briefError?: string;
  };
  preferredProviderName: string;
  onOpen: () => void;
  onRetry: () => void;
}) {
  return (
    <section
      aria-labelledby="prepared-verification-brief-title"
      className={styles.preparedVerificationBrief}
      data-ui="verification.handoff"
      data-ui-label="Verification handoff"
      data-state={draft.briefState}
    >
      <span aria-hidden="true" className={styles.preparedVerificationBriefMark}>
        {draft.briefState === "ready"
          ? "✓"
          : draft.briefState === "error"
            ? "!"
            : "…"}
      </span>
      <div className={styles.preparedVerificationBriefCopy}>
        <small>PREPARED HANDOFF</small>
        <h3 id="prepared-verification-brief-title">
          {draft.briefState === "ready"
            ? "Verification brief ready"
            : draft.briefState === "error"
              ? "Verification brief could not be saved"
              : "Saving verification brief…"}
        </h3>
        <p>
          {draft.briefState === "ready"
            ? `WTS.md is saved at ${draft.briefDisplayPath ?? "the workspace root"}. Choose an agent when you are ready to continue.`
            : draft.briefState === "error"
              ? draft.briefError
              : "Saving the workspace brief before an agent can use it…"}
        </p>
        <details>
          <summary>Review prepared brief</summary>
          <pre aria-label="Prepared verification brief">{draft.prompt}</pre>
        </details>
      </div>
      <div className={styles.preparedVerificationBriefActions}>
        {draft.briefState === "error" && (
          <button className={styles.secondaryButton} onClick={onRetry} type="button">
            Save again
          </button>
        )}
        <button
          className={styles.primaryButton}
          disabled={draft.briefState !== "ready"}
          onClick={onOpen}
          type="button"
        >
          Open {preferredProviderName} with brief
        </button>
      </div>
    </section>
  );
}
